#!/usr/bin/env node
/**
 * Dependency-free MCP smoke test.
 *
 *   node scripts/smoke-mcp.cjs [vault path ...]
 *
 * Spawns dist/server.mjs over stdio and speaks raw JSON-RPC 2.0:
 * initialize → notifications/initialized → tools/list → tools/call.
 * Defaults to the bundled real extension export in samples/extension-export.
 */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const server = path.join(root, 'dist', 'server.mjs');
const vault = process.argv.slice(2);
const vaultArgs = vault.length ? vault.flatMap((v) => ['--vault', v]) : ['--vault', path.join(root, 'samples', 'extension-export')];

if (!fs.existsSync(server)) {
  console.error('dist/server.mjs is missing — run `node esbuild.mjs` first.');
  process.exit(1);
}

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-smoke-'));
const child = spawn(process.execPath, [server, ...vaultArgs, '--no-autodiscover'], {
  env: { ...process.env, AI_CHAT_VAULT_MCP_HOME: configDir, AI_CHAT_VAULT_MCP_OFFLINE: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buffer = '';
let stderr = '';
const pending = new Map();
child.stderr.setEncoding('utf8');
child.stderr.on('data', (chunk) => {
  stderr += chunk;
});
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      fail(`non-JSON line on stdout: ${line.slice(0, 120)}`);
      continue;
    }
    if (typeof message.id === 'number' && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  }
});

function fail(message) {
  console.error(`smoke FAILED: ${message}`);
  try {
    child.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
}

function rpc(id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method} (stderr: ${stderr.trim()})`)), 15000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }) + '\n');
  });
}

function textOf(result) {
  if (!result || !Array.isArray(result.content) || !result.content[0] || result.content[0].type !== 'text') {
    throw new Error('tool result has no text content');
  }
  return result.content[0].text;
}

(async () => {
  try {
    const init = await rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'smoke-mcp', version: '1.0.0' },
    });
    if (init.result?.serverInfo?.name !== 'ai-chat-vault-mcp') throw new Error('unexpected serverInfo');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const list = await rpc(2, 'tools/list', {});
    const tools = list.result.tools.map((t) => t.name);
    const expected = ['build_context_pack', 'export_chat_markdown', 'get_chat', 'get_vault_stats', 'list_recent_chats', 'search_chats'];
    if (JSON.stringify([...tools].sort()) !== JSON.stringify(expected)) throw new Error(`unexpected tools: ${tools.join(', ')}`);

    const search = JSON.parse(textOf((await rpc(3, 'tools/call', { name: 'search_chats', arguments: { query: '반복문' } })).result));
    if (!search.ok || search.results[0]?.title !== 'Python 반복문 정리') throw new Error('search_chats returned an unexpected result');

    const stats = JSON.parse(textOf((await rpc(4, 'tools/call', { name: 'get_vault_stats', arguments: {} })).result));
    if (!stats.ok || stats.vault.conversations < 1) throw new Error('get_vault_stats returned no conversations');

    const gated = JSON.parse(textOf((await rpc(5, 'tools/call', { name: 'export_chat_markdown', arguments: { chat_id: search.results[0].id } })).result));
    if (gated.ok !== false || gated.error !== 'pro_required') throw new Error('export_chat_markdown should be gated on the Free tier');

    console.log(`smoke ok: server ${init.result.serverInfo.version} · protocol ${init.result.protocolVersion}`);
    console.log(`tools (${tools.length}): ${tools.join(', ')}`);
    console.log(`search_chats "반복문" → ${search.total_matches} match(es): ${search.results[0].title} (${search.results[0].platform})`);
    console.log(`get_vault_stats → ${stats.vault.conversations} conversations, ${stats.vault.messages} messages, tier=${stats.tier}`);
    console.log(`export_chat_markdown (free) → ${gated.error} (checkout: ${gated.pro.checkout_url})`);
  } catch (error) {
    fail(error.message);
  } finally {
    child.stdin.end();
    child.once('exit', () => {
      if (!process.exitCode) console.log('smoke complete');
      fs.rmSync(configDir, { recursive: true, force: true });
      process.exit(process.exitCode || 0);
    });
    setTimeout(() => {
      child.kill('SIGKILL');
      process.exit(process.exitCode || 0);
    }, 4000).unref();
  }
})();
