import { countOccurrences, oneLine, tokenizeQuery } from './text.js';
import type { IndexedChat, MessageRole, VaultChat } from './types.js';

export interface SearchFilters {
  platform?: string;
  /** Inclusive lower bound in ms since epoch (parsed from `from`). */
  fromMs?: number | null;
  /** Inclusive upper bound in ms since epoch (parsed from `to`). */
  toMs?: number | null;
  tag?: string;
}

export interface SearchOptions extends SearchFilters {
  query: string;
  limit: number;
  offset: number;
}

export interface SearchHit {
  chat: VaultChat;
  score: number;
  messageIndex: number | null;
  messageId: string | null;
  role: MessageRole | null;
  snippet: string;
  matchedInTitle: boolean;
}

export interface SearchOutcome {
  terms: string[];
  totalMatches: number;
  hits: SearchHit[];
}

/** Parses a `from` / `to` bound. Date-only values cover the whole UTC calendar day. */
export function parseDateBoundary(value: string, edge: 'from' | 'to'): number | null {
  const v = String(value ?? '').trim();
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const start = Date.parse(`${v}T00:00:00.000Z`);
    if (!Number.isFinite(start)) return null;
    return edge === 'from' ? start : start + 86_400_000 - 1;
  }
  const parsed = Date.parse(v);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizePlatform(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeTag(value: string): string {
  return value.trim().replace(/^#/, '').toLowerCase();
}

export function matchesFilters(ic: IndexedChat, filters: SearchFilters): boolean {
  if (filters.platform && normalizePlatform(ic.chat.platform) !== normalizePlatform(filters.platform)) return false;
  if (filters.tag && !ic.chat.tags.includes(normalizeTag(filters.tag))) return false;
  if (filters.fromMs != null || filters.toMs != null) {
    const saved = ic.chat.savedAt ? Date.parse(ic.chat.savedAt) : NaN;
    if (!Number.isFinite(saved)) return false;
    if (filters.fromMs != null && saved < filters.fromMs) return false;
    if (filters.toMs != null && saved > filters.toMs) return false;
  }
  return true;
}

function scoreChat(ic: IndexedChat, terms: string[]): { score: number; matchedInTitle: boolean } {
  let score = 0;
  let titleTerms = 0;
  for (const term of terms) {
    if (ic.normalizedTitle.includes(term)) {
      score += 12;
      titleTerms += 1;
    }
    score += Math.min(countOccurrences(ic.haystack, term), 10);
  }
  if (terms.length > 1 && ic.haystack.includes(terms.join(' '))) score += 8;
  if (titleTerms === terms.length) score += 10;
  return { score, matchedInTitle: titleTerms > 0 };
}

function buildSnippet(
  ic: IndexedChat,
  terms: string[],
): { messageIndex: number | null; messageId: string | null; role: MessageRole | null; snippet: string } {
  let best = -1;
  let bestHits = 0;
  ic.normalizedBodies.forEach((body, i) => {
    let hits = 0;
    for (const term of terms) hits += countOccurrences(body, term);
    if (hits > bestHits) {
      bestHits = hits;
      best = i;
    }
  });
  if (best < 0) {
    return { messageIndex: null, messageId: null, role: null, snippet: oneLine(ic.chat.title) };
  }
  const message = ic.chat.messages[best];
  const content = message.content;
  const lower = content.toLowerCase();
  let pos = -1;
  for (const term of terms) {
    const p = lower.indexOf(term);
    if (p >= 0) {
      pos = p;
      break;
    }
  }
  if (pos < 0) {
    const normalized = ic.normalizedBodies[best];
    let npos = -1;
    for (const term of terms) {
      const p = normalized.indexOf(term);
      if (p >= 0) {
        npos = p;
        break;
      }
    }
    pos =
      npos >= 0
        ? Math.min(Math.max(0, content.length - 1), Math.floor(npos * (content.length / Math.max(1, normalized.length))))
        : 0;
  }
  const start = Math.max(0, pos - 60);
  const end = Math.min(content.length, pos + 180);
  let snippet = oneLine(content.slice(start, end));
  if (start > 0) snippet = `…${snippet}`;
  if (end < content.length) snippet = `${snippet}…`;
  return { messageIndex: best, messageId: message.id, role: message.role, snippet };
}

/**
 * Full-text search over indexed conversations. Same matching rule as the AI Chat Vault
 * extension: every term must appear in the title or a message body (AND).
 */
export function searchChats(indexed: IndexedChat[], options: SearchOptions): SearchOutcome {
  const terms = tokenizeQuery(options.query);
  if (!terms.length) return { terms, totalMatches: 0, hits: [] };

  const matched: SearchHit[] = [];
  for (const ic of indexed) {
    if (!matchesFilters(ic, options)) continue;
    if (!terms.every((term) => ic.haystack.includes(term))) continue;
    const { score, matchedInTitle } = scoreChat(ic, terms);
    const snippet = buildSnippet(ic, terms);
    matched.push({ chat: ic.chat, score, ...snippet, matchedInTitle });
  }

  matched.sort(
    (a, b) =>
      b.score - a.score ||
      (b.chat.savedAt ?? '').localeCompare(a.chat.savedAt ?? '') ||
      a.chat.title.localeCompare(b.chat.title),
  );

  return {
    terms,
    totalMatches: matched.length,
    hits: matched.slice(options.offset, options.offset + options.limit),
  };
}
