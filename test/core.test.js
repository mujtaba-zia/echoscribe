import { test } from 'node:test';
import assert from 'node:assert/strict';

import { downmixTo16kMono, pcmDurationMs, pcmToWav, rmsLevel } from '../src/audio.js';
import { mergeUtterances, summaryEmbed, transcriptMarkdown, transcriptText, bulletField } from '../src/format.js';
import { chunkLines, parseSummaryJson } from '../src/summarize.js';
import { isLikelyHallucination } from '../src/transcribe.js';
import { createLimiter, formatClock, sleep } from '../src/util.js';

function stereoPcm(frames, left, right) {
  const buf = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    buf.writeInt16LE(left, i * 4);
    buf.writeInt16LE(right, i * 4 + 2);
  }
  return buf;
}

test('pcmDurationMs: one second of 48k stereo', () => {
  assert.equal(pcmDurationMs(48_000 * 4), 1000);
});

test('downmixTo16kMono averages channels and decimates by 3', () => {
  const out = downmixTo16kMono(stereoPcm(48_000, 1000, 3000));
  assert.equal(out.length, 16_000 * 2);
  assert.equal(out.readInt16LE(0), 2000);
  assert.equal(out.readInt16LE(out.length - 2), 2000);
});

test('pcmToWav writes a valid RIFF header', () => {
  const pcm = Buffer.alloc(3200);
  const wav = pcmToWav(pcm);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 16_000);
  assert.equal(wav.readUInt32LE(40), 3200);
  assert.equal(wav.length, 44 + 3200);
});

test('rmsLevel: silence is 0, full-scale square wave is ~1', () => {
  assert.equal(rmsLevel(Buffer.alloc(100)), 0);
  const loud = Buffer.alloc(200);
  for (let i = 0; i < 100; i++) loud.writeInt16LE(i % 2 ? 32767 : -32768, i * 2);
  assert.ok(rmsLevel(loud) > 0.99);
});

test('mergeUtterances sorts and merges same-speaker runs', () => {
  const merged = mergeUtterances([
    { userId: 'b', speaker: 'Bob', startMs: 5000, endMs: 6000, text: 'Sounds good.' },
    { userId: 'a', speaker: 'Ann', startMs: 0, endMs: 2000, text: 'Hi all,' },
    { userId: 'a', speaker: 'Ann', startMs: 2500, endMs: 4000, text: "let's start." },
    { userId: 'a', speaker: 'Ann', startMs: 20_000, endMs: 21_000, text: 'Later point.' },
  ]);
  assert.deepEqual(
    merged.map((u) => [u.speaker, u.text]),
    [
      ['Ann', "Hi all, let's start."],
      ['Bob', 'Sounds good.'],
      ['Ann', 'Later point.'],
    ],
  );
});

test('transcriptText formats timestamps and speakers', () => {
  const text = transcriptText([{ speaker: 'Ann', startMs: 65_000, text: 'Hello' }]);
  assert.equal(text, '[01:05] Ann: Hello');
});

test('formatClock handles hours', () => {
  assert.equal(formatClock(3_725_000), '1:02:05');
  assert.equal(formatClock(5_000), '00:05');
});

test('parseSummaryJson tolerates fences and normalises fields', () => {
  const s = parseSummaryJson(
    '```json\n{"title":"Sprint sync","summary":"We planned.","key_points":["A"],"action_items":["do X",{"owner":"Ann","task":"ship"}]}\n```',
  );
  assert.equal(s.title, 'Sprint sync');
  assert.deepEqual(s.decisions, []);
  assert.deepEqual(s.action_items, [
    { owner: null, task: 'do X', due: null },
    { owner: 'Ann', task: 'ship', due: null },
  ]);
});

test('chunkLines respects the size limit on line boundaries', () => {
  const text = Array.from({ length: 50 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
  const chunks = chunkLines(text, 200);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.length <= 200));
  assert.equal(chunks.join('\n'), text);
});

test('hallucination filter', () => {
  assert.ok(isLikelyHallucination('Thank you for watching!'));
  assert.ok(isLikelyHallucination('   '));
  assert.ok(isLikelyHallucination('[BLANK_AUDIO]'));
  assert.ok(!isLikelyHallucination('Thank you, that answers my question about the deadline.'));
});

test('bulletField stays under the Discord field limit', () => {
  const value = bulletField(Array.from({ length: 40 }, (_, i) => `Point number ${i} ${'y'.repeat(60)}`));
  assert.ok(value.length <= 1024);
  assert.match(value, /more \(see transcript file\)$/);
});

test('summaryEmbed and transcriptMarkdown build expected content', () => {
  const meta = {
    channelName: 'general',
    startedAt: new Date('2026-12-01T18:00:00Z'),
    durationText: '12:30',
    participants: ['Ann', 'Bob'],
  };
  const summary = parseSummaryJson(
    '{"title":"Launch plan","summary":"Discussed launch.","key_points":["Date is Friday"],"decisions":["Ship v1"],"action_items":[{"owner":"Bob","task":"Write notes","due":"Thu"}],"open_questions":[]}',
  );
  const embed = summaryEmbed(summary, meta);
  assert.equal(embed.fields.length, 3);
  assert.match(embed.fields[2].value, /\*\*Bob\*\* — Write notes _\(due: Thu\)_/);

  const md = transcriptMarkdown([{ speaker: 'Ann', startMs: 0, text: 'Hi' }], meta, summary);
  assert.match(md, /^# Launch plan/);
  assert.match(md, /## Action items/);
  assert.match(md, /\*\*\[00:00\] Ann:\*\* Hi/);
});

test('createLimiter caps concurrency', async () => {
  const limit = createLimiter(2);
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 6 }, () =>
      limit(async () => {
        active++;
        peak = Math.max(peak, active);
        await sleep(10);
        active--;
      }),
    ),
  );
  assert.equal(peak, 2);
});
