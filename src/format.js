import { formatClock, truncate } from './util.js';

/**
 * @typedef {{ userId: string, speaker: string, startMs: number, endMs: number, text: string }} Utterance
 *   startMs/endMs are relative to the start of the recording.
 */

/**
 * Sort utterances by time and merge back-to-back chunks from the same speaker
 * (speech gets split on short pauses) when nobody else spoke in between.
 */
export function mergeUtterances(utterances, gapMs = 4000) {
  const sorted = [...utterances].sort((a, b) => a.startMs - b.startMs);
  const out = [];
  for (const u of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.userId === u.userId && u.startMs - prev.endMs <= gapMs) {
      prev.text += ` ${u.text}`;
      prev.endMs = Math.max(prev.endMs, u.endMs);
    } else {
      out.push({ ...u });
    }
  }
  return out;
}

/** Plain transcript used as model input: "[mm:ss] Name: text". */
export function transcriptText(utterances) {
  return utterances.map((u) => `[${formatClock(u.startMs)}] ${u.speaker}: ${u.text}`).join('\n');
}

/** Markdown file attached to the summary message. */
export function transcriptMarkdown(utterances, meta, summary) {
  const lines = [
    `# ${summary?.title ?? 'Voice call transcript'}`,
    '',
    `- **Channel:** #${meta.channelName}`,
    `- **Started:** ${meta.startedAt.toISOString()}`,
    `- **Duration:** ${meta.durationText}`,
    `- **Participants:** ${meta.participants.join(', ') || '—'}`,
    '',
  ];
  if (summary) {
    lines.push('## Summary', '', summary.summary, '');
    const section = (title, items) => {
      if (!items.length) return;
      lines.push(`## ${title}`, '', ...items.map((i) => `- ${i}`), '');
    };
    section('Key points', summary.key_points);
    section('Decisions', summary.decisions);
    section('Action items', summary.action_items.map(formatActionItem));
    section('Open questions', summary.open_questions);
  }
  lines.push('## Transcript', '');
  for (const u of utterances) lines.push(`**[${formatClock(u.startMs)}] ${u.speaker}:** ${u.text}  `);
  lines.push('', '_Automatically transcribed by EchoScribe — may contain recognition errors._', '');
  return lines.join('\n');
}

export function formatActionItem(a) {
  let s = a.owner ? `**${a.owner}** — ${a.task}` : a.task;
  if (a.due) s += ` _(due: ${a.due})_`;
  return s;
}

/** Bullet list that respects Discord's 1024-char embed field limit. */
export function bulletField(items, max = 1024) {
  const out = [];
  let len = 0;
  for (const [i, item] of items.entries()) {
    const line = `• ${truncate(item, 300)}`;
    if (len + line.length + 1 > max - 20) {
      out.push(`…and ${items.length - i} more (see transcript file)`);
      break;
    }
    out.push(line);
    len += line.length + 1;
  }
  return out.join('\n');
}

/** Plain embed object (discord.js accepts raw API embed JSON). */
export function summaryEmbed(summary, meta) {
  const fields = [];
  const add = (name, items) => items.length && fields.push({ name, value: bulletField(items) });
  add('🔑 Key points', summary.key_points);
  add('✅ Decisions', summary.decisions);
  add('📌 Action items', summary.action_items.map(formatActionItem));
  add('❓ Open questions', summary.open_questions);

  return {
    title: truncate(`🎙️ ${summary.title}`, 256),
    description: truncate(summary.summary, 4000),
    color: 0x7c5cff,
    fields,
    footer: {
      text: truncate(`#${meta.channelName} • ${meta.durationText} • ${meta.participants.join(', ')}`, 2048),
    },
    timestamp: meta.startedAt.toISOString(),
  };
}
