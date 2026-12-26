import assert from 'node:assert/strict';
import test from 'node:test';
import { buildContextPack, type ContextPackItem } from '../src/context-pack.js';
import { VaultStore } from '../src/vault.js';
import { SAMPLE_BACKUP, makeRecord, tempDir, writeBackup } from './helpers.js';

const sampleIndex = new VaultStore({ paths: [SAMPLE_BACKUP], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);

function sampleItems(query: string): ContextPackItem[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return sampleIndex.indexed
    .filter((ic) => terms.every((t) => ic.haystack.includes(t)))
    .map((item) => ({ item, score: 42 }));
}

test('builds a readable context pack for a query', () => {
  const pack = buildContextPack(sampleItems('반복문'), { query: '반복문', maxChars: 12000, includeAssistant: true });
  assert.match(pack.markdown, /^# Context Pack — "반복문"/);
  assert.match(pack.markdown, /## 1\. Python 반복문 정리/);
  assert.match(pack.markdown, /- Platform: ChatGPT · Saved: 2026-12-21T00:43:56\.559Z · Score: 42/);
  assert.match(pack.markdown, /- Source: https:\/\/chatgpt\.com\/c\/6a1b2c3d4e5f6a7b8c9d0e1f/);
  assert.match(pack.markdown, /### Question\nPython for 반복문을 예제로 설명해 줘\./);
  assert.match(pack.markdown, /### Answer excerpt\nfor 문은 시퀀스를 차례로 순회합니다\./);
  assert.ok(pack.markdown.endsWith('\n'));
  assert.equal(pack.includedConversations, 1);
  assert.equal(pack.omittedConversations, 0);
  assert.equal(pack.truncated, false);
  assert.equal(pack.characters, pack.markdown.length);
  assert.ok(pack.markdown.length <= 12000);
  assert.deepEqual(pack.chats[0].included, ['question', 'answer']);
  assert.equal(pack.chats[0].id, sampleIndex.indexed.find((ic) => ic.chat.title === 'Python 반복문 정리')?.chat.id);
});

test('packs explicit chat_ids in the given order without scores', () => {
  const [a, b] = sampleIndex.indexed;
  const pack = buildContextPack(
    [
      { item: a, score: null },
      { item: b, score: null },
    ],
    { maxChars: 12000, includeAssistant: true },
  );
  assert.match(pack.markdown, /^# Context Pack — selected conversations/);
  const firstTitle = pack.markdown.indexOf(`## 1. ${a.chat.title}`);
  const secondTitle = pack.markdown.indexOf(`## 2. ${b.chat.title}`);
  assert.ok(firstTitle > 0 && secondTitle > firstTitle);
  assert.ok(!pack.markdown.includes('· Score:'));
  assert.match(pack.markdown, /\n---\n\n## 2\. /);
  assert.deepEqual(
    pack.chats.map((c) => c.id),
    [a.chat.id, b.chat.id],
  );
  assert.equal(pack.chats[0].score, null);
  assert.deepEqual(
    pack.chats.map((c) => c.included),
    [
      ['question', 'answer'],
      ['question', 'answer'],
    ],
  );
});

test('can omit assistant excerpts', () => {
  const pack = buildContextPack(sampleItems('민트초코'), { query: '민트초코', maxChars: 12000, includeAssistant: false });
  assert.ok(!pack.markdown.includes('### Answer excerpt'));
  assert.match(pack.markdown, /### Question\nClaude 모의 질문: 민트초코 지표 알려줘\./);
  assert.deepEqual(pack.chats[0].included, ['question']);
});

test('picks the answer paragraph that matches the query terms', () => {
  const dir = tempDir();
  writeBackup(dir, [
    makeRecord(0, {
      platform: 'ChatGPT',
      title: 'Caching notes',
      question: 'Explain caching',
      answer:
        'Intro paragraph about general things.\n\nParagraph with caching details: cache hit ratio matters.\n\nClosing paragraph.',
    }),
  ]);
  const index = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  const item = index.indexed[0];

  const pack = buildContextPack([{ item, score: 30 }], { query: 'caching', maxChars: 12000, includeAssistant: true });
  assert.match(pack.markdown, /cache hit ratio matters/);
  assert.ok(!pack.markdown.includes('Intro paragraph'));
  assert.ok(!pack.markdown.includes('Closing paragraph'));

  // No term hits: falls back to the opening paragraphs of the first assistant message.
  const fallback = buildContextPack([{ item, score: null }], { query: 'zzz-unknown', maxChars: 12000, includeAssistant: true });
  assert.match(fallback.markdown, /Intro paragraph about general things/);
});

test('respects maxChars and reports omitted conversations and truncation', () => {
  const dir = tempDir();
  const records = Array.from({ length: 12 }, (_, i) =>
    makeRecord(i, {
      platform: i % 2 ? 'Claude' : 'ChatGPT',
      title: `Context note ${i}`,
      question: `alpha question number ${i} `.repeat(12),
      answer: `alpha answer number ${i} `.repeat(30),
    }),
  );
  writeBackup(dir, records);
  const index = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  const items = index.indexed.map((item) => ({ item, score: 10 }));

  const pack = buildContextPack(items, { query: 'alpha', maxChars: 2000, includeAssistant: true });
  assert.ok(pack.markdown.length <= 2000, `pack is ${pack.markdown.length} chars`);
  assert.equal(pack.includedConversations, pack.chats.length);
  assert.ok(pack.omittedConversations > 0);
  assert.equal(pack.omittedConversations, 12 - pack.chats.length);
  assert.equal(pack.truncated, true);
  assert.match(pack.markdown, /more conversations matched but were left out to fit max_chars \(2000\)/);
  assert.equal(pack.characters, pack.markdown.length);
});

test('hard-truncates to maxChars even for a single enormous conversation', () => {
  const dir = tempDir();
  writeBackup(dir, [
    makeRecord(0, {
      platform: 'ChatGPT',
      title: 'Huge conversation',
      question: 'q'.repeat(5000),
      answer: 'a'.repeat(50_000),
    }),
  ]);
  const index = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  const pack = buildContextPack([{ item: index.indexed[0], score: null }], {
    maxChars: 1200,
    includeAssistant: true,
  });
  assert.ok(pack.markdown.length <= 1200, `pack is ${pack.markdown.length} chars`);
  assert.equal(pack.truncated, true);
  assert.equal(pack.includedConversations, 1);
  assert.ok(pack.markdown.includes('Huge conversation'));
});

test('is deterministic for the same input', () => {
  const items = sampleItems('모의');
  const first = buildContextPack(items, { query: '모의', maxChars: 6000, includeAssistant: true });
  const second = buildContextPack(items, { query: '모의', maxChars: 6000, includeAssistant: true });
  assert.equal(first.markdown, second.markdown);
  assert.equal(first.chats.length, 2);
});
