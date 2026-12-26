import { platformSlug } from './url.js';
import type { VaultChat } from './types.js';

/**
 * Markdown / Obsidian output that matches the AI Chat Vault extension (v2.1.0 export.js,
 * English UI strings) so notes produced here look identical to the extension's own export.
 */

const LABELS = {
  you: 'You',
  assistant: 'Assistant',
  platformLabel: 'Platform',
  sourceLabel: 'Source',
  savedLabel: 'Saved',
  captureNotes: 'Capture notes',
  conversationFilename: 'conversation',
  obsidianNoteTitle: 'AI Chat Vault · saved conversation',
} as const;

/** Extension notices are stored in Korean; the English export localizes these two known strings. */
const NOTICE_EN: Record<string, string> = {
  '현재 DOM에 로드된 대화만 저장됩니다. 접힌 답변·다른 분기·캔버스·첨부파일 본문은 포함되지 않을 수 있습니다.':
    'Only conversations loaded in the current page are saved. Collapsed answers, other branches, canvases and attachment contents may be omitted.',
  '긴 대화를 처음부터 끝까지 스크롤하며 수집했습니다.': 'Collected the long conversation by scrolling from beginning to end.',
};

export function localizeNotice(notice: string): string {
  return NOTICE_EN[notice] ?? notice;
}

function cleanTitle(title: string): string {
  return String(title || 'Untitled conversation').replace(/\n/g, ' ');
}

/** export.js: toMarkdown — plain Markdown with a metadata list and `---` between messages. */
export function toMarkdown(chat: VaultChat): string {
  const title = cleanTitle(chat.title);
  const warnings = chat.warnings?.length
    ? `\n> ${LABELS.captureNotes}: ${chat.warnings.map(localizeNotice).join(' / ')}\n`
    : '';
  const head =
    `# ${title}\n\n` +
    `- ${LABELS.platformLabel}: ${chat.platform}\n` +
    `- ${LABELS.sourceLabel}: ${chat.url}\n` +
    `- ${LABELS.savedLabel}: ${chat.savedAt ?? ''}\n` +
    warnings +
    `\n`;
  const body = chat.messages
    .map((m) => `## ${m.role === 'user' ? LABELS.you : LABELS.assistant}\n\n${m.content}`)
    .join('\n\n---\n\n');
  return `${head}${body}\n`;
}

export function isoDay(value: string | null): string {
  const d = new Date(value ?? '');
  const pad = (n: number) => String(n).padStart(2, '0');
  if (!Number.isFinite(d.getTime())) return '1970-01-01';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** export.js: obsidianTitle — strips characters that break Obsidian links or filenames. */
export function obsidianTitle(title: string): string {
  return (
    String(title || '')
      .normalize('NFKC')
      .replace(/[<>:"/\\|?*#^\[\]\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[. ]+|[. ]+$/g, '')
      .slice(0, 80)
      .trim() || LABELS.conversationFilename
  );
}

export function obsidianFilename(chat: VaultChat): string {
  return `${isoDay(chat.savedAt)} - ${obsidianTitle(chat.title)}.md`;
}

/** export.js: filename for single-chat Markdown downloads. */
export function markdownFilename(chat: VaultChat): string {
  const base =
    String(chat.title || '')
      .normalize('NFKC')
      .replace(/[<>:"/\\|?*]/g, '_')
      .replace(/[. ]+$/g, '')
      .slice(0, 90) || LABELS.conversationFilename;
  return `${base}.md`;
}

const callout = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');

/** export.js: toObsidian — YAML frontmatter, a `[!note]` callout and `[!question]` callouts. */
export function toObsidian(chat: VaultChat): string {
  const source = platformSlug(chat.platform);
  const baseTags = ['ai-chat-vault', source];
  const tags = [...new Set([...baseTags, ...chat.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)])];
  const lines = [
    '---',
    `title: ${JSON.stringify(cleanTitle(chat.title))}`,
    `source: ${source}`,
    `date: ${JSON.stringify(chat.savedAt ?? '')}`,
    'tags:',
    ...tags.map((t) => `  - ${t}`),
    `url: ${JSON.stringify(chat.url)}`,
    '---',
    '',
    `# ${cleanTitle(chat.title)}`,
    '',
  ];
  const note = [
    `[!note] ${LABELS.obsidianNoteTitle}`,
    `${LABELS.platformLabel}: ${chat.platform}`,
    `${LABELS.savedLabel}: ${chat.savedAt ?? ''}`,
    `${LABELS.sourceLabel}: ${chat.url}`,
  ];
  if (chat.warnings?.length) note.push(`${LABELS.captureNotes}: ${chat.warnings.map(localizeNotice).join(' / ')}`);
  lines.push(callout(note.join('\n')), '');
  for (const message of chat.messages) {
    if (message.role === 'user') {
      lines.push(callout(`[!question] ${LABELS.you}\n${message.content}`), '');
    } else {
      lines.push(`### ${LABELS.assistant}`, '', message.content, '');
    }
  }
  return lines.join('\n').replace(/\n+$/, '') + '\n';
}
