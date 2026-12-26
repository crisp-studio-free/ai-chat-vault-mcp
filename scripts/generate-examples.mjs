// Captures real tool output from the built server for the README examples.
// Usage: node scripts/generate-examples.mjs <out-dir>
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.argv[2] || path.join(root, '.examples-out');
fs.mkdirSync(outDir, { recursive: true });

const samples = path.join(root, 'samples', 'extension-export');
const backup = path.join(samples, 'AI-Chat-Vault-backup.json');

function textOf(result) {
  return result.content[0].text;
}

async function withClient({ pro, vault, name }, fn) {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-example-'));
  const env = {
    ...getDefaultEnvironment(),
    HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'acv-home-')),
    AI_CHAT_VAULT_MCP_HOME: configDir,
    AI_CHAT_VAULT_MCP_OFFLINE: '1',
  };
  if (pro) {
    const deviceId = crypto.randomUUID();
    fs.writeFileSync(
      path.join(configDir, 'license.json'),
      JSON.stringify({
        version: 1,
        deviceId,
        key: 'CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA',
        organizationId: 'b2a3011a-a290-4061-b972-79f97af05df0',
        activationId: crypto.randomUUID(),
        status: 'granted',
        expiresAt: null,
        lastValidatedAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        label: `AI Chat Vault MCP ${deviceId}`,
      }),
    );
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, 'dist', 'server.mjs'), '--vault', vault, '--no-autodiscover'],
    env,
  });
  const client = new Client({ name, version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

const call = async (client, name, args) => textOf(await client.callTool({ name, arguments: args }));

const freeOut = await withClient({ pro: false, vault: samples, name: 'readme-free' }, async (client) => {
  const search = await call(client, 'search_chats', { query: '반복문' });
  const searchParsed = JSON.parse(search);
  const id = searchParsed.results[0].id;
  return {
    search_chats: search,
    get_chat: await call(client, 'get_chat', { chat_id: id }),
    list_recent_chats: await call(client, 'list_recent_chats', { limit: 3 }),
    get_vault_stats: await call(client, 'get_vault_stats', {}),
    export_chat_markdown_gated: await call(client, 'export_chat_markdown', { chat_id: id }),
  };
});

const proOut = await withClient({ pro: true, vault: backup, name: 'readme-pro' }, async (client) => {
  const search = JSON.parse(await call(client, 'search_chats', { query: '민트초코' }));
  return {
    export_chat_markdown_obsidian: await call(client, 'export_chat_markdown', {
      chat_id: 'https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f',
      format: 'obsidian',
    }),
    export_chat_markdown_markdown: await call(client, 'export_chat_markdown', {
      chat_id: 'https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f',
    }),
    build_context_pack: await call(client, 'build_context_pack', { query: '민트초코', max_chars: 4000 }),
    pro_search: JSON.stringify(search, null, 2),
  };
});

fs.writeFileSync(path.join(outDir, 'free.json'), JSON.stringify(freeOut, null, 2));
fs.writeFileSync(path.join(outDir, 'pro.json'), JSON.stringify(proOut, null, 2));
console.log('wrote', outDir);
