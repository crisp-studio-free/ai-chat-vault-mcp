import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContextPack, type ContextPackItem } from './context-pack.js';
import { markdownFilename, obsidianFilename, toMarkdown, toObsidian } from './export.js';
import {
  FREE_LIST_LIMIT,
  FREE_RECENT_LIMIT,
  MAX_SEARCH_LIMIT,
  PRO_LIST_LIMIT,
  type Entitlement,
  type LicenseManager,
} from './license.js';
import { matchesFilters, parseDateBoundary, searchChats } from './search.js';
import { computeStats } from './stats.js';
import { oneLine, truncateText } from './text.js';
import type { IndexedChat, VaultIndex } from './types.js';
import { findChat, type VaultStore } from './vault.js';
import { BUNDLE_NAME } from './version.js';

export interface ToolTextResult {
  text: string;
  isError?: boolean;
}

export interface ToolDeps {
  store: VaultStore;
  license: LicenseManager;
}

function jsonText(value: unknown): ToolTextResult {
  return { text: JSON.stringify(value, null, 2) };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

function expandHomePath(value: string): string {
  const v = String(value).trim();
  if (v === '~') return os.homedir();
  if (v.startsWith('~/') || v.startsWith('~\\')) return path.join(os.homedir(), v.slice(2));
  return path.resolve(v);
}

const PRO_INCLUDES = [
  'Unlimited search across the whole vault (Free: latest 20 conversations)',
  'export_chat_markdown — Markdown or Obsidian notes',
  'build_context_pack — paste-ready context from several conversations',
  'Up to 5 devices per license key, self-serve deactivation in the Polar customer portal',
];

function proOffer(entitlement: Entitlement) {
  return {
    name: BUNDLE_NAME,
    price: 'US$19 one-time · lifetime · not a subscription',
    includes: PRO_INCLUDES,
    checkout_url: entitlement.checkoutUrl,
    activate:
      'After purchase, run `node server.mjs --activate CSMV-...` (or set AI_CHAT_VAULT_LICENSE_KEY in your MCP client env) and restart the client.',
  };
}

function proRequired(feature: string, entitlement: Entitlement): ToolTextResult {
  return jsonText({
    ok: false,
    error: 'pro_required',
    feature,
    tier: 'free',
    message: `${feature} is a Pro feature. Free covers your ${FREE_RECENT_LIMIT} most recent conversations (list_recent_chats, search_chats, get_chat, get_vault_stats). Pro unlocks the whole vault, export_chat_markdown and build_context_pack.`,
    pro: proOffer(entitlement),
  });
}

function noVault(index: VaultIndex): ToolTextResult {
  return jsonText({
    ok: false,
    error: 'no_vault_found',
    message:
      'No AI Chat Vault conversations were found on this machine. In the AI Chat Vault extension press "Backup" (or the Pro "Obsidian export" / "Google Drive backup") and keep the downloaded file in your Downloads folder — it is picked up automatically. Alternatively set AI_CHAT_VAULT_PATH to the export file or a folder.',
    searched_directories: index.directories,
    warnings: index.warnings,
    how_to: {
      backup: 'AI Chat Vault extension → Backup → AI-Chat-Vault-backup.json (Downloads is scanned automatically)',
      obsidian: 'AI Chat Vault Pro → Obsidian export (single .md note or the ZIP) → keep in Downloads or extract anywhere',
      drive_backup: 'AI Chat Vault Pro → Google Drive backup kit ZIP → keep in Downloads',
      custom_path:
        'Set AI_CHAT_VAULT_PATH=/absolute/path/to/AI-Chat-Vault-backup.json (or a folder, or several separated by the OS path separator) in the MCP server env',
    },
  });
}

function upgradeNote(entitlement: Entitlement, detail: string) {
  return {
    message: `${detail} Pro (${BUNDLE_NAME}, US$19 one-time) unlocks the whole vault and the export / context-pack tools.`,
    pro: proOffer(entitlement),
  };
}

function hitToJson(hit: {
  chat: { id: string; title: string; platform: string; savedAt: string | null; url: string };
  score: number;
  messageIndex: number | null;
  messageId: string | null;
  role: string | null;
  snippet: string;
  matchedInTitle: boolean;
}) {
  return {
    id: hit.chat.id,
    title: hit.chat.title,
    platform: hit.chat.platform,
    saved_at: hit.chat.savedAt,
    url: hit.chat.url,
    message_index: hit.messageIndex,
    message_id: hit.messageId,
    role: hit.role,
    snippet: hit.snippet,
    score: hit.score,
    matched_in_title: hit.matchedInTitle,
  };
}

function chatSummary(ic: IndexedChat) {
  const firstUser = ic.chat.messages.find((m) => m.role === 'user');
  return {
    id: ic.chat.id,
    title: ic.chat.title,
    platform: ic.chat.platform,
    saved_at: ic.chat.savedAt,
    url: ic.chat.url,
    message_count: ic.chat.messages.length,
    characters: ic.characterCount,
    tags: ic.chat.tags,
    first_question: firstUser ? truncateText(oneLine(firstUser.content), 160).text : '',
  };
}

function parseFilterDates(args: { from?: string; to?: string }): { fromMs: number | null; toMs: number | null; error?: ToolTextResult } {
  let fromMs: number | null = null;
  let toMs: number | null = null;
  if (args.from) {
    fromMs = parseDateBoundary(args.from, 'from');
    if (fromMs === null) {
      return { fromMs, toMs, error: jsonText({ ok: false, error: 'invalid_date', message: '"from" must be YYYY-MM-DD or an ISO 8601 date-time.' }) };
    }
  }
  if (args.to) {
    toMs = parseDateBoundary(args.to, 'to');
    if (toMs === null) {
      return { fromMs, toMs, error: jsonText({ ok: false, error: 'invalid_date', message: '"to" must be YYYY-MM-DD or an ISO 8601 date-time.' }) };
    }
  }
  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return { fromMs, toMs, error: jsonText({ ok: false, error: 'invalid_date_range', message: '"from" must not be later than "to".' }) };
  }
  return { fromMs, toMs };
}

export interface SearchChatsArgs {
  query: string;
  platform?: string;
  from?: string;
  to?: string;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface ListRecentChatsArgs {
  limit?: number;
  offset?: number;
  platform?: string;
  from?: string;
  to?: string;
  tag?: string;
}

export interface GetChatArgs {
  chat_id: string;
  max_message_chars?: number;
}

export interface ExportChatMarkdownArgs {
  chat_id: string;
  format?: 'markdown' | 'obsidian';
  output_path?: string;
  overwrite?: boolean;
}

export interface BuildContextPackArgs {
  query?: string;
  chat_ids?: string[];
  platform?: string;
  from?: string;
  to?: string;
  tag?: string;
  max_chats?: number;
  max_chars?: number;
  include_assistant?: boolean;
}

export function createToolHandlers(deps: ToolDeps) {
  const { store, license } = deps;

  async function searchChatsTool(args: SearchChatsArgs): Promise<ToolTextResult> {
    const query = String(args.query ?? '').trim();
    if (!query) return jsonText({ ok: false, error: 'invalid_query', message: '"query" must not be empty.' });
    const dates = parseFilterDates(args);
    if (dates.error) return dates.error;

    const entitlement = await license.getEntitlement();
    const index = store.getIndex();
    if (!index.indexed.length) return noVault(index);

    const scope = entitlement.isPro ? index.indexed : index.indexed.slice(0, FREE_RECENT_LIMIT);
    const limit = clampInt(args.limit, 1, MAX_SEARCH_LIMIT, 10);
    const offset = clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0);
    const outcome = searchChats(scope, {
      query,
      platform: args.platform,
      fromMs: dates.fromMs,
      toMs: dates.toMs,
      tag: args.tag,
      limit,
      offset,
    });

    const windowed = !entitlement.isPro && index.indexed.length > FREE_RECENT_LIMIT;
    return jsonText({
      ok: true,
      query,
      terms: outcome.terms,
      tier: entitlement.tier,
      scope: entitlement.isPro ? 'whole_vault' : `latest_${FREE_RECENT_LIMIT}_conversations`,
      searched_conversations: scope.length,
      total_conversations: index.indexed.length,
      total_matches: outcome.totalMatches,
      returned: outcome.hits.length,
      limit,
      offset,
      has_more: offset + outcome.hits.length < outcome.totalMatches,
      results: outcome.hits.map(hitToJson),
      ...(windowed
        ? {
            upgrade: upgradeNote(
              entitlement,
              `Free searches your ${FREE_RECENT_LIMIT} most recent conversations (${index.indexed.length} are in the vault).`,
            ),
          }
        : {}),
    });
  }

  async function listRecentChatsTool(args: ListRecentChatsArgs): Promise<ToolTextResult> {
    const dates = parseFilterDates(args);
    if (dates.error) return dates.error;

    const entitlement = await license.getEntitlement();
    const index = store.getIndex();
    if (!index.indexed.length) return noVault(index);

    const scope = entitlement.isPro ? index.indexed : index.indexed.slice(0, FREE_RECENT_LIMIT);
    const maxLimit = entitlement.isPro ? PRO_LIST_LIMIT : FREE_LIST_LIMIT;
    const requested = clampInt(args.limit, 1, 10_000, 10);
    const limit = Math.min(requested, maxLimit);
    const offset = clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0);
    const filtered = scope.filter((ic) =>
      matchesFilters(ic, { platform: args.platform, fromMs: dates.fromMs, toMs: dates.toMs, tag: args.tag }),
    );
    const page = filtered.slice(offset, offset + limit);
    const windowed = !entitlement.isPro && index.indexed.length > FREE_RECENT_LIMIT;

    return jsonText({
      ok: true,
      tier: entitlement.tier,
      scope: entitlement.isPro ? 'whole_vault' : `latest_${FREE_RECENT_LIMIT}_conversations`,
      window_conversations: scope.length,
      total_conversations: index.indexed.length,
      matched: filtered.length,
      offset,
      limit,
      limit_clamped: limit < requested,
      returned: page.length,
      has_more: offset + page.length < filtered.length,
      chats: page.map(chatSummary),
      ...(windowed
        ? {
            upgrade: upgradeNote(
              entitlement,
              `Free lists your ${FREE_RECENT_LIMIT} most recent conversations (${index.indexed.length} are in the vault).`,
            ),
          }
        : {}),
    });
  }

  async function getChatTool(args: GetChatArgs): Promise<ToolTextResult> {
    const entitlement = await license.getEntitlement();
    const index = store.getIndex();
    if (!index.indexed.length) return noVault(index);

    const lookup = findChat(index, args.chat_id);
    if (!lookup.ok) {
      if (lookup.error === 'ambiguous') {
        return jsonText({
          ok: false,
          error: 'ambiguous_id',
          message: 'That id prefix matches more than one conversation. Use a longer id.',
          candidates: lookup.candidates,
        });
      }
      return jsonText({
        ok: false,
        error: 'not_found',
        message: 'No conversation matches that id. Use search_chats or list_recent_chats to find a chat id (or pass the full id / source URL).',
      });
    }

    const ic = lookup.item;
    if (!entitlement.isPro) {
      const position = index.indexed.findIndex((item) => item.chat.id === ic.chat.id);
      if (position >= FREE_RECENT_LIMIT) {
        return proRequired(`get_chat on conversations older than your latest ${FREE_RECENT_LIMIT}`, entitlement);
      }
    }

    const maxChars = clampInt(args.max_message_chars, 200, 2_000_000, 20_000);
    let truncated = false;
    const messages = ic.chat.messages.map((m, i) => {
      const cut = truncateText(m.content, maxChars);
      if (cut.truncated) truncated = true;
      return {
        index: i,
        id: m.id,
        role: m.role,
        content: cut.text,
        characters: m.content.length,
        ...(cut.truncated ? { truncated: true } : {}),
      };
    });

    return jsonText({
      ok: true,
      tier: entitlement.tier,
      chat: {
        id: ic.chat.id,
        title: ic.chat.title,
        platform: ic.chat.platform,
        url: ic.chat.url,
        saved_at: ic.chat.savedAt,
        created_at: ic.chat.createdAt,
        tags: ic.chat.tags,
        warnings: ic.chat.warnings,
        message_count: ic.chat.messages.length,
        characters: ic.characterCount,
        source_kind: ic.chat.sourceKind,
      },
      messages,
      truncated,
    });
  }

  async function getVaultStatsTool(args: { include_sources?: boolean } = {}): Promise<ToolTextResult> {
    const entitlement = await license.getEntitlement();
    const index = store.getIndex();
    const stats = computeStats(index);
    const windowed = !entitlement.isPro && index.indexed.length > FREE_RECENT_LIMIT;

    return jsonText({
      ok: true,
      tier: entitlement.tier,
      vault: {
        conversations: stats.conversations,
        messages: stats.messages,
        characters: stats.characters,
        platforms: stats.platforms,
        first_saved_at: stats.first_saved_at,
        last_saved_at: stats.last_saved_at,
        tags: stats.tags.slice(0, 30),
      },
      ...(args.include_sources === false ? {} : { sources: stats.sources, directories: stats.directories }),
      warnings: stats.warnings,
      license: {
        tier: entitlement.tier,
        status: entitlement.status,
        reason: entitlement.reason,
        is_pro: entitlement.isPro,
      },
      ...(windowed
        ? {
            upgrade: upgradeNote(
              entitlement,
              `Free works on your ${FREE_RECENT_LIMIT} most recent conversations (${index.indexed.length} are in the vault).`,
            ),
          }
        : {}),
    });
  }

  async function exportChatMarkdownTool(args: ExportChatMarkdownArgs): Promise<ToolTextResult> {
    const entitlement = await license.getEntitlement();
    if (!entitlement.isPro) return proRequired('export_chat_markdown', entitlement);
    const index = store.getIndex();
    if (!index.indexed.length) return noVault(index);

    const lookup = findChat(index, args.chat_id);
    if (!lookup.ok) {
      return jsonText({
        ok: false,
        error: lookup.error === 'ambiguous' ? 'ambiguous_id' : 'not_found',
        message: 'No conversation matches that id. Use search_chats or list_recent_chats to find a chat id.',
        ...(lookup.error === 'ambiguous' ? { candidates: lookup.candidates } : {}),
      });
    }

    const chat = lookup.item.chat;
    const format = args.format === 'obsidian' ? 'obsidian' : 'markdown';
    const document = format === 'obsidian' ? toObsidian(chat) : toMarkdown(chat);
    const filename = format === 'obsidian' ? obsidianFilename(chat) : markdownFilename(chat);

    if (args.output_path && args.output_path.trim()) {
      const target = expandHomePath(args.output_path);
      try {
        const stat = fs.existsSync(target) ? fs.statSync(target) : null;
        if (stat?.isDirectory()) {
          return jsonText({ ok: false, error: 'invalid_output_path', message: 'output_path points to a directory. Pass a file path.' });
        }
        if (stat && !args.overwrite) {
          return jsonText({
            ok: false,
            error: 'file_exists',
            path: target,
            message: 'That file already exists. Pass overwrite: true to replace it, or choose another output_path.',
          });
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, document, 'utf8');
        return jsonText({
          ok: true,
          format,
          filename,
          saved_to: target,
          bytes: Buffer.byteLength(document, 'utf8'),
          characters: document.length,
        });
      } catch (error) {
        return jsonText({ ok: false, error: 'write_failed', message: (error as Error).message });
      }
    }

    return { text: document };
  }

  async function buildContextPackTool(args: BuildContextPackArgs): Promise<ToolTextResult> {
    const entitlement = await license.getEntitlement();
    if (!entitlement.isPro) return proRequired('build_context_pack', entitlement);
    const index = store.getIndex();
    if (!index.indexed.length) return noVault(index);

    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const chatIds = Array.isArray(args.chat_ids) ? args.chat_ids.filter((id) => typeof id === 'string' && id.trim()) : [];
    if (!query && !chatIds.length) {
      return jsonText({
        ok: false,
        error: 'missing_query',
        message: 'Provide "query" (the vault is searched and the best matches are packed) or "chat_ids" (specific conversations, in order).',
      });
    }

    const maxChats = clampInt(args.max_chats, 1, 20, 5);
    const maxChars = clampInt(args.max_chars, 1000, 60_000, 12_000);
    const items: ContextPackItem[] = [];
    const missingIds: string[] = [];

    if (chatIds.length) {
      for (const id of chatIds.slice(0, 100)) {
        const lookup = findChat(index, id);
        if (lookup.ok) items.push({ item: lookup.item, score: null });
        else missingIds.push(id);
      }
    } else {
      const dates = parseFilterDates(args);
      if (dates.error) return dates.error;
      const outcome = searchChats(index.indexed, {
        query,
        platform: args.platform,
        fromMs: dates.fromMs,
        toMs: dates.toMs,
        tag: args.tag,
        limit: maxChats,
        offset: 0,
      });
      for (const hit of outcome.hits) {
        const ic = index.byId.get(hit.chat.id);
        if (ic) items.push({ item: ic, score: hit.score });
      }
    }

    if (!items.length) {
      return jsonText({
        ok: false,
        error: 'no_matches',
        message: chatIds.length
          ? 'None of the given chat_ids matched a conversation in the vault.'
          : 'No conversations matched that query. Try fewer words or a different filter.',
        missing_ids: missingIds,
      });
    }

    const pack = buildContextPack(items.slice(0, maxChats), {
      query: query || undefined,
      maxChars,
      includeAssistant: args.include_assistant !== false,
    });
    return { text: pack.markdown };
  }

  return {
    searchChats: searchChatsTool,
    listRecentChats: listRecentChatsTool,
    getChat: getChatTool,
    getVaultStats: getVaultStatsTool,
    exportChatMarkdown: exportChatMarkdownTool,
    buildContextPack: buildContextPackTool,
  };
}
