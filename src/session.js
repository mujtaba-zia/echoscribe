import { EventEmitter } from 'node:events';
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import OpusScript from 'opusscript';

import { config } from './config.js';
import { downmixTo16kMono, pcmDurationMs, pcmToWav, rmsLevel, DISCORD_CHANNELS, DISCORD_SAMPLE_RATE } from './audio.js';
import { isLikelyHallucination, transcribeWav } from './transcribe.js';
import { createLimiter, formatClock } from './util.js';
import { mergeUtterances } from './format.js';

// Chunks quieter than this (RMS, 0..1) are treated as background noise and skipped.
const MIN_RMS = 0.004;
const BYTES_PER_SECOND = DISCORD_SAMPLE_RATE * DISCORD_CHANNELS * 2;

/**
 * One recording in one voice channel. Listens to each speaker separately,
 * cuts their audio into chunks on silence, and transcribes chunks in the
 * background while the call is still going — so the summary is ready
 * seconds after the call ends.
 *
 * Events: 'disconnected' (the bot was kicked/moved out or lost the connection).
 */
export class RecordingSession extends EventEmitter {
  constructor({ voiceChannel, textChannel, startedBy }) {
    super();
    this.voiceChannel = voiceChannel;
    this.textChannel = textChannel;
    this.startedBy = startedBy;
    this.guild = voiceChannel.guild;
    this.startedAt = new Date();
    this.connection = null;

    this.utterances = [];
    this.speakers = new Map(); // userId -> display name
    this.activeStreams = new Map(); // userId -> AudioReceiveStream
    this.pending = new Set(); // in-flight transcription promises
    this.failedSegments = 0;
    this.stopPromise = null;
    this.autoLeaveTimer = null;

    this.limit = createLimiter(config.transcribe.concurrency);
  }

  get elapsedMs() {
    return Date.now() - this.startedAt.getTime();
  }

  get isStopping() {
    return this.stopPromise !== null;
  }

  async start() {
    const connection = joinVoiceChannel({
      channelId: this.voiceChannel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false, // must be undeafened to receive audio
      selfMute: true, // we only listen
    });
    this.connection = connection;

    connection.on('stateChange', async (_old, next) => {
      if (next.status !== VoiceConnectionStatus.Disconnected || this.isStopping) return;
      try {
        // Usually a region change / channel move: give it a moment to reconnect on its own.
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        this.emit('disconnected');
      }
    });
    connection.on('error', (err) => console.error('[voice] connection error:', err));

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch (err) {
      connection.destroy();
      throw new Error(`Could not connect to the voice channel within 20s (${err.message})`);
    }

    connection.receiver.speaking.on('start', (userId) => this.#onSpeakingStart(userId));
  }

  #speakerName(userId) {
    if (!this.speakers.has(userId)) {
      const member = this.guild.members.cache.get(userId);
      this.speakers.set(userId, member?.displayName ?? `User ${userId.slice(-4)}`);
    }
    return this.speakers.get(userId);
  }

  #onSpeakingStart(userId) {
    if (this.isStopping || this.activeStreams.has(userId)) return;
    const member = this.guild.members.cache.get(userId);
    if (member?.user.bot) return;

    const stream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: config.silenceMs },
    });
    this.activeStreams.set(userId, stream);

    // Decode packet-by-packet so one corrupt packet can't kill the whole stream.
    const decoder = new OpusScript(DISCORD_SAMPLE_RATE, DISCORD_CHANNELS, OpusScript.Application.VOIP);
    const maxBytes = config.maxSegmentSeconds * BYTES_PER_SECOND;
    let chunks = [];
    let bytes = 0;
    let segmentStart = null;

    const flush = () => {
      if (bytes > 0) this.#queueSegment(userId, Buffer.concat(chunks), segmentStart);
      chunks = [];
      bytes = 0;
      segmentStart = null;
    };

    stream.on('data', (packet) => {
      let pcm;
      try {
        pcm = Buffer.from(decoder.decode(packet));
      } catch {
        return; // skip undecodable packet
      }
      segmentStart ??= Date.now();
      chunks.push(pcm);
      bytes += pcm.length;
      if (bytes >= maxBytes) flush(); // long monologue: transcribe in pieces
    });

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      this.activeStreams.delete(userId);
      flush();
      decoder.delete();
    };
    stream.once('end', finish);
    stream.once('close', finish);
    stream.on('error', (err) => {
      console.warn(`[voice] receive stream error for ${userId}:`, err.message);
      finish();
    });
  }

  #queueSegment(userId, pcm, startedAtWall) {
    const durationMs = pcmDurationMs(pcm.length);
    if (durationMs < config.minSegmentMs) return;

    const mono = downmixTo16kMono(pcm);
    if (rmsLevel(mono) < MIN_RMS) return;

    const speaker = this.#speakerName(userId);
    const startMs = startedAtWall - this.startedAt.getTime();
    const wav = pcmToWav(mono);
    // Names help the speech model spell participants correctly.
    const prompt = `Discord voice call. Participants: ${[...this.speakers.values()].join(', ')}.`;

    const job = this.limit(() => transcribeWav(wav, { prompt }))
      .then((text) => {
        if (isLikelyHallucination(text)) return;
        this.utterances.push({ userId, speaker, startMs, endMs: startMs + durationMs, text });
        console.log(`[${formatClock(startMs)}] ${speaker}: ${text}`);
      })
      .catch((err) => {
        this.failedSegments++;
        console.error(`[transcribe] failed for ${speaker} @ ${formatClock(startMs)}:`, err.message);
      })
      .finally(() => this.pending.delete(job));
    this.pending.add(job);
  }

  /** What's been transcribed so far, for questions asked mid-call. */
  snapshot() {
    const utterances = mergeUtterances(this.utterances);
    return {
      utterances,
      meta: {
        channelName: this.voiceChannel.name,
        startedAt: this.startedAt,
        durationText: formatClock(this.elapsedMs),
        participants: [...new Set(utterances.map((u) => u.speaker))],
      },
    };
  }

  /** Stop listening, leave the channel, and wait for all transcriptions to finish. Idempotent. */
  stop() {
    this.stopPromise ??= (async () => {
      clearTimeout(this.autoLeaveTimer);
      const endedAt = new Date();

      for (const stream of this.activeStreams.values()) stream.destroy();
      if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
        this.connection.destroy();
      }

      while (this.pending.size) await Promise.allSettled([...this.pending]);

      const utterances = mergeUtterances(this.utterances);
      return {
        utterances,
        failedSegments: this.failedSegments,
        meta: {
          channelName: this.voiceChannel.name,
          startedAt: this.startedAt,
          endedAt,
          durationText: formatClock(endedAt - this.startedAt),
          participants: [...new Set(utterances.map((u) => u.speaker))],
        },
      };
    })();
    return this.stopPromise;
  }
}
