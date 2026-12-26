import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { mightBeVaultNote, parseObsidianNote } from '../src/obsidian.js';
import { toObsidian } from '../src/export.js';
import type { VaultChat } from '../src/types.js';
import { SAMPLE_OBSIDIAN_DIR } from './helpers.js';

const SAMPLE_NOTE = fs.readFileSync(path.join(SAMPLE_OBSIDIAN_DIR, '2026-12-21 - Python 반복문 정리.md'), 'utf8');

test('parses a real AI Chat Vault English Obsidian export', () => {
  const note = parseObsidianNote(SAMPLE_NOTE);
  assert.ok(note);
  assert.equal(note.title, 'Python 반복문 정리');
  assert.equal(note.platform, 'ChatGPT');
  assert.equal(note.url, 'https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f');
  assert.equal(note.savedAt, '2026-12-21T00:43:56.559Z');
  assert.equal(note.sourceSlug, 'chatgpt');
  assert.deepEqual(note.tags, ['ai-chat-vault', 'chatgpt']);
  assert.equal(note.messages.length, 2);
  assert.equal(note.messages[0].role, 'user');
  assert.equal(note.messages[0].content, 'Python for 반복문을 예제로 설명해 줘.');
  assert.equal(note.messages[1].role, 'assistant');
  assert.match(note.messages[1].content, /```python\nfor i in range\(3\):\n {4}print\(i\)\n```/);
  assert.equal(note.warnings.length, 1);
  assert.match(note.warnings[0], /^Only conversations loaded in the current page are saved/);
});

test('parses Korean-labelled notes written by the Korean UI of the extension', () => {
  const korean = `---
title: "반복문 질문"
source: claude
date: "2026-12-20T09:30:00.000Z"
tags:
  - ai-chat-vault
  - claude
url: "https://claude.ai/chat/korean-1"
---

# 반복문 질문

> [!note] AI Chat Vault · 저장된 대화
> 플랫폼: Claude
> 저장 시각: 2026-12-20T09:30:00.000Z
> 원본: https://claude.ai/chat/korean-1
> 수집 안내: 현재 DOM에 로드된 대화만 저장됩니다. 접힌 답변·다른 분기·캔버스·첨부파일 본문은 포함되지 않을 수 있습니다.

> [!question] 나
> 첫 질문
>
> 두 번째 문단이에요.

### 어시스턴트

첫 답변입니다.

> 인용문은 그대로 남아야 합니다.

### 어시스턴트

두 번째 답변입니다.
`;
  const note = parseObsidianNote(korean);
  assert.ok(note);
  assert.equal(note.title, '반복문 질문');
  assert.equal(note.platform, 'Claude');
  assert.equal(note.savedAt, '2026-12-20T09:30:00.000Z');
  assert.equal(note.messages.length, 3);
  assert.equal(note.messages[0].content, '첫 질문\n\n두 번째 문단이에요.');
  assert.equal(note.messages[1].content, '첫 답변입니다.\n\n> 인용문은 그대로 남아야 합니다.');
  assert.equal(note.messages[2].content, '두 번째 답변입니다.');
});

test('round-trips toObsidian → parseObsidianNote without losing content', () => {
  const chat: VaultChat = {
    id: 'a'.repeat(64),
    url: 'https://gemini.google.com/app/roundtrip-1',
    platform: 'Gemini',
    title: 'Round trip: "quotes" & #hash [brackets]',
    messages: [
      { id: 'm0', role: 'user', content: 'first line\n\nsecond paragraph\n> quoted line' },
      { id: 'm1', role: 'assistant', content: '## Heading inside answer\n\n- item 1\n- item 2\n\n```js\nconsole.log("hi");\n```' },
      { id: 'm2', role: 'user', content: 'follow-up question' },
      { id: 'm3', role: 'assistant', content: 'final answer' },
    ],
    warnings: ['긴 대화를 처음부터 끝까지 스크롤하며 수집했습니다.'],
    createdAt: '2026-12-21T00:43:57.562Z',
    savedAt: '2026-12-21T00:43:57.562Z',
    tags: ['ai-chat-vault', 'gemini', 'research'],
    sourceKind: 'backup',
    sourceFile: '/tmp/none.json',
    schemaVersion: 1,
  };
  const note = parseObsidianNote(toObsidian(chat));
  assert.ok(note);
  assert.equal(note.title, chat.title);
  assert.equal(note.url, chat.url);
  assert.equal(note.platform, 'Gemini');
  assert.equal(note.savedAt, chat.savedAt);
  assert.deepEqual(note.messages, chat.messages.map((m) => ({ role: m.role, content: m.content })));
  assert.ok(note.tags.includes('research'));
  assert.equal(note.warnings.length, 1);
  assert.equal(note.warnings[0], 'Collected the long conversation by scrolling from beginning to end.');
});

test('ignores Markdown files that are not AI Chat Vault notes', () => {
  assert.equal(parseObsidianNote('# Just a note\n\nNo frontmatter.'), null);
  assert.equal(
    parseObsidianNote('---\ntitle: "Unrelated"\ntags:\n  - personal\n---\n\n# Unrelated\n\nSome text.\n'),
    null,
  );
  assert.equal(parseObsidianNote('---\ntitle: "No messages"\ntags:\n  - ai-chat-vault\nurl: "https://chatgpt.com/c/x"\n---\n\n# No messages\n'), null);
  assert.equal(mightBeVaultNote('# README\n\nNothing here'), false);
  assert.equal(mightBeVaultNote(SAMPLE_NOTE), true);
});

test('parses frontmatter with inline tags and plain (unquoted) values', () => {
  const text = `---
title: Plain title
source: gemini
date: 2026-12-19T12:00:00.000Z
tags: [ai-chat-vault, gemini, Work]
url: https://gemini.google.com/app/plain1
---

# Plain title

> [!question] You
> hello

### Assistant

world
`;
  const note = parseObsidianNote(text);
  assert.ok(note);
  assert.equal(note.title, 'Plain title');
  assert.deepEqual(note.tags, ['ai-chat-vault', 'gemini', 'work']);
  assert.equal(note.messages.length, 2);
});
