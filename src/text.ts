/** Same normalization the extension uses for search (model.js: normalize). */
export function normalizeText(value: string): string {
  return String(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Splits a query into normalized terms. Words are AND-ed; "quoted phrases" stay together.
 * Returns unique terms in input order.
 */
export function tokenizeQuery(raw: string): string[] {
  const terms: string[] = [];
  const re = /"([^"]+)"|'([^']+)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw))) {
    const term = normalizeText(match[1] ?? match[2] ?? match[3] ?? '');
    if (term && !terms.includes(term)) terms.push(term);
  }
  return terms;
}

/** Counts non-overlapping occurrences of needle in haystack (both lower-case). */
export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) break;
    count += 1;
    from = index + needle.length;
  }
  return count;
}

/** Truncates text to max characters, appending an ellipsis marker when cut. */
export function truncateText(text: string, max: number, marker = '…'): { text: string; truncated: boolean } {
  if (max <= 0) return { text: '', truncated: text.length > 0 };
  if (text.length <= max) return { text, truncated: false };
  const cut = text.slice(0, Math.max(0, max - marker.length));
  return { text: cut + marker, truncated: true };
}

export function oneLine(text: string): string {
  return String(text).replace(/\s+/g, ' ').trim();
}

export function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString();
}
