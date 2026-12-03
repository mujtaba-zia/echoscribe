import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Past calls are kept as one JSON file per call: data/calls/<guildId>/<callId>.json
// Plain files keep setup at zero dependencies; swap for a database if you outgrow it.
const DATA_DIR = process.env.DATA_DIR || path.resolve('data');

function guildDir(guildId) {
  if (!/^\d+$/.test(guildId)) throw new Error('Invalid guild id');
  return path.join(DATA_DIR, 'calls', guildId);
}

/** Sortable, unique-enough id: 2026-12-02T20-15-03Z-ab12 */
export function makeCallId(startedAt) {
  const stamp = startedAt.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * @param {string} guildId
 * @param {{id: string, meta: object, summary: object|null, utterances: object[]}} call
 */
export async function saveCall(guildId, call) {
  const dir = guildDir(guildId);
  await mkdir(dir, { recursive: true });
  const record = {
    ...call,
    meta: {
      ...call.meta,
      startedAt: new Date(call.meta.startedAt).toISOString(),
      endedAt: call.meta.endedAt ? new Date(call.meta.endedAt).toISOString() : null,
    },
  };
  await writeFile(path.join(dir, `${call.id}.json`), JSON.stringify(record, null, 2), 'utf8');
  return record;
}

function revive(record) {
  record.meta.startedAt = new Date(record.meta.startedAt);
  if (record.meta.endedAt) record.meta.endedAt = new Date(record.meta.endedAt);
  return record;
}

/** Most recent calls first. */
export async function listCalls(guildId, limit = 10) {
  let files;
  try {
    files = await readdir(guildDir(guildId));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const ids = files.filter((f) => f.endsWith('.json')).sort().reverse().slice(0, limit);
  const calls = [];
  for (const f of ids) {
    try {
      calls.push(revive(JSON.parse(await readFile(path.join(guildDir(guildId), f), 'utf8'))));
    } catch (err) {
      console.warn(`[storage] skipping unreadable ${f}: ${err.message}`);
    }
  }
  return calls;
}

export async function getCall(guildId, callId) {
  if (!/^[\w-]+$/.test(callId)) return null;
  try {
    return revive(JSON.parse(await readFile(path.join(guildDir(guildId), `${callId}.json`), 'utf8')));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export async function latestCall(guildId) {
  const [call] = await listCalls(guildId, 1);
  return call ?? null;
}
