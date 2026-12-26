import { countOccurrences, normalizeText, oneLine, tokenizeQuery, truncateText } from './text.js';
import type { IndexedChat } from './types.js';

export interface ContextPackItem {
  item: IndexedChat;
  score: number | null;
}

export interface ContextPackOptions {
  query?: string;
  maxChars: number;
  includeAssistant: boolean;
}

export interface ContextPackChatInfo {
  id: string;
  title: string;
  platform: string;
  saved_at: string | null;
  url: string;
  score: number | null;
  included: string[];
  characters: number;
}

export interface ContextPack {
  markdown: string;
  chats: ContextPackChatInfo[];
  candidates: number;
  includedConversations: number;
  omittedConversations: number;
  truncated: boolean;
  characters: number;
  maxChars: number;
}

const QUESTION_HEADER = '### Question\n';
const ANSWER_HEADER = '### Answer excerpt\n';
const SEPARATOR = '---\n\n';
const MIN_TEXT_PER_CHAT = 60;
/** Worst-case room reserved for the "... more conversations" note. */
const OMITTED_NOTE_RESERVE = 110;

function paragraphHits(paragraph: string, terms: string[]): number {
  const norm = normalizeText(paragraph);
  let hits = 0;
  for (const term of terms) hits += countOccurrences(norm, term);
  return hits;
}

function pickExcerpt(text: string, terms: string[], budget: number): { text: string; truncated: boolean } {
  if (budget <= 0 || !text.trim()) return { text: '', truncated: false };
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!paras.length) return { text: '', truncated: false };

  let chosen: string[];
  if (terms.length) {
    const withHits = paras
      .map((p, index) => ({ p, index, hits: paragraphHits(p, terms) }))
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits || a.index - b.index)
      .slice(0, 2)
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.p);
    chosen = withHits.length ? withHits : [paras[0]];
  } else {
    chosen = paras.slice(0, 2);
  }
  return truncateText(chosen.join('\n\n'), budget);
}

/** The assistant message with the most query-term hits, or the first assistant message. */
function answerSource(ic: IndexedChat, terms: string[]): string | null {
  const assistants = ic.chat.messages
    .map((m, index) => ({ m, index }))
    .filter((entry) => entry.m.role === 'assistant');
  if (!assistants.length) return null;
  if (!terms.length) return assistants[0].m.content;
  let best = -1;
  let bestHits = 0;
  for (const entry of assistants) {
    const norm = ic.normalizedBodies[entry.index];
    let hits = 0;
    for (const term of terms) hits += countOccurrences(norm, term);
    if (hits > bestHits) {
      bestHits = hits;
      best = entry.index;
    }
  }
  return best >= 0 ? ic.chat.messages[best].content : assistants[0].m.content;
}

/**
 * Builds a compact, paste-ready Markdown context pack from the given conversations.
 * Deterministic (same inputs -> same pack) and hard-limited to `maxChars`.
 */
export function buildContextPack(items: ContextPackItem[], options: ContextPackOptions): ContextPack {
  const maxChars = Math.max(400, Math.floor(options.maxChars));
  const terms = options.query ? tokenizeQuery(options.query) : [];
  const heading = options.query
    ? `# Context Pack — "${oneLine(options.query)}"`
    : '# Context Pack — selected conversations';
  const intro =
    '_Excerpts from AI Chat Vault conversations · built locally · first question and the most relevant answer passages_';
  const footer = '---\n_Built by AI Chat Vault MCP — source conversations stay on your machine._';

  const parents = items.map(({ item, score }, index) => ({
    item,
    score,
    meta: [
      `## ${index + 1}. ${oneLine(item.chat.title)}`,
      `- Platform: ${item.chat.platform} · Saved: ${item.chat.savedAt ?? 'unknown'}${score != null ? ` · Score: ${score}` : ''}`,
      `- Source: ${item.chat.url}`,
    ].join('\n'),
  }));

  // Parts joined with '\n\n': heading, intro, blocks, [omitted note], footer.
  const fixedCost = heading.length + intro.length + footer.length + OMITTED_NOTE_RESERVE + 10;

  // Include as many conversations as fit with metadata, section headers and a small excerpt each.
  let includedCount = 0;
  let includedMeta = 0;
  let includedOverhead = 0;
  for (let n = 1; n <= parents.length; n += 1) {
    const meta = includedMeta + parents[n - 1].meta.length;
    const overhead = n * (QUESTION_HEADER.length + ANSWER_HEADER.length + 4) + (n - 1) * SEPARATOR.length + 2 * (n + 3);
    if (fixedCost + meta + overhead + n * MIN_TEXT_PER_CHAT > maxChars) break;
    includedMeta = meta;
    includedOverhead = overhead;
    includedCount = n;
  }
  if (includedCount === 0 && parents.length > 0) {
    includedCount = 1;
    includedMeta = parents[0].meta.length;
    includedOverhead = QUESTION_HEADER.length + ANSWER_HEADER.length + 4 + 2 * 4;
  }

  const includedParents = parents.slice(0, includedCount);
  const textBudget = Math.max(0, maxChars - fixedCost - includedMeta - includedOverhead);
  const perChatBudget = includedCount > 0 ? Math.floor(textBudget / includedCount) : 0;

  const blocks: string[] = [];
  const chatInfos: ContextPackChatInfo[] = [];
  let anyTruncated = false;

  for (const parent of includedParents) {
    const ic = parent.item;
    const questionBudget = options.includeAssistant ? Math.floor(perChatBudget * 0.45) : perChatBudget;
    const answerBudget = options.includeAssistant ? perChatBudget - questionBudget : 0;
    const sections: string[] = [parent.meta];
    const included: string[] = [];

    const firstUser = ic.chat.messages.find((m) => m.role === 'user');
    if (firstUser && questionBudget > 0) {
      const q = truncateText(firstUser.content, questionBudget);
      if (q.text) {
        sections.push(`${QUESTION_HEADER}${q.text}`);
        included.push('question');
        if (q.truncated) anyTruncated = true;
      }
    }

    if (options.includeAssistant && answerBudget > 0) {
      const source = answerSource(ic, terms);
      if (source) {
        const a = pickExcerpt(source, terms, answerBudget);
        if (a.text) {
          sections.push(`${ANSWER_HEADER}${a.text}`);
          included.push('answer');
          if (a.truncated) anyTruncated = true;
        }
      }
    }

    const block = sections.join('\n\n');
    blocks.push(block);
    chatInfos.push({
      id: ic.chat.id,
      title: ic.chat.title,
      platform: ic.chat.platform,
      saved_at: ic.chat.savedAt,
      url: ic.chat.url,
      score: parent.score,
      included,
      characters: block.length,
    });
  }

  const omitted = items.length - includedParents.length;
  const parts = [heading, intro, ...blocks.map((b, i) => (i === 0 ? b : `${SEPARATOR}${b}`))];
  if (omitted > 0) {
    parts.push(
      `_${omitted} more conversation${omitted === 1 ? '' : 's'} matched but ${
        omitted === 1 ? 'was' : 'were'
      } left out to fit max_chars (${maxChars})._`,
    );
  }
  parts.push(footer);
  let markdown = `${parts.join('\n\n')}\n`;

  let hardTruncated = false;
  if (markdown.length > maxChars) {
    const suffix = '\n… [context pack truncated to max_chars]\n';
    markdown = markdown.slice(0, Math.max(0, maxChars - suffix.length)) + suffix;
    hardTruncated = true;
  }

  const truncated = anyTruncated || omitted > 0 || hardTruncated;
  const characters = markdown.length;

  return {
    markdown,
    chats: chatInfos,
    candidates: items.length,
    includedConversations: includedParents.length,
    omittedConversations: omitted,
    truncated,
    characters,
    maxChars,
  };
}
