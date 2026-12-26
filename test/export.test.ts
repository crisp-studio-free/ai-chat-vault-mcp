import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  isoDay,
  localizeNotice,
  markdownFilename,
  obsidianFilename,
  obsidianTitle,
  toMarkdown,
  toObsidian,
} from '../src/export.js';
import { VaultStore } from '../src/vault.js';
import type { VaultChat } from '../src/types.js';
import { SAMPLE_BACKUP, SAMPLE_OBSIDIAN_DIR } from './helpers.js';

function sampleChats(): VaultChat[] {
  const store = new VaultStore({ paths: [SAMPLE_BACKUP], autoDiscover: false, env: {}, refreshMs: 0 });
  return store.getIndex(true).chats;
}

function byTitle(chats: VaultChat[], title: string): VaultChat {
  const chat = chats.find((c) => c.title === title);
  assert.ok(chat, `missing sample chat: ${title}`);
  return chat;
}

test('toObsidian reproduces the extension’s own Obsidian export byte for byte', () => {
  const chat = byTitle(sampleChats(), 'Python 반복문 정리');
  const realExport = fs.readFileSync(path.join(SAMPLE_OBSIDIAN_DIR, '2026-12-21 - Python 반복문 정리.md'), 'utf8');
  assert.equal(toObsidian(chat), realExport);
});

test('toMarkdown matches the extension format', () => {
  const chat = byTitle(sampleChats(), 'Python 반복문 정리');
  const expected =
    '# Python 반복문 정리\n\n' +
    '- Platform: ChatGPT\n' +
    '- Source: https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f\n' +
    '- Saved: 2026-12-21T00:43:56.559Z\n\n' +
    '> Capture notes: Only conversations loaded in the current page are saved. Collapsed answers, other branches, canvases and attachment contents may be omitted.\n\n' +
    '## You\n\n' +
    'Python for 반복문을 예제로 설명해 줘.\n\n' +
    '---\n\n' +
    '## Assistant\n\n' +
    'for 문은 시퀀스를 차례로 순회합니다.\n\n' +
    '```python\nfor i in range(3):\n    print(i)\n```\n\n' +
    '들여쓰기 4칸을 유지합니다.\n';
  assert.equal(toMarkdown(chat), expected);
});

test('toMarkdown omits the capture-notes line when there are no warnings', () => {
  const chat: VaultChat = {
    ...byTitle(sampleChats(), '별자리 요약'),
    warnings: [],
  };
  const markdown = toMarkdown(chat);
  assert.ok(!markdown.includes('Capture notes'));
  assert.ok(markdown.includes('- Platform: Gemini\n'));
  assert.ok(markdown.endsWith('제미니전용토큰: 오리온자리가 대표적입니다.\n'));
});

test('toObsidian keeps extra tags after the two base tags without duplicates', () => {
  const chat: VaultChat = {
    ...byTitle(sampleChats(), '별자리 요약'),
    tags: ['ai-chat-vault', 'gemini', 'Research', 'work'],
  };
  const note = toObsidian(chat);
  assert.match(note, /tags:\n {2}- ai-chat-vault\n {2}- gemini\n {2}- research\n {2}- work\nurl:/);
});

test('localizeNotice translates the two known extension notices to English', () => {
  assert.equal(
    localizeNotice('긴 대화를 처음부터 끝까지 스크롤하며 수집했습니다.'),
    'Collected the long conversation by scrolling from beginning to end.',
  );
  assert.match(localizeNotice('현재 DOM에 로드된 대화만 저장됩니다. 접힌 답변·다른 분기·캔버스·첨부파일 본문은 포함되지 않을 수 있습니다.'), /^Only conversations loaded/);
  assert.equal(localizeNotice('custom note'), 'custom note');
});

test('filename helpers strip characters that break file names and truncate long titles', () => {
  const base: VaultChat = {
    ...byTitle(sampleChats(), '별자리 요약'),
    title: 'a/b\\c:d*e?f"g<h>i|j.  ',
    savedAt: '2026-12-21T00:43:57.562Z',
  };
  assert.equal(markdownFilename(base), 'a_b_c_d_e_f_g_h_i_j.md');
  assert.equal(obsidianTitle('a/b\\c:d*e?f"g<h>i|j#k^l[m]n'), 'a b c d e f g h i j k l m n');
  assert.equal(obsidianTitle('   ...dots... '), 'dots');
  assert.equal(obsidianTitle(''), 'conversation');
  assert.equal(obsidianTitle('x'.repeat(100)).length, 80);
  assert.equal(markdownFilename({ ...base, title: '' }), 'conversation.md');

  const d = new Date(base.savedAt as string);
  const pad = (n: number) => String(n).padStart(2, '0');
  const expectedDay = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  assert.equal(isoDay(base.savedAt), expectedDay);
  assert.equal(obsidianFilename({ ...base, title: '별자리 요약' }), `${expectedDay} - 별자리 요약.md`);
  assert.equal(isoDay(null), '1970-01-01');
});

test('toObsidian escapes quotes and newlines in the title frontmatter', () => {
  const chat: VaultChat = { ...byTitle(sampleChats(), '별자리 요약'), title: 'Line one\nLine "two"' };
  const note = toObsidian(chat);
  assert.ok(note.includes('title: "Line one Line \\"two\\""'));
  assert.ok(note.includes('# Line one Line "two"'));
});
