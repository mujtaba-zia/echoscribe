import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

let dir;
let storage;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'echoscribe-'));
  process.env.DATA_DIR = dir;
  storage = await import('../src/storage.js');
});

after(() => rm(dir, { recursive: true, force: true }));

const meta = (iso) => ({
  channelName: 'general',
  startedAt: new Date(iso),
  endedAt: new Date(iso),
  durationText: '05:00',
  participants: ['Ann'],
});

test('save, list (newest first), get and latest', async () => {
  const guild = '123456789012345678';
  const older = { id: storage.makeCallId(new Date('2026-12-01T10:00:00Z')), meta: meta('2026-12-01T10:00:00Z'), summary: null, utterances: [] };
  const newer = { id: storage.makeCallId(new Date('2026-12-02T10:00:00Z')), meta: meta('2026-12-02T10:00:00Z'), summary: { title: 'New' }, utterances: [] };
  await storage.saveCall(guild, older);
  await storage.saveCall(guild, newer);

  const list = await storage.listCalls(guild);
  assert.deepEqual(list.map((c) => c.id), [newer.id, older.id]);
  assert.ok(list[0].meta.startedAt instanceof Date);

  assert.equal((await storage.latestCall(guild)).summary.title, 'New');
  assert.equal((await storage.getCall(guild, older.id)).id, older.id);
});

test('unknown guilds and bad ids are handled safely', async () => {
  assert.deepEqual(await storage.listCalls('999'), []);
  assert.equal(await storage.latestCall('999'), null);
  assert.equal(await storage.getCall('123456789012345678', '../../etc/passwd'), null);
  await assert.rejects(() => storage.listCalls('../oops'), /Invalid guild id/);
});

test('makeCallId is filename-safe and sortable', () => {
  const id = storage.makeCallId(new Date('2026-12-02T20:15:03.123Z'));
  assert.match(id, /^2026-12-02T20-15-03Z-[a-z0-9]+$/);
});
