import {
  AttachmentBuilder,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { generateDependencyReport } from '@discordjs/voice';

import { assertConfig, config } from './config.js';
import { RecordingSession } from './session.js';
import { summarizeTranscript } from './summarize.js';
import { summaryEmbed, transcriptMarkdown, transcriptText } from './format.js';
import { formatClock } from './util.js';

assertConfig();

// No privileged intents needed: Guilds for commands/channels, GuildVoiceStates for who's in the call.
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

/** guildId -> RecordingSession (Discord allows one voice connection per guild per bot). */
const sessions = new Map();

client.once(Events.ClientReady, (c) => {
  console.log(`EchoScribe online as ${c.user.tag} in ${c.guilds.cache.size} server(s).`);
  console.log(generateDependencyReport());
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'scribe') return;
  try {
    const sub = interaction.options.getSubcommand();
    if (sub === 'start') await handleStart(interaction);
    else if (sub === 'stop') await handleStop(interaction);
    else if (sub === 'status') await handleStatus(interaction);
  } catch (err) {
    console.error('[command] error:', err);
    const msg = { content: `⚠️ Something went wrong: ${err.message}`, flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
    else await interaction.reply(msg).catch(() => {});
  }
});

async function handleStart(interaction) {
  const guild = interaction.guild;
  if (sessions.has(guild.id)) {
    const s = sessions.get(guild.id);
    return interaction.reply({
      content: `I'm already recording in ${s.voiceChannel}. Use \`/scribe stop\` first.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const member = await guild.members.fetch(interaction.user.id);
  const voiceChannel = interaction.options.getChannel('channel') ?? member.voice.channel;
  if (!voiceChannel) {
    return interaction.reply({
      content: 'Join a voice channel first, or pick one with the `channel` option.',
      flags: MessageFlags.Ephemeral,
    });
  }
  if (!voiceChannel.joinable) {
    return interaction.reply({
      content: `I don't have permission to join ${voiceChannel} (I need **View Channel** and **Connect**).`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const textChannel = interaction.channel;
  const me = guild.members.me;
  const canPost = textChannel
    ?.permissionsFor(me)
    ?.has([PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles]);

  await interaction.deferReply();

  const session = new RecordingSession({ voiceChannel, textChannel, startedBy: interaction.user });
  sessions.set(guild.id, session);
  session.on('disconnected', () => finalize(session, 'I was disconnected from the voice channel.'));

  try {
    await session.start();
  } catch (err) {
    sessions.delete(guild.id);
    return interaction.editReply(`⚠️ ${err.message}`);
  }

  await interaction.editReply(
    `🔴 **Recording started in ${voiceChannel}.** Everything said in this call will be transcribed and summarized.\n` +
      `Use \`/scribe stop\` when you're done — I'll also wrap up automatically if everyone leaves.` +
      (canPost ? '' : '\n⚠️ I may not be able to post the summary in this channel — check my Send Messages / Embed Links / Attach Files permissions.'),
  );
  scheduleAutoLeaveCheck(session);
}

async function handleStop(interaction) {
  const session = sessions.get(interaction.guildId);
  if (!session) {
    return interaction.reply({ content: "I'm not recording anything right now.", flags: MessageFlags.Ephemeral });
  }
  await interaction.deferReply();
  await interaction.editReply('⏹️ Stopping… finishing the transcript and writing your summary.');
  await finalize(session, null);
}

async function handleStatus(interaction) {
  const session = sessions.get(interaction.guildId);
  if (!session) {
    return interaction.reply({ content: "I'm not recording anything right now.", flags: MessageFlags.Ephemeral });
  }
  const speakers = [...session.speakers.values()];
  await interaction.reply({
    content:
      `🔴 Recording ${session.voiceChannel} for **${formatClock(session.elapsedMs)}** (started by ${session.startedBy}).\n` +
      `Transcribed so far: **${session.utterances.length}** lines from ${speakers.length ? speakers.join(', ') : 'nobody yet'}` +
      (session.pending.size ? ` • ${session.pending.size} chunk(s) in progress` : ''),
    flags: MessageFlags.Ephemeral,
  });
}

/** Stop a session, summarize it, and post the result. Safe to call more than once. */
async function finalize(session, reason) {
  if (session.isStopping) return session.stopPromise;
  const guildId = session.guild.id;
  const channel = session.textChannel;
  const result = await session.stop();
  sessions.delete(guildId);

  const { utterances, meta, failedSegments } = result;
  const note = [
    reason,
    failedSegments ? `⚠️ ${failedSegments} audio chunk(s) couldn't be transcribed.` : null,
  ]
    .filter(Boolean)
    .join('\n');

  if (!utterances.length) {
    await channel
      ?.send(`${note ? `${note}\n` : ''}📭 Left ${meta.channelName} after ${meta.durationText} — I didn't catch any speech, so there's nothing to summarize.`)
      .catch((e) => console.error('[post] failed:', e.message));
    return;
  }

  let summary = null;
  try {
    summary = await summarizeTranscript(transcriptText(utterances), meta);
  } catch (err) {
    console.error('[summary] failed:', err);
  }

  const fileName = `echoscribe-${meta.channelName.replace(/[^\w-]+/g, '-')}-${meta.startedAt.toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
  const file = new AttachmentBuilder(Buffer.from(transcriptMarkdown(utterances, meta, summary), 'utf8'), { name: fileName });

  const payload = summary
    ? { content: note || undefined, embeds: [summaryEmbed(summary, meta)], files: [file] }
    : { content: `${note ? `${note}\n` : ''}⚠️ I couldn't generate a summary, but here's the full transcript.`, files: [file] };

  await channel?.send(payload).catch((e) => console.error('[post] failed:', e.message));
}

// --- Auto-leave when the channel empties ----------------------------------------------------

function humansIn(channel) {
  return channel.members.filter((m) => !m.user.bot).size;
}

function scheduleAutoLeaveCheck(session) {
  if (session.isStopping) return;
  const channel = session.guild.channels.cache.get(session.voiceChannel.id);
  if (!channel) return;
  if (humansIn(channel) === 0) {
    session.autoLeaveTimer ??= setTimeout(() => {
      finalize(session, `👋 Everyone left ${channel.name}, so I wrapped up the notes.`);
    }, config.autoLeaveSeconds * 1000);
  } else if (session.autoLeaveTimer) {
    clearTimeout(session.autoLeaveTimer);
    session.autoLeaveTimer = null;
  }
}

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const session = sessions.get(newState.guild.id);
  if (!session || session.isStopping) return;

  // The bot itself was moved: follow along and keep one continuous recording.
  if (newState.id === client.user.id && newState.channelId && newState.channelId !== session.voiceChannel.id) {
    session.voiceChannel = newState.channel;
  }

  const touched = [oldState.channelId, newState.channelId];
  if (touched.includes(session.voiceChannel.id)) scheduleAutoLeaveCheck(session);
});

// --- Graceful shutdown: don't lose a call's notes on Ctrl+C / redeploy ------------------------

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received — wrapping up ${sessions.size} active recording(s)…`);
  await Promise.allSettled([...sessions.values()].map((s) => finalize(s, '🔌 EchoScribe is restarting, so I wrapped up early.')));
  await client.destroy();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(config.discordToken);
