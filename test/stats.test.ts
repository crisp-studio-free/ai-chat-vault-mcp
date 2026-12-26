import assert from 'node:assert/strict';
import test from 'node:test';
import { computeStats } from '../src/stats.js';
import { VaultStore } from '../src/vault.js';
import { SAMPLE_BACKUP, makeRecord, tempDir, writeBackup } from './helpers.js';

test('computes stats for the real sample vault', () => {
  const index = new VaultStore({ paths: [SAMPLE_BACKUP], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  const stats = computeStats(index);
  assert.equal(stats.conversations, 3);
  assert.equal(stats.messages, 6);
  assert.equal(stats.characters, 225);
  assert.deepEqual(
    stats.platforms.map((p) => [p.platform, p.conversations, p.messages]),
    [
      ['ChatGPT', 1, 2],
      ['Claude', 1, 2],
      ['Gemini', 1, 2],
    ],
  );
  assert.equal(stats.first_saved_at, '2026-12-21T00:43:56.559Z');
  assert.equal(stats.last_saved_at, '2026-12-21T00:43:57.562Z');
  assert.equal(stats.sources.length, 1);
  assert.equal(stats.sources[0].kind, 'json-backup');
  assert.equal(stats.sources[0].conversations, 3);
});

test('aggregates platforms, tags and date range across a generated vault', () => {
  const dir = tempDir();
  writeBackup(dir, [
    makeRecord(0, { platform: 'ChatGPT', tags: ['work'], savedAt: '2026-11-01T00:00:00.000Z', question: 'aaaa', answer: 'bbbb' }),
    makeRecord(1, { platform: 'ChatGPT', tags: ['work', 'research'], savedAt: '2026-11-02T00:00:00.000Z' }),
    makeRecord(2, { platform: 'Claude', savedAt: '2026-11-03T00:00:00.000Z' }),
    makeRecord(3, { platform: 'Gemini', savedAt: '2026-11-04T00:00:00.000Z' }),
    // savedAt missing: counted in totals but excluded from the date range.
    { ...makeRecord(4, { platform: 'Gemini' }), savedAt: undefined, createdAt: undefined },
  ]);
  const index = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  const stats = computeStats(index);

  assert.equal(stats.conversations, 5);
  assert.equal(stats.messages, 10);
  assert.equal(stats.first_saved_at, '2026-11-01T00:00:00.000Z');
  assert.equal(stats.last_saved_at, '2026-11-04T00:00:00.000Z');
  assert.equal(stats.platforms[0].platform, 'ChatGPT');
  assert.equal(stats.platforms[0].conversations, 2);
  assert.equal(stats.platforms.find((p) => p.platform === 'Gemini')?.conversations, 2);
  const tagMap = new Map(stats.tags.map((t) => [t.tag, t.conversations]));
  assert.equal(tagMap.get('ai-chat-vault'), 5);
  assert.equal(tagMap.get('chatgpt'), 2);
  assert.equal(tagMap.get('work'), 2);
  assert.equal(tagMap.get('research'), 1);
});

test('returns zeros for an empty vault', () => {
  const index = new VaultStore({ paths: [tempDir()], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  const stats = computeStats(index);
  assert.equal(stats.conversations, 0);
  assert.equal(stats.messages, 0);
  assert.equal(stats.characters, 0);
  assert.deepEqual(stats.platforms, []);
  assert.equal(stats.first_saved_at, null);
  assert.equal(stats.last_saved_at, null);
});
