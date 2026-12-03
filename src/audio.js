// Discord delivers 48 kHz stereo Opus. After decoding we have 16-bit little-endian
// interleaved PCM. Speech-to-text models only need 16 kHz mono, which is 6x smaller
// to upload, so we downmix and resample before sending.

export const DISCORD_SAMPLE_RATE = 48_000;
export const DISCORD_CHANNELS = 2;
export const TARGET_SAMPLE_RATE = 16_000;

/** Duration in ms of a 48 kHz stereo s16le buffer. */
export function pcmDurationMs(byteLength, sampleRate = DISCORD_SAMPLE_RATE, channels = DISCORD_CHANNELS) {
  return (byteLength / (2 * channels) / sampleRate) * 1000;
}

/**
 * Convert 48 kHz stereo s16le PCM to 16 kHz mono s16le PCM.
 * Averages L/R, then averages each group of 3 samples (a simple box low-pass
 * before decimating by 3) — good enough for speech recognition.
 */
export function downmixTo16kMono(pcm) {
  const frames = Math.floor(pcm.length / 4); // 2 channels * 2 bytes
  const outFrames = Math.floor(frames / 3);
  const out = Buffer.alloc(outFrames * 2);
  for (let i = 0; i < outFrames; i++) {
    let sum = 0;
    for (let j = 0; j < 3; j++) {
      const off = (i * 3 + j) * 4;
      sum += pcm.readInt16LE(off) + pcm.readInt16LE(off + 2);
    }
    const v = Math.round(sum / 6);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
  }
  return out;
}

/** Wrap raw s16le PCM in a WAV (RIFF) header. */
export function pcmToWav(pcm, sampleRate = TARGET_SAMPLE_RATE, channels = 1) {
  const byteRate = sampleRate * channels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * 2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Root-mean-square level of s16le PCM, 0..1. Used to drop near-silent chunks. */
export function rmsLevel(pcm) {
  const samples = Math.floor(pcm.length / 2);
  if (!samples) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = pcm.readInt16LE(i * 2) / 32768;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples);
}
