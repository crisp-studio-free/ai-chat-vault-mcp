import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mightBeVaultNote, parseObsidianNote } from './obsidian.js';
import { isoOrNull, normalizeText } from './text.js';
import type { ChatSourceKind, IndexedChat, VaultChat, VaultIndex, VaultMessage, VaultSourceInfo } from './types.js';
import { conversationDedupeKey, conversationIdForUrl, platformForUrl, platformSlug } from './url.js';
import { readZip } from './zip.js';

export const BASE_TAG = 'ai-chat-vault';

const MAX_RECORD_MESSAGES = 20_000;
const MAX_RECORD_CHARS = 50_000_000;

export interface VaultStoreOptions {
  /** Explicit files or folders (CLI --vault). */
  paths?: string[];
  /** Scan ~/.ai-chat-vault plus Downloads / Documents / Desktop for AI Chat Vault exports. */
  autoDiscover?: boolean;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** How often getIndex() re-checks files for changes. */
  refreshMs?: number;
  now?: () => number;
}

interface CandidateFile {
  path: string;
  explicit: boolean;
}

interface ParsedFile {
  mtimeMs: number;
  size: number;
  recognized: boolean;
  chats: VaultChat[];
  source: VaultSourceInfo | null;
  warnings: string[];
}

function expandHome(value: string, homeDir: string): string {
  if (value === '~') return homeDir;
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(homeDir, value.slice(2));
  return value;
}

function uniqueTags(platform: string, explicit: string[]): string[] {
  const tags: string[] = [BASE_TAG, platformSlug(platform)];
  for (const raw of explicit) {
    const tag = String(raw).trim().replace(/^#/, '').toLowerCase();
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

function normalizeMessages(raw: unknown): VaultMessage[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RECORD_MESSAGES) return null;
  const messages: VaultMessage[] = [];
  let total = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const m = raw[i] as Record<string, unknown> | null;
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string' || !m.content.trim()) return null;
    total += m.content.length;
    if (total > MAX_RECORD_CHARS) return null;
    const id = typeof m.id === 'string' && m.id.trim() ? m.id.trim().slice(0, 64) : `m${i}`;
    messages.push({ id, role: m.role, content: m.content });
  }
  return messages;
}

/** Normalizes one conversation record in the AI Chat Vault schema (backup JSON or single record). */
export function normalizeRecord(
  raw: unknown,
  sourceFile: string,
  sourceKind: ChatSourceKind = 'backup',
  sourceMember?: string,
): VaultChat | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.url !== 'string' || !r.url.trim()) return null;
  const url = r.url.trim();
  const messages = normalizeMessages(r.messages);
  if (!messages) return null;

  const platform =
    typeof r.platform === 'string' && r.platform.trim() ? r.platform.trim() : (platformForUrl(url) ?? 'Other');
  const title = (typeof r.title === 'string' && r.title.trim() ? r.title : 'Untitled conversation')
    .replace(/[\u0000-\u001f]/g, ' ')
    .slice(0, 240);
  const idCandidate = typeof r.id === 'string' && /^[0-9a-f]{64}$/i.test(r.id) ? r.id.toLowerCase() : null;
  const id = idCandidate ?? conversationIdForUrl(url);
  const createdAt = isoOrNull(r.createdAt);
  const savedAt = isoOrNull(r.savedAt) ?? createdAt;
  const warnings = Array.isArray(r.warnings)
    ? r.warnings
        .filter((w): w is string => typeof w === 'string')
        .slice(0, 8)
        .map((w) => w.slice(0, 500))
    : [];
  const explicitTags = Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [];

  return {
    id,
    url,
    platform,
    title,
    messages,
    warnings,
    createdAt,
    savedAt,
    tags: uniqueTags(platform, explicitTags),
    sourceKind,
    sourceFile,
    ...(sourceMember ? { sourceMember } : {}),
    schemaVersion: 1,
  };
}

function fromObsidianNote(
  parsed: NonNullable<ReturnType<typeof parseObsidianNote>>,
  sourceFile: string,
  sourceMember?: string,
): VaultChat {
  const title =
    parsed.title.replace(/[\u0000-\u001f]/g, ' ').slice(0, 240) || 'Untitled conversation';
  return {
    id: conversationIdForUrl(parsed.url),
    url: parsed.url,
    platform: parsed.platform,
    title,
    messages: parsed.messages.map((m, i) => ({ id: `m${i}`, role: m.role, content: m.content })),
    warnings: parsed.warnings,
    createdAt: parsed.savedAt,
    savedAt: parsed.savedAt,
    tags: uniqueTags(parsed.platform, parsed.tags),
    sourceKind: 'obsidian',
    sourceFile,
    ...(sourceMember ? { sourceMember } : {}),
    schemaVersion: 1,
  };
}

/** Parses the extension's backup JSON (`format: "ai-chat-vault"`, `version: 1`) or a single record JSON. */
function parseJsonText(text: string, filePath: string): { chats: VaultChat[]; kind: 'json-backup' | 'json-record' } | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  if (obj.format === 'ai-chat-vault' && obj.version === 1 && Array.isArray(obj.conversations)) {
    const chats: VaultChat[] = [];
    for (const raw of obj.conversations) {
      const chat = normalizeRecord(raw, filePath, 'backup');
      if (chat) chats.push(chat);
    }
    return { chats, kind: 'json-backup' };
  }
  if (typeof obj.url === 'string' && Array.isArray(obj.messages)) {
    const chat = normalizeRecord(obj, filePath, 'record');
    if (chat) return { chats: [chat], kind: 'json-record' };
  }
  return null;
}

function parseZipBuffer(buf: Buffer, zipPath: string): { chats: VaultChat[]; warnings: string[] } {
  const chats: VaultChat[] = [];
  const warnings: string[] = [];
  const entries = readZip(buf);
  for (const entry of entries) {
    const base = path.posix.basename(entry.name).toLowerCase();
    if (base.startsWith('readme')) continue;
    if (base === 'all-conversations.md') continue; // combined duplicate of the per-chat notes
    if (base.endsWith('.json')) {
      const parsed = parseJsonText(entry.data.toString('utf8'), zipPath);
      if (parsed) for (const chat of parsed.chats) chats.push({ ...chat, sourceMember: entry.name });
    } else if (base.endsWith('.md')) {
      const text = entry.data.toString('utf8');
      if (!mightBeVaultNote(text)) continue;
      const parsed = parseObsidianNote(text);
      if (parsed) chats.push(fromObsidianNote(parsed, zipPath, entry.name));
    }
  }
  if (!chats.length) warnings.push(`${zipPath}: no AI Chat Vault conversations found in this ZIP`);
  return { chats, warnings };
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

const WALK_EXTENSIONS = new Set(['.json', '.zip', '.md']);

function walkFiles(root: string, maxDepth: number, limit = 5000): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= limit) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) visit(full, depth + 1);
      } else if (entry.isFile() && WALK_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        out.push(full);
      }
    }
  };
  visit(root, 1);
  return out;
}

const SOURCE_PRIORITY: Record<ChatSourceKind, number> = { backup: 3, record: 2, obsidian: 1 };

function charCount(chat: VaultChat): number {
  return chat.messages.reduce((sum, m) => sum + m.content.length, 0);
}

function shouldReplace(existing: VaultChat, candidate: VaultChat): boolean {
  const pa = SOURCE_PRIORITY[existing.sourceKind];
  const pb = SOURCE_PRIORITY[candidate.sourceKind];
  if (pb !== pa) return pb > pa;
  if (candidate.messages.length !== existing.messages.length) return candidate.messages.length > existing.messages.length;
  const ca = charCount(existing);
  const cb = charCount(candidate);
  if (cb !== ca) return cb > ca;
  return (candidate.savedAt ?? '').localeCompare(existing.savedAt ?? '') > 0;
}

function indexChat(chat: VaultChat): IndexedChat {
  const normalizedTitle = normalizeText(chat.title);
  const normalizedBodies = chat.messages.map((m) => normalizeText(m.content));
  return {
    chat,
    normalizedTitle,
    normalizedBodies,
    haystack: [normalizedTitle, ...normalizedBodies].join(' '),
    dedupeKey: conversationDedupeKey(chat.url),
    characterCount: charCount(chat),
  };
}

function buildIndex(
  chats: VaultChat[],
  sources: VaultSourceInfo[],
  directories: string[],
  warnings: string[],
  builtAt: number,
): VaultIndex {
  const byKey = new Map<string, VaultChat>();
  for (const chat of chats) {
    const key = conversationDedupeKey(chat.url) || chat.id;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...chat, tags: [...chat.tags] });
      continue;
    }
    const mergedTags = [...new Set([...existing.tags, ...chat.tags])];
    if (shouldReplace(existing, chat)) byKey.set(key, { ...chat, tags: mergedTags });
    else existing.tags = mergedTags;
  }

  const merged = [...byKey.values()].sort((a, b) => {
    const sa = a.savedAt ?? '';
    const sb = b.savedAt ?? '';
    if (sa !== sb) return sb.localeCompare(sa);
    return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  });

  const indexed = merged.map(indexChat);
  const byId = new Map<string, IndexedChat>();
  for (const item of indexed) byId.set(item.chat.id, item);

  return {
    chats: merged,
    indexed,
    byId,
    sources,
    directories,
    warnings,
    builtAt,
  };
}

export interface ChatLookupSuccess {
  ok: true;
  item: IndexedChat;
}
export interface ChatLookupFailure {
  ok: false;
  error: 'not_found' | 'ambiguous';
  candidates?: { id: string; title: string; platform: string; saved_at: string | null }[];
}
export type ChatLookup = ChatLookupSuccess | ChatLookupFailure;

/** Finds a chat by full id, URL, or unique id prefix (6+ hex chars). */
export function findChat(index: VaultIndex, query: string): ChatLookup {
  const raw = String(query ?? '').trim();
  if (!raw) return { ok: false, error: 'not_found' };

  const exact = index.byId.get(raw.toLowerCase());
  if (exact) return { ok: true, item: exact };

  if (/^https?:\/\//i.test(raw)) {
    const key = conversationDedupeKey(raw);
    const byUrl = index.indexed.find((item) => item.dedupeKey === key || item.chat.url === raw);
    if (byUrl) return { ok: true, item: byUrl };
    return { ok: false, error: 'not_found' };
  }

  const prefix = raw.toLowerCase();
  if (/^[0-9a-f]{6,64}$/.test(prefix)) {
    const matches = index.indexed.filter((item) => item.chat.id.startsWith(prefix));
    if (matches.length === 1) return { ok: true, item: matches[0] };
    if (matches.length > 1) {
      return {
        ok: false,
        error: 'ambiguous',
        candidates: matches.slice(0, 10).map((m) => ({
          id: m.chat.id,
          title: m.chat.title,
          platform: m.chat.platform,
          saved_at: m.chat.savedAt,
        })),
      };
    }
  }
  return { ok: false, error: 'not_found' };
}

export class VaultStore {
  private readonly explicitPaths: string[];
  private readonly autoDiscover: boolean;
  private readonly homeDir: string;
  private readonly refreshMs: number;
  private readonly now: () => number;
  private cache = new Map<string, ParsedFile>();
  private lastFingerprint = '';
  private lastScanAt = 0;
  private index: VaultIndex | null = null;

  constructor(options: VaultStoreOptions = {}) {
    const env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? os.homedir();
    const envPaths = (env.AI_CHAT_VAULT_PATH ?? '')
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((p) => expandHome(p, this.homeDir));
    this.explicitPaths = [...(options.paths ?? []).map((p) => expandHome(p, this.homeDir)), ...envPaths];
    this.autoDiscover = options.autoDiscover ?? env.AI_CHAT_VAULT_MCP_NO_AUTODISCOVER !== '1';
    this.refreshMs = options.refreshMs ?? 1500;
    this.now = options.now ?? Date.now;
  }

  /** Directories that were inspected during the last scan (for "no vault found" messages). */
  private collectCandidates(): { files: CandidateFile[]; directories: string[]; warnings: string[] } {
    const map = new Map<string, CandidateFile>();
    const directories: string[] = [];
    const warnings: string[] = [];
    const add = (file: string, explicit: boolean): void => {
      if (!map.has(file) || explicit) map.set(file, { path: file, explicit });
    };

    for (const target of this.explicitPaths) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(target);
      } catch {
        warnings.push(`Vault path not found: ${target}`);
        continue;
      }
      if (stat.isFile()) {
        add(path.resolve(target), true);
      } else if (stat.isDirectory()) {
        directories.push(path.resolve(target));
        for (const file of walkFiles(target, 8)) add(path.resolve(file), false);
      }
    }

    if (this.autoDiscover) {
      const dropDir = path.join(this.homeDir, '.ai-chat-vault');
      if (isDirectory(dropDir)) {
        directories.push(dropDir);
        for (const file of walkFiles(dropDir, 4)) add(path.resolve(file), false);
      }
      for (const base of ['Downloads', 'Documents', 'Desktop']) {
        const dir = path.join(this.homeDir, base);
        if (!isDirectory(dir)) continue;
        directories.push(dir);
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          const lower = entry.name.toLowerCase();
          const full = path.join(dir, entry.name);
          if (entry.isFile() && /^ai-chat-vault-backup.*\.json$/.test(lower)) {
            add(path.resolve(full), false);
          } else if (entry.isFile() && /^ai-chat-vault.*\.zip$/.test(lower)) {
            add(path.resolve(full), false);
          } else if (entry.isDirectory() && /^ai-chat-vault/.test(lower)) {
            for (const file of walkFiles(full, 4)) add(path.resolve(file), false);
          }
        }
      }
    }

    return { files: [...map.values()].sort((a, b) => a.path.localeCompare(b.path)), directories, warnings };
  }

  private parseFile(file: string, stat: fs.Stats): ParsedFile {
    const base: ParsedFile = { mtimeMs: stat.mtimeMs, size: stat.size, recognized: false, chats: [], source: null, warnings: [] };
    const modifiedAt = new Date(stat.mtimeMs).toISOString();
    const ext = path.extname(file).toLowerCase();
    try {
      if (ext === '.json') {
        const text = fs.readFileSync(file, 'utf8');
        const parsed = parseJsonText(text, file);
        if (!parsed) return base;
        return {
          ...base,
          recognized: true,
          chats: parsed.chats,
          source: { path: file, kind: parsed.kind, chats: parsed.chats.length, bytes: stat.size, modifiedAt },
        };
      }
      if (ext === '.zip') {
        const buf = fs.readFileSync(file);
        const parsed = parseZipBuffer(buf, file);
        if (!parsed.chats.length) return { ...base, warnings: parsed.warnings };
        return {
          ...base,
          recognized: true,
          chats: parsed.chats,
          source: { path: file, kind: 'zip', chats: parsed.chats.length, bytes: stat.size, modifiedAt },
          warnings: parsed.warnings,
        };
      }
      if (ext === '.md') {
        const text = fs.readFileSync(file, 'utf8');
        if (!mightBeVaultNote(text)) return base;
        const parsed = parseObsidianNote(text);
        if (!parsed) return base;
        const chat = fromObsidianNote(parsed, file);
        return {
          ...base,
          recognized: true,
          chats: [chat],
          source: { path: file, kind: 'obsidian', chats: 1, bytes: stat.size, modifiedAt },
        };
      }
    } catch (error) {
      return { ...base, warnings: [`${file}: ${(error as Error).message}`] };
    }
    return base;
  }

  getIndex(force = false): VaultIndex {
    const now = this.now();
    if (!force && this.index && now - this.lastScanAt < this.refreshMs) return this.index;

    const { files, directories, warnings: listWarnings } = this.collectCandidates();
    const fingerprint = files
      .map((candidate) => {
        try {
          const st = fs.statSync(candidate.path);
          return `${candidate.path}|${st.mtimeMs}|${st.size}`;
        } catch {
          return `${candidate.path}|missing`;
        }
      })
      .join('\n');
    const dirFingerprint = directories.join('\n');
    const fullPrint = `${dirFingerprint}\n#\n${fingerprint}`;

    this.lastScanAt = now;
    if (!force && this.index && fullPrint === this.lastFingerprint) return this.index;
    this.lastFingerprint = fullPrint;

    const nextCache = new Map<string, ParsedFile>();
    const chats: VaultChat[] = [];
    const sources: VaultSourceInfo[] = [];
    const warnings: string[] = [...listWarnings];

    for (const candidate of files) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(candidate.path);
      } catch {
        continue;
      }
      const cached = this.cache.get(candidate.path);
      const parsed =
        cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size
          ? cached
          : this.parseFile(candidate.path, stat);
      nextCache.set(candidate.path, parsed);
      if (parsed.recognized) {
        chats.push(...parsed.chats);
        if (parsed.source) sources.push(parsed.source);
        warnings.push(...parsed.warnings);
      } else if (candidate.explicit) {
        warnings.push(`${candidate.path}: not an AI Chat Vault export (expected backup JSON, Obsidian note, or export ZIP)`);
        warnings.push(...parsed.warnings);
      }
    }

    this.cache = nextCache;
    this.index = buildIndex(chats, sources, directories, warnings, now);
    return this.index;
  }
}
