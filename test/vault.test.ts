import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { toObsidian } from '../src/export.js';
import { findChat, normalizeRecord, VaultStore } from '../src/vault.js';
import {
  SAMPLE_BACKUP,
  SAMPLE_DRIVE_ZIP,
  SAMPLE_OBSIDIAN_DIR,
  SAMPLE_OBSIDIAN_ZIP,
  SAMPLES,
  jsonResponse,
  makeBackup,
  makeRecord,
  sha256,
  tempDir,
  writeBackup,
} from './helpers.js';

test('loads, de-duplicates and indexes the real extension exports as one 3-chat vault', () => {
  const store = new VaultStore({ paths: [SAMPLES], autoDiscover: false, env: {}, refreshMs: 0 });
  const index = store.getIndex(true);
  assert.equal(index.chats.length, 3);
  assert.equal(index.sources.length, 6);
  assert.equal(index.byId.size, 3);

  const python = index.chats.find((c) => c.title === 'Python 반복문 정리');
  assert.ok(python);
  // The JSON backup outranks the Obsidian notes and ZIPs that hold the same conversation.
  assert.equal(python.sourceKind, 'backup');
  assert.equal(python.sourceFile, SAMPLE_BACKUP);
  assert.equal(python.id, sha256('https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f'));
  assert.deepEqual(python.tags, ['ai-chat-vault', 'chatgpt']);
  assert.equal(python.messages.length, 2);
  assert.equal(python.messages[0].id, 'm0');
  assert.equal(python.schemaVersion, 1);

  // Newest saved conversation comes first.
  assert.deepEqual(
    index.chats.map((c) => c.title),
    ['별자리 요약', '민트초코 지표 정리', 'Python 반복문 정리'],
  );
  assert.deepEqual(index.warnings, []);
});

test('reads backup JSON, single-record JSON, Obsidian notes, and ZIP exports individually', () => {
  const fromBackup = new VaultStore({ paths: [SAMPLE_BACKUP], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  assert.equal(fromBackup.chats.length, 3);
  assert.ok(fromBackup.chats.every((c) => c.sourceKind === 'backup'));

  const fromObsidianDir = new VaultStore({ paths: [SAMPLE_OBSIDIAN_DIR], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  assert.equal(fromObsidianDir.chats.length, 3);
  assert.ok(fromObsidianDir.chats.every((c) => c.sourceKind === 'obsidian'));
  // Obsidian notes derive the same conversation ids as the extension.
  assert.deepEqual(
    fromObsidianDir.chats.map((c) => c.id).sort(),
    fromBackup.chats.map((c) => c.id).sort(),
  );

  const fromObsidianZip = new VaultStore({ paths: [SAMPLE_OBSIDIAN_ZIP], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  assert.equal(fromObsidianZip.chats.length, 3);
  assert.equal(fromObsidianZip.sources[0].kind, 'zip');
  assert.ok(fromObsidianZip.chats.every((c) => c.sourceKind === 'obsidian' && (c.sourceMember ?? '').startsWith('Obsidian-Vault/')));

  const fromDriveZip = new VaultStore({ paths: [SAMPLE_DRIVE_ZIP], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  assert.equal(fromDriveZip.chats.length, 3);
  assert.ok(fromDriveZip.chats.some((c) => c.sourceKind === 'backup'), 'backup JSON inside the ZIP should outrank its markdown notes');

  const dir = tempDir();
  const record = makeRecord(1, { title: 'Single record' });
  fs.writeFileSync(path.join(dir, 'one.json'), JSON.stringify(record));
  const fromRecord = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  assert.equal(fromRecord.chats.length, 1);
  assert.equal(fromRecord.chats[0].sourceKind, 'record');
  assert.equal(fromRecord.chats[0].title, 'Single record');
  assert.equal(fromRecord.sources[0].kind, 'json-record');
});

test('normalizes tags, ids and validation like the extension record schema', () => {
  const chat = normalizeRecord(
    {
      url: 'https://claude.ai/chat/tag-test',
      title: 'Tag test',
      messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }],
      tags: ['Research', '#work', 'research'],
    },
    '/tmp/x.json',
  );
  assert.ok(chat);
  assert.deepEqual(chat.tags, ['ai-chat-vault', 'claude', 'research', 'work']);
  assert.equal(chat.id, sha256('https://claude.ai/chat/tag-test'));
  assert.equal(chat.platform, 'Claude');
  assert.equal(chat.savedAt, null);

  // Invalid records are skipped, not crashed on.
  assert.equal(normalizeRecord({ url: 'https://chatgpt.com/c/x', messages: [] }, '/tmp/x.json'), null);
  assert.equal(normalizeRecord({ url: 'https://chatgpt.com/c/x', messages: [{ role: 'system', content: 'x' }] }, '/tmp/x.json'), null);
  assert.equal(normalizeRecord({ messages: [{ role: 'user', content: 'x' }] }, '/tmp/x.json'), null);
  assert.equal(normalizeRecord(null, '/tmp/x.json'), null);

  // Explicit 64-hex ids are kept.
  const customId = 'ab'.repeat(32);
  const withId = normalizeRecord(
    { id: customId, url: 'https://chatgpt.com/c/custom', title: 'Custom', messages: [{ role: 'user', content: 'q' }] },
    '/tmp/x.json',
  );
  assert.equal(withId?.id, customId);
  // Control characters are stripped from titles, like validateConversation.
  const noisy = normalizeRecord(
    { url: 'https://chatgpt.com/c/noisy', title: 'A\u0000B\u001fC', messages: [{ role: 'user', content: 'q' }] },
    '/tmp/x.json',
  );
  assert.equal(noisy?.title, 'A B C');
});

test('merges duplicate conversations across sources and keeps the richer JSON version', () => {
  const dir = tempDir();
  const record = makeRecord(7, { platform: 'ChatGPT', title: 'Shared chat', tags: ['from-json'] });
  const chat = normalizeRecord(record, path.join(dir, 'backup.json'))!;
  fs.writeFileSync(path.join(dir, 'note.md'), toObsidian({ ...chat, tags: [...chat.tags, 'from-obsidian'] }));
  writeBackup(dir, [record]);
  const index = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);
  assert.equal(index.chats.length, 1);
  assert.equal(index.chats[0].sourceKind, 'backup');
  assert.ok(index.chats[0].tags.includes('from-json'));
  assert.ok(index.chats[0].tags.includes('from-obsidian'));
});

test('auto-discovers exports in ~/.ai-chat-vault, Downloads and Documents only', () => {
  const home = tempDir('acv-home-');
  fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true });
  fs.mkdirSync(path.join(home, 'Documents', 'AI-Chat-Vault-Obsidian-2026-12-22'), { recursive: true });
  fs.mkdirSync(path.join(home, '.ai-chat-vault'), { recursive: true });

  writeBackup(path.join(home, 'Downloads'), [makeRecord(1, { platform: 'ChatGPT', title: 'From downloads' })]);
  // A random JSON in Downloads must be ignored.
  fs.writeFileSync(path.join(home, 'Downloads', 'random.json'), JSON.stringify({ hello: 'world' }));

  const noteRecord = makeRecord(2, { platform: 'Claude', title: 'From documents folder' });
  const noteChat = normalizeRecord(noteRecord, 'x')!;
  fs.writeFileSync(
    path.join(home, 'Documents', 'AI-Chat-Vault-Obsidian-2026-12-22', '2026-12-22 - From documents folder.md'),
    toObsidian(noteChat),
  );

  fs.writeFileSync(path.join(home, '.ai-chat-vault', 'drop.json'), JSON.stringify(makeBackup([makeRecord(3, { platform: 'Gemini', title: 'From drop folder' })])));

  const store = new VaultStore({ homeDir: home, env: {}, refreshMs: 0 });
  const index = store.getIndex(true);
  assert.deepEqual(index.chats.map((c) => c.title).sort(), ['From documents folder', 'From downloads', 'From drop folder']);
  assert.ok(index.directories.some((d) => d.endsWith('Downloads')));
  assert.ok(index.directories.some((d) => d.endsWith('Documents')));
  assert.ok(index.directories.some((d) => d.endsWith('.ai-chat-vault')));
});

test('AI_CHAT_VAULT_PATH and --no-autodiscover are honoured', () => {
  const dir = tempDir();
  const a = writeBackup(dir, [makeRecord(10, { title: 'Env chat A' })], 'a.json');
  const b = writeBackup(dir, [makeRecord(11, { title: 'Env chat B' })], 'b.json');
  const store = new VaultStore({ env: { AI_CHAT_VAULT_PATH: [a, b].join(path.delimiter) }, homeDir: tempDir(), refreshMs: 0 });
  const index = store.getIndex(true);
  assert.deepEqual(index.chats.map((c) => c.title).sort(), ['Env chat A', 'Env chat B']);

  const noAuto = new VaultStore({ autoDiscover: false, env: {}, homeDir: tempDir(), refreshMs: 0 });
  assert.equal(noAuto.getIndex(true).chats.length, 0);
  const autoOffByEnv = new VaultStore({ env: { AI_CHAT_VAULT_MCP_NO_AUTODISCOVER: '1' }, homeDir: tempDir(), refreshMs: 0 });
  assert.equal(autoOffByEnv.getIndex(true).chats.length, 0);
});

test('reports missing paths and non-vault files as warnings instead of failing', () => {
  const dir = tempDir();
  const junk = path.join(dir, 'not-a-vault.json');
  fs.writeFileSync(junk, JSON.stringify({ hello: 'world' }));
  const store = new VaultStore({ paths: [path.join(dir, 'missing.json'), junk], autoDiscover: false, env: {}, refreshMs: 0 });
  const index = store.getIndex(true);
  assert.equal(index.chats.length, 0);
  assert.ok(index.warnings.some((w) => w.includes('Vault path not found')));
  assert.ok(index.warnings.some((w) => w.includes('not an AI Chat Vault export')));
});

test('re-reads a changed export file on the next scan (live refresh)', () => {
  const dir = tempDir();
  const file = writeBackup(dir, [makeRecord(20, { title: 'First version' })]);
  const store = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 });
  assert.equal(store.getIndex(true).chats.length, 1);
  fs.writeFileSync(file, JSON.stringify(makeBackup([makeRecord(20, { title: 'First version' }), makeRecord(21, { title: 'Second chat' })]), null, 2));
  const index = store.getIndex(true);
  assert.equal(index.chats.length, 2);
  assert.ok(index.chats.some((c) => c.title === 'Second chat'));

  fs.rmSync(file);
  assert.equal(store.getIndex(true).chats.length, 0);
});

test('findChat resolves full ids, id prefixes, URLs and reports ambiguity', () => {
  const dir = tempDir();
  const records = [
    { ...makeRecord(30), id: 'abc123' + '0'.repeat(58), url: 'https://chatgpt.com/c/prefix-one', title: 'Prefix one' },
    { ...makeRecord(31), id: 'abc123' + 'f'.repeat(58), url: 'https://chatgpt.com/c/prefix-two', title: 'Prefix two' },
  ];
  // Explicit ids must be 64 hex chars; rebuild properly.
  records[0].id = 'abc123' + '0'.repeat(58);
  records[1].id = 'abc123' + 'f'.repeat(58);
  writeBackup(dir, records);
  const index = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 0 }).getIndex(true);

  const full = findChat(index, records[0].id as string);
  assert.ok(full.ok && full.item.chat.title === 'Prefix one');

  const ambiguous = findChat(index, 'abc123');
  assert.equal(ambiguous.ok, false);
  if (!ambiguous.ok) {
    assert.equal(ambiguous.error, 'ambiguous');
    assert.equal(ambiguous.candidates?.length, 2);
  }

  const byUrl = findChat(index, 'https://chatgpt.com/c/prefix-two?utm_source=x');
  assert.ok(byUrl.ok && byUrl.item.chat.title === 'Prefix two');

  assert.deepEqual(findChat(index, 'deadbeef'), { ok: false, error: 'not_found' });
  assert.deepEqual(findChat(index, ''), { ok: false, error: 'not_found' });
});

test('getIndex serves the cached index within the refresh window', () => {
  let clock = 1_000_000;
  const dir = tempDir();
  writeBackup(dir, [makeRecord(40)]);
  const store = new VaultStore({ paths: [dir], autoDiscover: false, env: {}, refreshMs: 5000, now: () => clock });
  const first = store.getIndex();
  clock += 1000;
  const second = store.getIndex();
  assert.equal(first, second);
  clock += 6000;
  const third = store.getIndex(true);
  assert.notEqual(third, first);
  assert.equal(third.chats.length, 1);
});

test('jsonResponse helper sanity for license tests', async () => {
  const response = jsonResponse({ ok: true });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});
