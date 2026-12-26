import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalUrl,
  conversationDedupeKey,
  conversationIdForUrl,
  platformForUrl,
  platformSlug,
  sha256Hex,
} from '../src/url.js';

test('platformForUrl maps only the three supported https hosts', () => {
  assert.equal(platformForUrl('https://chatgpt.com/c/abc'), 'ChatGPT');
  assert.equal(platformForUrl('https://claude.ai/chat/abc'), 'Claude');
  assert.equal(platformForUrl('https://gemini.google.com/app/abc'), 'Gemini');
  assert.equal(platformForUrl('http://chatgpt.com/c/abc'), null);
  assert.equal(platformForUrl('https://example.com/c/abc'), null);
  assert.equal(platformForUrl('https://chatgpt.com:8443/c/abc'), null);
  assert.equal(platformForUrl('https://user:pass@chatgpt.com/c/abc'), null);
  assert.equal(platformForUrl('not a url'), null);
});

test('canonicalUrl strips query, hash and trailing slash (extension canonicalURL parity)', () => {
  assert.equal(
    canonicalUrl('https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f/?model=gpt-5#bottom'),
    'https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f',
  );
  assert.equal(canonicalUrl('https://chatgpt.com/uc/abc-123/'), 'https://chatgpt.com/uc/abc-123');
  assert.equal(canonicalUrl('https://chatgpt.com/g/g-abc/c/proj-42'), 'https://chatgpt.com/g/g-abc/c/proj-42');
  assert.equal(canonicalUrl('https://claude.ai/chat/7b2c3d4e5f6a7b8c9d0e1f2a/'), 'https://claude.ai/chat/7b2c3d4e5f6a7b8c9d0e1f2a');
  assert.equal(canonicalUrl('https://gemini.google.com/app/8c3d4e5f6a7b8c9d0e1f2a3b'), 'https://gemini.google.com/app/8c3d4e5f6a7b8c9d0e1f2a3b');
  assert.equal(canonicalUrl('https://gemini.google.com/u/2/app/abc'), 'https://gemini.google.com/u/2/app/abc');
});

test('canonicalUrl rejects home pages, new chats and unsupported paths', () => {
  assert.equal(canonicalUrl('https://chatgpt.com/'), null);
  assert.equal(canonicalUrl('https://chatgpt.com/g/g-abc'), null);
  assert.equal(canonicalUrl('https://claude.ai/new'), null);
  assert.equal(canonicalUrl('https://gemini.google.com/app'), null);
  assert.equal(canonicalUrl('https://example.com/app/abc'), null);
});

test('conversation ids match the ids stored by the AI Chat Vault extension', () => {
  assert.equal(
    conversationIdForUrl('https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f'),
    'e072f36a541eba49b65db55c836258ae3eb85bec7d8d07ac056380169676e6ab',
  );
  assert.equal(
    conversationIdForUrl('https://claude.ai/chat/7b2c3d4e5f6a7b8c9d0e1f2a'),
    'bb17186657739e04059631ec88d41f9dacab13c00241e4e5d97bd2f88a591c37',
  );
  assert.equal(
    conversationIdForUrl('https://gemini.google.com/app/8c3d4e5f6a7b8c9d0e1f2a3b'),
    '08e7c073c0380a141f4fe80d096843045bc9b8b7ebea8f03f990aaf10207254a',
  );
  // A trailing slash + query produces the same id as the canonical URL.
  assert.equal(
    conversationIdForUrl('https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f/?utm=1'),
    'e072f36a541eba49b65db55c836258ae3eb85bec7d8d07ac056380169676e6ab',
  );
});

test('conversationDedupeKey merges URLs that differ only by query/hash', () => {
  assert.equal(
    conversationDedupeKey('https://claude.ai/chat/abc/?x=1#y'),
    'https://claude.ai/chat/abc',
  );
  assert.equal(conversationDedupeKey('https://example.com/a#b'), 'https://example.com/a');
});

test('platformSlug matches the Obsidian export tag format', () => {
  assert.equal(platformSlug('ChatGPT'), 'chatgpt');
  assert.equal(platformSlug('Claude'), 'claude');
  assert.equal(platformSlug('Gemini'), 'gemini');
  assert.equal(platformSlug('Perplexity Pro'), 'perplexitypro');
  assert.equal(platformSlug(''), 'other');
});

test('sha256Hex matches a known vector', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
