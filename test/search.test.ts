import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesFilters, parseDateBoundary, searchChats } from '../src/search.js';
import { tokenizeQuery } from '../src/text.js';
import { VaultStore } from '../src/vault.js';
import { SAMPLE_BACKUP, makeRecord, tempDir, writeBackup } from './helpers.js';

const sampleStore = new VaultStore({ paths: [SAMPLE_BACKUP], autoDiscover: false, env: {}, refreshMs: 0 });
const sample = sampleStore.getIndex(true).indexed;

test('tokenizeQuery splits words, keeps quoted phrases, normalizes and de-duplicates', () => {
  assert.deepEqual(tokenizeQuery('  For   반복문 '), ['for', '반복문']);
  assert.deepEqual(tokenizeQuery('python "for 문" 예제'), ['python', 'for 문', '예제']);
  assert.deepEqual(tokenizeQuery("'single quoted' word"), ['single quoted', 'word']);
  assert.deepEqual(tokenizeQuery('Python python PYTHON'), ['python']);
  assert.deepEqual(tokenizeQuery('   '), []);
});

test('parseDateBoundary treats date-only values as whole UTC days', () => {
  assert.equal(parseDateBoundary('2026-12-21', 'from'), Date.parse('2026-12-21T00:00:00.000Z'));
  assert.equal(parseDateBoundary('2026-12-21', 'to'), Date.parse('2026-12-21T23:59:59.999Z'));
  assert.equal(parseDateBoundary('2026-12-21T09:30:00Z', 'from'), Date.parse('2026-12-21T09:30:00Z'));
  assert.equal(parseDateBoundary('not a date', 'from'), null);
  assert.equal(parseDateBoundary('', 'from'), null);
});

test('searches the real sample vault: keyword in title and question', () => {
  const out = searchChats(sample, { query: '반복문', limit: 10, offset: 0 });
  assert.equal(out.totalMatches, 1);
  const hit = out.hits[0];
  assert.equal(hit.chat.title, 'Python 반복문 정리');
  assert.equal(hit.chat.platform, 'ChatGPT');
  assert.equal(hit.messageIndex, 0);
  assert.equal(hit.messageId, 'm0');
  assert.equal(hit.role, 'user');
  assert.equal(hit.matchedInTitle, true);
  assert.ok(hit.score >= 22);
  assert.match(hit.snippet, /Python for 반복문을/);
});

test('finds a keyword that only appears in an assistant message', () => {
  const out = searchChats(sample, { query: '오리온자리', limit: 10, offset: 0 });
  assert.equal(out.totalMatches, 1);
  assert.equal(out.hits[0].chat.platform, 'Gemini');
  assert.equal(out.hits[0].messageIndex, 1);
  assert.equal(out.hits[0].role, 'assistant');
  assert.equal(out.hits[0].matchedInTitle, false);
  assert.match(out.hits[0].snippet, /제미니전용토큰: 오리온자리가 대표적입니다/);
});

test('AND semantics across words and quoted phrases', () => {
  assert.equal(searchChats(sample, { query: 'for 반복문', limit: 10, offset: 0 }).totalMatches, 1);
  assert.equal(searchChats(sample, { query: 'for 민트초코', limit: 10, offset: 0 }).totalMatches, 0);
  assert.equal(searchChats(sample, { query: '"시퀀스를 차례로"', limit: 10, offset: 0 }).totalMatches, 1);
  assert.equal(searchChats(sample, { query: '"차례로 시퀀스를"', limit: 10, offset: 0 }).totalMatches, 0);
  assert.equal(searchChats(sample, { query: '민트초코', limit: 10, offset: 0 }).hits[0].chat.platform, 'Claude');
});

test('is case-insensitive and NFKC-normalizes full-width characters', () => {
  assert.equal(searchChats(sample, { query: 'PYTHON', limit: 10, offset: 0 }).totalMatches, 1);
  assert.equal(searchChats(sample, { query: 'ＰＹＴＨＯＮ', limit: 10, offset: 0 }).totalMatches, 1);
  assert.equal(searchChats(sample, { query: '  ｐｙｔｈｏｎ   for  ', limit: 10, offset: 0 }).totalMatches, 1);
});

test('platform, tag and date filters narrow the search', () => {
  // Every sample question ends with "줘".
  const all = searchChats(sample, { query: '줘', limit: 10, offset: 0 });
  assert.equal(all.totalMatches, 3);

  const claude = searchChats(sample, { query: '줘', platform: 'claude', limit: 10, offset: 0 });
  assert.equal(claude.totalMatches, 1);
  assert.equal(claude.hits[0].chat.platform, 'Claude');

  const tagged = searchChats(sample, { query: '줘', tag: 'chatgpt', limit: 10, offset: 0 });
  assert.equal(tagged.totalMatches, 1);
  assert.equal(tagged.hits[0].chat.platform, 'ChatGPT');

  const taggedHash = searchChats(sample, { query: '줘', tag: '#gemini', limit: 10, offset: 0 });
  assert.equal(taggedHash.totalMatches, 1);
  assert.equal(taggedHash.hits[0].chat.platform, 'Gemini');

  // Saved timestamps: 00:43:56.559 (ChatGPT), :57.061 (Claude), :57.562 (Gemini)
  const before = searchChats(sample, {
    query: '줘',
    toMs: parseDateBoundary('2026-12-21T00:43:56.700Z', 'to'),
    limit: 10,
    offset: 0,
  });
  assert.deepEqual(before.hits.map((h) => h.chat.platform), ['ChatGPT']);

  const after = searchChats(sample, {
    query: '줘',
    fromMs: parseDateBoundary('2026-12-21T00:43:57.000Z', 'from'),
    limit: 10,
    offset: 0,
  });
  assert.deepEqual(after.hits.map((h) => h.chat.platform).sort(), ['Claude', 'Gemini']);

  assert.equal(matchesFilters(sample[0], { fromMs: null, toMs: null }), true);
});

test('ranks title matches above body-only matches and more occurrences higher', () => {
  const dir = tempDir();
  writeBackup(dir, [
    makeRecord(0, {
      platform: 'ChatGPT',
      title: 'Cooking pasta',
      question: 'how to cook pasta',
      answer: 'pasta with tomato',
      savedAt: '2026-12-01T00:00:00.000Z',
    }),
    makeRecord(1, {
      platform: 'Claude',
      title: 'Pasta guide',
      question: 'how to cook',
      answer: 'boil water',
      savedAt: '2026-12-02T00:00:00.000Z',
    }),
    makeRecord(2, {
      platform: 'Gemini',
      title: 'Garden notes',
      question: 'what to plant',
      answer: 'pasta appears once here',
      savedAt: '2026-12-03T00:00:00.000Z',
    }),
  ]);
  const indexed = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true).indexed;
  const out = searchChats(indexed, { query: 'pasta', limit: 10, offset: 0 });
  assert.equal(out.totalMatches, 3);
  assert.equal(out.hits[2].chat.title, 'Garden notes', 'body-only match should rank last');
  assert.equal(out.hits[2].matchedInTitle, false);
  assert.ok(out.hits[0].matchedInTitle && out.hits[1].matchedInTitle);
  assert.ok(out.hits[0].score >= out.hits[1].score);
});

test('breaks equal scores by recency', () => {
  const dir = tempDir();
  writeBackup(dir, [
    makeRecord(0, { platform: 'ChatGPT', title: 'Omega plan', question: 'same', answer: 'same', savedAt: '2026-12-01T00:00:00.000Z' }),
    makeRecord(1, { platform: 'ChatGPT', title: 'Omega plan', question: 'same', answer: 'same', savedAt: '2026-12-05T00:00:00.000Z' }),
  ]);
  const indexed = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true).indexed;
  const out = searchChats(indexed, { query: 'omega', limit: 10, offset: 0 });
  assert.equal(out.hits[0].chat.savedAt, '2026-12-05T00:00:00.000Z');
  assert.equal(out.hits[1].chat.savedAt, '2026-12-01T00:00:00.000Z');
});

test('builds a bounded snippet with ellipses around the match in long messages', () => {
  const long = 'x'.repeat(400) + ' needle ' + 'y'.repeat(400);
  const dir = tempDir();
  writeBackup(dir, [
    makeRecord(0, { platform: 'ChatGPT', title: 'Long message', question: 'q', answer: long }),
  ]);
  const indexed = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true).indexed;
  const out = searchChats(indexed, { query: 'needle', limit: 10, offset: 0 });
  const hit = out.hits[0];
  assert.equal(hit.messageIndex, 1);
  assert.ok(hit.snippet.startsWith('…'));
  assert.ok(hit.snippet.endsWith('…'));
  assert.ok(hit.snippet.includes('needle'));
  assert.ok(hit.snippet.length < 300);
});

test('pages through matches with limit and offset and reports totalMatches', () => {
  const dir = tempDir();
  const records = Array.from({ length: 10 }, (_, i) =>
    makeRecord(i, { platform: 'ChatGPT', title: `Alpha note ${i}`, question: `alpha question ${i}`, answer: `alpha answer ${i}` }),
  );
  writeBackup(dir, records);
  const indexed = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true).indexed;

  const page1 = searchChats(indexed, { query: 'alpha', limit: 3, offset: 0 });
  const page2 = searchChats(indexed, { query: 'alpha', limit: 3, offset: 3 });
  assert.equal(page1.totalMatches, 10);
  assert.equal(page1.hits.length, 3);
  assert.equal(page2.hits.length, 3);
  const ids1 = new Set(page1.hits.map((h) => h.chat.id));
  assert.ok(page2.hits.every((h) => !ids1.has(h.chat.id)));

  const past = searchChats(indexed, { query: 'alpha', limit: 3, offset: 30 });
  assert.equal(past.hits.length, 0);
  assert.equal(past.totalMatches, 10);
});

test('returns no hits for an unknown word', () => {
  const out = searchChats(sample, { query: 'zzzznothing', limit: 10, offset: 0 });
  assert.equal(out.totalMatches, 0);
  assert.deepEqual(out.hits, []);
});
