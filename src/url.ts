import { createHash } from 'node:crypto';

/** Same host mapping the AI Chat Vault extension uses (model.js: platformFor). */
const HOST_PLATFORMS: Record<string, string> = {
  'chatgpt.com': 'ChatGPT',
  'claude.ai': 'Claude',
  'gemini.google.com': 'Gemini',
};

/**
 * Returns the platform name for a supported conversation URL, or null.
 * Mirrors the extension rule: https only, no username/password/port.
 */
export function platformForUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return HOST_PLATFORMS[u.hostname] ?? null;
  } catch {
    return null;
  }
}

const PATH_PATTERNS: Record<string, RegExp> = {
  ChatGPT: /^\/(?:g\/[\w-]+\/)?(?:c|uc)\/([\w-]+)\/?$/,
  Claude: /^\/chat\/([\w-]+)\/?$/,
  Gemini: /^\/(?:u\/\d+\/)?app\/([\w-]+)\/?$/,
};

/**
 * Canonical conversation URL exactly as stored by the extension (model.js: canonicalURL):
 * supported host + conversation path, no query, no hash, no trailing slash.
 */
export function canonicalUrl(raw: string): string | null {
  const platform = platformForUrl(raw);
  if (!platform) return null;
  try {
    const u = new URL(raw);
    if (!PATH_PATTERNS[platform].test(u.pathname)) return null;
    u.search = '';
    u.hash = '';
    u.pathname = u.pathname.replace(/\/$/, '');
    return u.href;
  } catch {
    return null;
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Conversation id the extension would assign: sha256 hex of the canonical URL.
 * Falls back to the URL without query/hash for other https URLs, and to sha256(raw) otherwise.
 */
export function conversationIdForUrl(raw: string): string {
  const canonical = canonicalUrl(raw);
  if (canonical) return sha256Hex(canonical);
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') {
      u.hash = '';
      u.search = '';
      return sha256Hex(u.href);
    }
  } catch {
    /* not a URL */
  }
  return sha256Hex(raw);
}

/** Stable de-duplication key: the canonical URL when supported, otherwise the URL without hash. */
export function conversationDedupeKey(raw: string): string {
  const canonical = canonicalUrl(raw);
  if (canonical) return canonical;
  try {
    const u = new URL(raw);
    u.hash = '';
    return u.href;
  } catch {
    return raw.trim();
  }
}

/** Same slug rule as the extension's Obsidian export (export.js: obsidianSource). */
export function platformSlug(platform: string): string {
  const slug = String(platform || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return slug || 'other';
}
