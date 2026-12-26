import { isoOrNull } from './text.js';
import type { MessageRole } from './types.js';

export interface ParsedObsidianNote {
  title: string;
  url: string;
  platform: string;
  sourceSlug: string | null;
  savedAt: string | null;
  tags: string[];
  warnings: string[];
  messages: { role: MessageRole; content: string }[];
}

type FrontmatterValue = string | string[];
interface Frontmatter {
  data: Record<string, FrontmatterValue>;
  body: string;
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/**
 * Parses the small YAML subset the AI Chat Vault Obsidian export writes:
 * `key: "quoted value"`, plain scalars, block lists (`  - item`) and inline lists (`[a, b]`).
 */
function parseFrontmatter(text: string): Frontmatter | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  const data: Record<string, FrontmatterValue> = {};
  let currentKey: string | null = null;
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) continue;
    const listItem = /^\s+-\s*(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line);
    if (listItem && currentKey) {
      const list = Array.isArray(data[currentKey]) ? (data[currentKey] as string[]) : [];
      list.push(unquote(listItem[1]));
      data[currentKey] = list;
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!pair) {
      currentKey = null;
      continue;
    }
    currentKey = pair[1];
    const rest = pair[2].trim();
    if (rest === '') {
      data[currentKey] = [];
    } else if (rest.startsWith('[') && rest.endsWith(']')) {
      data[currentKey] = rest
        .slice(1, -1)
        .split(',')
        .map((item) => unquote(item))
        .filter(Boolean);
    } else {
      data[currentKey] = unquote(rest);
    }
  }
  return { data, body: text.slice(match[0].length) };
}

const QUESTION_RE = /^>\s*\[!question\]/i;
const NOTE_RE = /^>\s*\[!note\]/i;
const ASSISTANT_RE = /^###\s+(?:Assistant|어시스턴트)\s*$/i;

function stripCalloutPrefix(line: string): string {
  let rest = line.slice(1); // drop '>'
  if (rest.startsWith(' ')) rest = rest.slice(1);
  return rest;
}

function slugToPlatform(slug: string): string {
  const map: Record<string, string> = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini' };
  const key = slug.toLowerCase();
  if (map[key]) return map[key];
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Other';
}

/**
 * Parses one note produced by AI Chat Vault's Obsidian export (v2.1.0, English or Korean UI).
 * Returns null when the text does not look like an AI Chat Vault note.
 */
export function parseObsidianNote(text: string): ParsedObsidianNote | null {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---')) return null;
  const front = parseFrontmatter(normalized);
  if (!front) return null;

  const lines = front.body.split('\n');
  const messages: { role: MessageRole; content: string }[] = [];
  const meta: Record<string, string> = {};
  let headingTitle: string | null = null;
  let sawVaultNoteCallout = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (!headingTitle) {
      const heading = /^#\s+(.+?)\s*$/.exec(line);
      if (heading) headingTitle = heading[1].trim();
    }

    if (NOTE_RE.test(line)) {
      if (/AI Chat Vault/i.test(line)) sawVaultNoteCallout = true;
      const inner: string[] = [];
      let j = i + 1;
      while (j < lines.length && lines[j].startsWith('>')) {
        inner.push(stripCalloutPrefix(lines[j]));
        j += 1;
      }
      for (const entry of inner) {
        const pair = /^([^:]+):\s*(.*)$/.exec(entry.trim());
        if (!pair) continue;
        const key = pair[1].trim().toLowerCase();
        const value = pair[2].trim();
        if (key === 'platform' || key === '플랫폼') meta.platform = value;
        else if (key === 'saved' || key === '저장 시각') meta.saved = value;
        else if (key === 'source' || key === '원본') meta.source = value;
        else if (key === 'capture notes' || key === '수집 안내') meta.captureNotes = value;
      }
      i = j - 1;
      continue;
    }

    if (QUESTION_RE.test(line)) {
      const inner: string[] = [];
      let j = i + 1;
      while (j < lines.length && lines[j].startsWith('>')) {
        inner.push(stripCalloutPrefix(lines[j]));
        j += 1;
      }
      const content = inner.join('\n').replace(/\s+$/, '');
      if (content.trim()) messages.push({ role: 'user', content });
      i = j - 1;
      continue;
    }

    if (ASSISTANT_RE.test(line)) {
      const inner: string[] = [];
      let j = i + 1;
      while (j < lines.length && !QUESTION_RE.test(lines[j]) && !ASSISTANT_RE.test(lines[j]) && !NOTE_RE.test(lines[j])) {
        inner.push(lines[j]);
        j += 1;
      }
      while (inner.length && !inner[0].trim()) inner.shift();
      while (inner.length && !inner[inner.length - 1].trim()) inner.pop();
      const content = inner.join('\n');
      if (content.trim()) messages.push({ role: 'assistant', content });
      i = j - 1;
      continue;
    }
  }

  const fmTitle = typeof front.data.title === 'string' ? front.data.title : null;
  const fmUrl = typeof front.data.url === 'string' ? front.data.url : null;
  const fmDate = typeof front.data.date === 'string' ? front.data.date : null;
  const fmSource = typeof front.data.source === 'string' ? front.data.source : null;
  const fmTagsRaw = front.data.tags;
  const fmTags = Array.isArray(fmTagsRaw)
    ? fmTagsRaw
    : typeof fmTagsRaw === 'string'
      ? fmTagsRaw.split(/[,\s]+/)
      : [];
  const tags = fmTags.map((t) => t.trim().replace(/^#/, '').toLowerCase()).filter(Boolean);

  const url = (fmUrl || meta.source || '').trim();
  const title = (fmTitle || headingTitle || '').trim();
  if (!url || !messages.length) return null;

  // Only treat the file as an AI Chat Vault note when it carries a vault marker.
  const looksLikeVault =
    sawVaultNoteCallout ||
    tags.includes('ai-chat-vault') ||
    (fmSource !== null && front.data.url !== undefined && front.data.date !== undefined);
  if (!looksLikeVault) return null;

  const platform = meta.platform || (fmSource ? slugToPlatform(fmSource) : 'Other');

  return {
    title: title || 'Untitled conversation',
    url,
    platform,
    sourceSlug: fmSource,
    savedAt: isoOrNull(fmDate) ?? isoOrNull(meta.saved),
    tags,
    warnings: meta.captureNotes
      ? meta.captureNotes
          .split(' / ')
          .map((w) => w.trim())
          .filter(Boolean)
      : [],
    messages,
  };
}

/** Fast pre-check so unrelated Markdown files are skipped without a full parse. */
export function mightBeVaultNote(text: string): boolean {
  if (!text.startsWith('---')) return false;
  return text.includes('[!question]') && (text.includes('ai-chat-vault') || /AI Chat Vault/i.test(text) || text.includes('[!note]'));
}
