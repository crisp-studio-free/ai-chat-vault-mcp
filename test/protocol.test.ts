import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { DIST_SERVER, SAMPLE_BACKUP, SAMPLES, TEST_ORG_ID, sha256, tempDir, writeStoredLicense } from './helpers.js';

const PYTHON_ID = sha256('https://chatgpt.com/c/6a1b2c3d4e5f6a7b8c9d0e1f');

function baseEnv(configDir: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...getDefaultEnvironment(),
    HOME: tempDir('acv-home-'),
    AI_CHAT_VAULT_MCP_HOME: configDir,
    AI_CHAT_VAULT_MCP_OFFLINE: '1',
    ...extra,
  };
}

function sdkClient(args: string[], env: Record<string, string>): { client: Client; transport: StdioClientTransport } {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [DIST_SERVER, ...args],
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'acv-mcp-test-client', version: '1.0.0' }, { capabilities: {} });
  return { client, transport };
}

function textOf(result: any): string {
  const content = result?.content;
  assert.ok(Array.isArray(content) && content.length >= 1, 'tool result has no content');
  assert.equal(content[0].type, 'text');
  return content[0].text as string;
}

test('raw MCP JSON-RPC over stdio: initialize → tools/list → tools/call', async () => {
  const configDir = tempDir('acv-cfg-');
  const child = spawn(process.execPath, [DIST_SERVER, '--vault', SAMPLES, '--no-autodiscover'], {
    env: baseEnv(configDir),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map<number, (message: any) => void>();
  const other: any[] = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (typeof message.id === 'number' && pending.has(message.id)) {
        pending.get(message.id)!(message);
        pending.delete(message.id);
      } else other.push(message);
    }
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const rpc = (id: number, method: string, params?: unknown): Promise<any> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}; stderr=${stderr}`)), 15_000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }) + '\n');
    });
  const notify = (method: string, params?: unknown): void => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }) + '\n');
  };

  try {
    const init = await rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'raw-jsonrpc-test', version: '1.0.0' },
    });
    assert.equal(init.jsonrpc, '2.0');
    assert.equal(init.id, 1);
    assert.equal(init.result.serverInfo.name, 'ai-chat-vault-mcp');
    assert.equal(init.result.serverInfo.version, '1.0.0');
    assert.ok(init.result.capabilities.tools);
    assert.ok(typeof init.result.protocolVersion === 'string');

    notify('notifications/initialized');

    const list = await rpc(2, 'tools/list', {});
    const names = list.result.tools.map((t: any) => t.name).sort();
    assert.deepEqual(names, [
      'build_context_pack',
      'export_chat_markdown',
      'get_chat',
      'get_vault_stats',
      'list_recent_chats',
      'search_chats',
    ]);
    const searchTool = list.result.tools.find((t: any) => t.name === 'search_chats');
    assert.ok(searchTool.description.length > 80);
    assert.ok(searchTool.inputSchema.properties.query);
    assert.deepEqual(searchTool.inputSchema.required, ['query']);
    assert.equal(searchTool.annotations.readOnlyHint, true);

    const call = await rpc(3, 'tools/call', { name: 'search_chats', arguments: { query: '반복문' } });
    assert.equal(call.id, 3);
    assert.equal(call.result.isError, undefined);
    const searchPayload = JSON.parse(textOf(call.result));
    assert.equal(searchPayload.ok, true);
    assert.equal(searchPayload.tier, 'free');
    assert.equal(searchPayload.total_matches, 1);
    assert.equal(searchPayload.results[0].title, 'Python 반복문 정리');

    const stats = await rpc(4, 'tools/call', { name: 'get_vault_stats', arguments: {} });
    const statsPayload = JSON.parse(textOf(stats.result));
    assert.equal(statsPayload.ok, true);
    assert.equal(statsPayload.vault.conversations, 3);

    // A notification (no id) produces no response; only the 4 responses above exist.
    assert.equal(other.filter((m) => m.id !== undefined).length, 0);
  } finally {
    child.stdin.end();
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 5000);
    });
  }
});

test('MCP client integration: tools, schemas, Free tier answers over stdio', async () => {
  const configDir = tempDir('acv-cfg-');
  const { client, transport } = sdkClient(['--vault', SAMPLES, '--no-autodiscover'], baseEnv(configDir));
  await client.connect(transport);

  try {
    const serverInfo = client.getServerVersion();
    assert.equal(serverInfo?.name, 'ai-chat-vault-mcp');
    assert.equal(serverInfo?.version, '1.0.0');

    const tools = await client.listTools();
    assert.equal(tools.tools.length, 6);
    for (const tool of tools.tools) {
      assert.ok((tool.description ?? '').length > 60, `${tool.name} needs a description`);
      assert.ok(tool.inputSchema && tool.inputSchema.type === 'object');
    }
    const exportTool = tools.tools.find((t) => t.name === 'export_chat_markdown')!;
    assert.equal(exportTool.annotations?.readOnlyHint, false);
    assert.ok(exportTool.inputSchema.properties?.format);

    const search = await client.callTool({ name: 'search_chats', arguments: { query: '민트초코' } });
    const searchPayload = JSON.parse(textOf(search));
    assert.equal(searchPayload.ok, true);
    assert.equal(searchPayload.results[0].platform, 'Claude');
    assert.equal(searchPayload.results[0].title, '민트초코 지표 정리');

    const got = await client.callTool({ name: 'get_chat', arguments: { chat_id: PYTHON_ID.slice(0, 12) } });
    const gotPayload = JSON.parse(textOf(got));
    assert.equal(gotPayload.ok, true);
    assert.equal(gotPayload.chat.id, PYTHON_ID);
    assert.equal(gotPayload.messages.length, 2);

    const recent = await client.callTool({ name: 'list_recent_chats', arguments: {} });
    const recentPayload = JSON.parse(textOf(recent));
    assert.equal(recentPayload.ok, true);
    assert.equal(recentPayload.returned, 3);
    assert.equal(recentPayload.chats[0].title, '별자리 요약');

    const stats = await client.callTool({ name: 'get_vault_stats', arguments: { include_sources: false } });
    const statsPayload = JSON.parse(textOf(stats));
    assert.equal(statsPayload.ok, true);
    assert.equal(statsPayload.vault.conversations, 3);
    assert.equal(statsPayload.vault.messages, 6);
    assert.equal(statsPayload.sources, undefined);

    const gatedExport = JSON.parse(textOf(await client.callTool({ name: 'export_chat_markdown', arguments: { chat_id: PYTHON_ID } })));
    assert.equal(gatedExport.ok, false);
    assert.equal(gatedExport.error, 'pro_required');

    const gatedPack = JSON.parse(textOf(await client.callTool({ name: 'build_context_pack', arguments: { query: '반복문' } })));
    assert.equal(gatedPack.ok, false);
    assert.equal(gatedPack.error, 'pro_required');
    assert.match(gatedPack.pro.checkout_url, /^https:\/\/buy\.polar\.sh\/polar_cl_[A-Za-z0-9]+$/);
  } finally {
    await client.close();
  }
});

test('MCP client integration: Pro license unlocks export and context pack', async () => {
  const configDir = tempDir('acv-cfg-pro-');
  writeStoredLicense(configDir);
  const { client, transport } = sdkClient(['--vault', SAMPLE_BACKUP, '--no-autodiscover'], baseEnv(configDir));
  await client.connect(transport);

  try {
    const search = JSON.parse(textOf(await client.callTool({ name: 'search_chats', arguments: { query: '모의 질문' } })));
    assert.equal(search.tier, 'pro');
    assert.equal(search.scope, 'whole_vault');
    assert.equal(search.upgrade, undefined);

    const note = textOf(
      await client.callTool({ name: 'export_chat_markdown', arguments: { chat_id: PYTHON_ID, format: 'obsidian' } }),
    );
    assert.ok(note.startsWith('---\ntitle: "Python 반복문 정리"\nsource: chatgpt\n'));
    assert.ok(note.includes('> [!question] You\n> Python for 반복문을 예제로 설명해 줘.'));
    assert.ok(note.includes('### Assistant'));

    const pack = textOf(await client.callTool({ name: 'build_context_pack', arguments: { query: '민트초코', max_chars: 4000 } }));
    assert.match(pack, /^# Context Pack — "민트초코"/);
    assert.ok(pack.includes('## 1. 민트초코 지표 정리'));
    assert.ok(pack.length <= 4000);
  } finally {
    await client.close();
  }
});

test('CLI: --check, --status, --version and --help', () => {
  const configDir = tempDir('acv-cfg-');
  const env = baseEnv(configDir);

  const check = spawnSync(process.execPath, [DIST_SERVER, '--check', '--vault', SAMPLES, '--no-autodiscover'], {
    env,
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, check.stderr);
  const checkJson = JSON.parse(check.stdout);
  assert.equal(checkJson.ok, true);
  assert.equal(checkJson.product, 'AI Chat Vault MCP');
  assert.equal(checkJson.version, '1.0.0');
  assert.equal(checkJson.vault.conversations, 3);
  assert.equal(checkJson.vault.messages, 6);
  assert.equal(checkJson.license.tier, 'free');
  assert.equal(checkJson.config.autodiscover, false);

  const status = spawnSync(process.execPath, [DIST_SERVER, '--status'], { env, encoding: 'utf8' });
  assert.equal(status.status, 0, status.stderr);
  const statusJson = JSON.parse(status.stdout);
  assert.equal(statusJson.ok, true);
  assert.equal(statusJson.license.tier, 'free');
  assert.equal(statusJson.license.is_pro, false);

  const version = spawnSync(process.execPath, [DIST_SERVER, '--version'], { env, encoding: 'utf8' });
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), '1.0.0');

  const help = spawnSync(process.execPath, [DIST_SERVER, '--help'], { env, encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('AI Chat Vault MCP'));
  assert.ok(help.stdout.includes('--activate <KEY>'));
  assert.ok(help.stdout.includes('AI_CHAT_VAULT_PATH'));
});

test('CLI: --activate rejects a malformed key with exit code 1; unknown flag exits 2', () => {
  const configDir = tempDir('acv-cfg-');
  const env = baseEnv(configDir);
  const bad = spawnSync(process.execPath, [DIST_SERVER, '--activate', 'BADKEY'], { env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  const badJson = JSON.parse(bad.stdout);
  assert.equal(badJson.ok, false);
  assert.equal(badJson.code, 'format');

  const unknown = spawnSync(process.execPath, [DIST_SERVER, '--definitely-not-a-flag'], { env, encoding: 'utf8' });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown argument/);
});

test('the checkout URL embedded in the build is the live Polar link', async () => {
  const configDir = tempDir('acv-cfg-');
  const { client, transport } = sdkClient(['--vault', SAMPLE_BACKUP, '--no-autodiscover'], baseEnv(configDir));
  await client.connect(transport);
  try {
    const gated = JSON.parse(textOf(await client.callTool({ name: 'build_context_pack', arguments: { query: 'x' } })));
    assert.match(gated.pro.checkout_url, /^https:\/\/buy\.polar\.sh\/polar_cl_[A-Za-z0-9]+$/);
  } finally {
    await client.close();
  }
  assert.equal(TEST_ORG_ID, 'b2a3011a-a290-4061-b972-79f97af05df0');
});
