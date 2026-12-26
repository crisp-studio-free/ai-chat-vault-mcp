import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { LicenseManager, FREE_RECENT_LIMIT } from '../src/license.js';
import { createToolHandlers } from '../src/tools.js';
import { VaultStore } from '../src/vault.js';
import {
  TEST_CHECKOUT_URL,
  TEST_ORG_ID,
  makeRecord,
  sha256,
  tempDir,
  writeBackup,
  writeStoredLicense,
} from './helpers.js';

function parse(result: { text: string }): any {
  return JSON.parse(result.text);
}

function setup(options: { count?: number; pro?: boolean; records?: Record<string, unknown>[] } = {}) {
  const count = options.count ?? 30;
  const vaultDir = tempDir('acv-vault-');
  const configDir = tempDir('acv-cfg-');
  const records =
    options.records ??
    Array.from({ length: count }, (_, i) =>
      makeRecord(i, {
        platform: (['ChatGPT', 'Claude', 'Gemini'] as const)[i % 3],
        title: `Vault chat ${String(i).padStart(2, '0')}`,
        question: `alpha question ${i} keyword-${String(i).padStart(2, '0')}`,
        answer: `alpha answer ${i} for keyword-${String(i).padStart(2, '0')}`,
      }),
    );
  writeBackup(vaultDir, records);
  if (options.pro) writeStoredLicense(configDir, { lastValidatedAt: new Date().toISOString() });
  const store = new VaultStore({ paths: [vaultDir], autoDiscover: false, env: {}, refreshMs: 0 });
  const license = new LicenseManager({
    configDir,
    env: {},
    organizationId: TEST_ORG_ID,
    checkoutUrl: TEST_CHECKOUT_URL,
    fetchImpl: (async () => {
      throw new Error('network must not be used in these tests');
    }) as typeof fetch,
  });
  return { handlers: createToolHandlers({ store, license }), store, configDir, vaultDir, records };
}

function idOf(n: number): string {
  const platform = (['ChatGPT', 'Claude', 'Gemini'] as const)[n % 3];
  const slug = `chat-${String(n).padStart(4, '0')}`;
  const url =
    platform === 'ChatGPT'
      ? `https://chatgpt.com/c/${slug}`
      : platform === 'Claude'
        ? `https://claude.ai/chat/${slug}`
        : `https://gemini.google.com/app/${slug}`;
  return sha256(url);
}

test('free search covers only the 20 most recent conversations and advertises the upgrade', async () => {
  const { handlers } = setup({ count: 30 });
  const res = parse(await handlers.searchChats({ query: 'alpha', limit: 50 }));
  assert.equal(res.ok, true);
  assert.equal(res.tier, 'free');
  assert.equal(res.scope, 'latest_20_conversations');
  assert.equal(res.total_conversations, 30);
  assert.equal(res.searched_conversations, FREE_RECENT_LIMIT);
  assert.equal(res.total_matches, 20);
  assert.equal(res.returned, 20);
  assert.ok(res.upgrade?.pro?.checkout_url === TEST_CHECKOUT_URL);
  // Newest chats (29 down to 10) are searchable; the older 10 are not.
  const titles = res.results.map((r: any) => r.title);
  assert.ok(titles.includes('Vault chat 29'));
  assert.ok(titles.includes('Vault chat 10'));
  assert.ok(!titles.includes('Vault chat 09'));
  assert.ok(!titles.includes('Vault chat 00'));
});

test('free list is clamped to 20 conversations', async () => {
  const { handlers } = setup({ count: 30 });
  const res = parse(await handlers.listRecentChats({ limit: 50 }));
  assert.equal(res.ok, true);
  assert.equal(res.limit, 20);
  assert.equal(res.limit_clamped, true);
  assert.equal(res.returned, 20);
  assert.equal(res.window_conversations, 20);
  assert.equal(res.total_conversations, 30);
  assert.equal(res.chats[0].title, 'Vault chat 29');
  assert.equal(res.chats[19].title, 'Vault chat 10');
  assert.ok(res.upgrade);

  const small = parse(await handlers.listRecentChats({ limit: 3, offset: 1 }));
  assert.equal(small.returned, 3);
  assert.equal(small.chats[0].title, 'Vault chat 28');
  assert.equal(small.limit_clamped, false);
});

test('free get_chat opens the latest 20 but asks for Pro on older conversations', async () => {
  const { handlers } = setup({ count: 30 });

  const recent = parse(await handlers.getChat({ chat_id: idOf(29) }));
  assert.equal(recent.ok, true);
  assert.equal(recent.chat.title, 'Vault chat 29');
  assert.equal(recent.messages.length, 2);
  assert.equal(recent.messages[0].role, 'user');
  assert.match(recent.messages[0].content, /alpha question 29/);

  const boundary = parse(await handlers.getChat({ chat_id: idOf(10) }));
  assert.equal(boundary.ok, true);

  const older = parse(await handlers.getChat({ chat_id: idOf(9) }));
  assert.equal(older.ok, false);
  assert.equal(older.error, 'pro_required');
  assert.equal(older.tier, 'free');
  assert.equal(older.pro.checkout_url, TEST_CHECKOUT_URL);
  assert.ok(older.pro.includes.length >= 3);
});

test('free tier is blocked from export_chat_markdown and build_context_pack', async () => {
  const { handlers } = setup({ count: 30 });
  const exportRes = parse(await handlers.exportChatMarkdown({ chat_id: idOf(29) }));
  assert.equal(exportRes.ok, false);
  assert.equal(exportRes.error, 'pro_required');
  assert.equal(exportRes.feature, 'export_chat_markdown');

  const packRes = parse(await handlers.buildContextPack({ query: 'alpha' }));
  assert.equal(packRes.ok, false);
  assert.equal(packRes.error, 'pro_required');
  assert.equal(packRes.feature, 'build_context_pack');
});

test('get_vault_stats is available on Free and shows the whole vault', async () => {
  const { handlers } = setup({ count: 30 });
  const res = parse(await handlers.getVaultStats({}));
  assert.equal(res.ok, true);
  assert.equal(res.tier, 'free');
  assert.equal(res.vault.conversations, 30);
  assert.equal(res.vault.messages, 60);
  assert.equal(res.vault.platforms.length, 3);
  assert.equal(res.license.tier, 'free');
  assert.equal(res.license.is_pro, false);
  assert.ok(res.upgrade);

  const compact = parse(await handlers.getVaultStats({ include_sources: false }));
  assert.equal(compact.sources, undefined);
});

test('pro search covers the whole vault with no upgrade notice', async () => {
  const { handlers } = setup({ count: 30, pro: true });
  const res = parse(await handlers.searchChats({ query: 'alpha', limit: 50 }));
  assert.equal(res.tier, 'pro');
  assert.equal(res.scope, 'whole_vault');
  assert.equal(res.searched_conversations, 30);
  assert.equal(res.total_matches, 30);
  assert.equal(res.returned, 30);
  assert.equal(res.upgrade, undefined);
  assert.ok(res.results.some((r: any) => r.title === 'Vault chat 00'));
});

test('pro list returns the whole vault and old conversations open', async () => {
  const { handlers } = setup({ count: 30, pro: true });
  const res = parse(await handlers.listRecentChats({ limit: 100 }));
  assert.equal(res.tier, 'pro');
  assert.equal(res.scope, 'whole_vault');
  assert.equal(res.returned, 30);
  assert.equal(res.limit, 100);
  assert.equal(res.upgrade, undefined);

  const oldest = parse(await handlers.getChat({ chat_id: idOf(0) }));
  assert.equal(oldest.ok, true);
  assert.equal(oldest.chat.title, 'Vault chat 00');
});

test('get_chat resolves URL and id-prefix inputs and truncates long messages on request', async () => {
  const records = [
    makeRecord(0, {
      platform: 'ChatGPT',
      title: 'Long answer chat',
      question: 'short question',
      answer: 'A'.repeat(1200),
    }),
  ];
  const { handlers } = setup({ records, pro: true });
  const id = idOf(0);

  const byUrl = parse(await handlers.getChat({ chat_id: 'https://chatgpt.com/c/chat-0000?utm=1' }));
  assert.equal(byUrl.ok, true);
  assert.equal(byUrl.chat.id, id);

  const byPrefix = parse(await handlers.getChat({ chat_id: id.slice(0, 10) }));
  assert.equal(byPrefix.ok, true);
  assert.equal(byPrefix.truncated, false);

  const truncated = parse(await handlers.getChat({ chat_id: id, max_message_chars: 200 }));
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.messages[1].truncated, true);
  assert.equal(truncated.messages[1].content.length, 200);
  assert.equal(truncated.messages[1].characters, 1200);
  assert.equal(truncated.messages[0].truncated, undefined);
});

test('pro export_chat_markdown returns Markdown text, Obsidian notes, and writes files safely', async () => {
  const { handlers } = setup({ count: 30, pro: true });
  const id = idOf(29);

  const md = await handlers.exportChatMarkdown({ chat_id: id });
  assert.ok(md.text.startsWith('# Vault chat 29\n\n- Platform: '));
  assert.ok(md.text.includes('- Source: https://'));
  assert.ok(md.text.includes('## You\n\nalpha question 29'));
  assert.ok(md.text.includes('## Assistant\n\nalpha answer 29'));

  const obsidian = await handlers.exportChatMarkdown({ chat_id: id, format: 'obsidian' });
  assert.ok(obsidian.text.startsWith('---\ntitle: "Vault chat 29"\nsource: '));
  assert.ok(obsidian.text.includes('tags:\n  - ai-chat-vault\n  - '));
  assert.ok(obsidian.text.includes('> [!question] You\n> alpha question 29'));
  assert.ok(obsidian.text.includes('### Assistant\n\nalpha answer 29'));

  const dir = tempDir('acv-export-');
  const target = path.join(dir, 'nested', 'note.md');
  const saved = parse(await handlers.exportChatMarkdown({ chat_id: id, format: 'obsidian', output_path: target }));
  assert.equal(saved.ok, true);
  assert.equal(saved.saved_to, target);
  assert.equal(saved.format, 'obsidian');
  assert.match(saved.filename, /^\d{4}-\d{2}-\d{2} - Vault chat 29\.md$/);
  assert.equal(fs.readFileSync(target, 'utf8'), obsidian.text);

  const collision = parse(await handlers.exportChatMarkdown({ chat_id: id, output_path: target }));
  assert.equal(collision.ok, false);
  assert.equal(collision.error, 'file_exists');

  const overwritten = parse(
    await handlers.exportChatMarkdown({ chat_id: id, format: 'markdown', output_path: target, overwrite: true }),
  );
  assert.equal(overwritten.ok, true);
  assert.equal(fs.readFileSync(target, 'utf8'), md.text);

  const missing = parse(await handlers.exportChatMarkdown({ chat_id: 'deadbeefdeadbeef' }));
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'not_found');
});

test('pro build_context_pack works from a query or explicit chat ids and validates input', async () => {
  const { handlers } = setup({ count: 30, pro: true });

  const pack = await handlers.buildContextPack({ query: 'keyword-12', max_chats: 2 });
  assert.match(pack.text, /^# Context Pack — "keyword-12"/);
  assert.ok(pack.text.includes('Vault chat 12'));
  assert.ok(pack.text.includes('### Question'));
  assert.ok(pack.text.includes('### Answer excerpt'));
  assert.ok(!pack.text.includes('## 3.'));

  const byIds = await handlers.buildContextPack({ chat_ids: [idOf(1), idOf(2)], include_assistant: false });
  const first = byIds.text.indexOf('## 1. Vault chat 01');
  const second = byIds.text.indexOf('## 2. Vault chat 02');
  assert.ok(first > 0 && second > first);
  assert.ok(!byIds.text.includes('### Answer excerpt'));
  assert.ok(!byIds.text.includes('· Score:'));

  const missing = parse(await handlers.buildContextPack({}));
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'missing_query');

  const noMatch = parse(await handlers.buildContextPack({ query: 'nothing-matches-this' }));
  assert.equal(noMatch.ok, false);
  assert.equal(noMatch.error, 'no_matches');

  const withFilters = parse(await handlers.buildContextPack({ query: 'alpha', platform: 'Claude', from: 'not-a-date' }));
  assert.equal(withFilters.ok, false);
  assert.equal(withFilters.error, 'invalid_date');
});

test('invalid dates and empty queries are rejected with clear errors', async () => {
  const { handlers } = setup({ count: 3 });
  assert.equal(parse(await handlers.searchChats({ query: '   ' })).error, 'invalid_query');
  assert.equal(parse(await handlers.searchChats({ query: 'alpha', from: 'yesterday' })).error, 'invalid_date');
  assert.equal(parse(await handlers.searchChats({ query: 'alpha', to: '2026-13-45' })).error, 'invalid_date');
  assert.equal(
    parse(await handlers.listRecentChats({ from: '2026-12-05', to: '2026-12-01' })).error,
    'invalid_date_range',
  );
});

test('date and platform filters work through the tool layer', async () => {
  const { handlers } = setup({ count: 30, pro: true });
  const res = parse(
    await handlers.searchChats({
      query: 'alpha',
      platform: 'claude',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-01T05:00:00.000Z',
      limit: 50,
    }),
  );
  assert.equal(res.ok, true);
  // Claude chats are n = 1, 4, 7, ... (every third). n=1 is 01:00Z; n=4 is 04:00Z on Dec 1; n=7 is 07:00Z.
  const titles = res.results.map((r: any) => r.title);
  assert.ok(titles.includes('Vault chat 01'));
  assert.ok(titles.includes('Vault chat 04'));
  assert.ok(!titles.includes('Vault chat 07'));
  assert.ok(res.results.every((r: any) => r.platform === 'Claude'));
});

test('an empty vault returns no_vault_found with guidance', async () => {
  const emptyDir = tempDir('acv-empty-');
  const configDir = tempDir('acv-cfg-');
  const store = new VaultStore({ paths: [emptyDir], autoDiscover: false, env: {}, refreshMs: 0 });
  const license = new LicenseManager({ configDir, env: {}, organizationId: TEST_ORG_ID, checkoutUrl: TEST_CHECKOUT_URL });
  const handlers = createToolHandlers({ store, license });

  for (const res of [
    parse(await handlers.searchChats({ query: 'alpha' })),
    parse(await handlers.listRecentChats({})),
    parse(await handlers.getChat({ chat_id: 'abc' })),
  ]) {
    assert.equal(res.ok, false);
    assert.equal(res.error, 'no_vault_found');
    assert.ok(res.how_to.backup);
    assert.ok(Array.isArray(res.searched_directories));
  }

  const stats = parse(await handlers.getVaultStats({}));
  assert.equal(stats.ok, true);
  assert.equal(stats.vault.conversations, 0);
});
