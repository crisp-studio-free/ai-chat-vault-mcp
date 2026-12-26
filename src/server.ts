import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { FREE_RECENT_LIMIT, LicenseManager, maskLicenseKey, normalizeLicenseKey } from './license.js';
import { computeStats } from './stats.js';
import { createToolHandlers, type ToolTextResult } from './tools.js';
import { VaultStore } from './vault.js';
import { PRODUCT_NAME, SERVER_NAME, STORE_URL, SUPPORT_EMAIL, VERSION } from './version.js';

type Command = 'serve' | 'help' | 'version' | 'status' | 'check' | 'activate' | 'deactivate';

interface ParsedArgs {
  command: Command;
  vaultPaths: string[];
  autoDiscover: boolean;
  activateKey?: string;
  errors: string[];
}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { command: 'serve', vaultPaths: [], autoDiscover: true, errors: [] };
  let commandSet = false;
  const setCommand = (command: Command): void => {
    if (commandSet && parsed.command !== command) parsed.errors.push(`Conflicting commands: --${parsed.command} and --${command}`);
    parsed.command = command;
    commandSet = true;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      setCommand('help');
    } else if (arg === '--version' || arg === '-V') {
      setCommand('version');
    } else if (arg === '--status') {
      setCommand('status');
    } else if (arg === '--check') {
      setCommand('check');
    } else if (arg === '--deactivate') {
      setCommand('deactivate');
    } else if (arg === '--activate' || arg.startsWith('--activate=')) {
      setCommand('activate');
      if (arg.startsWith('--activate=')) parsed.activateKey = arg.slice('--activate='.length);
      else if (i + 1 < argv.length) parsed.activateKey = argv[++i];
      else parsed.errors.push('--activate needs a license key: --activate CSMV-...');
    } else if (arg === '--vault' || arg.startsWith('--vault=')) {
      let value: string | undefined;
      if (arg.startsWith('--vault=')) value = arg.slice('--vault='.length);
      else if (i + 1 < argv.length) value = argv[++i];
      if (!value) parsed.errors.push('--vault needs a file or folder path');
      else parsed.vaultPaths.push(value);
    } else if (arg === '--no-autodiscover') {
      parsed.autoDiscover = false;
    } else {
      parsed.errors.push(`Unknown argument: ${arg}`);
    }
  }
  return parsed;
}

export function helpText(): string {
  return `${PRODUCT_NAME} v${VERSION} — local MCP server for your AI Chat Vault exports (ChatGPT · Claude · Gemini)

Usage
  node server.mjs [options]              Start the MCP server over stdio (default)
  node server.mjs --check                Show detected vault files and license status
  node server.mjs --status               Show the license status
  node server.mjs --activate <KEY>       Activate a Polar license key on this device
  node server.mjs --deactivate           Release this device's activation
  node server.mjs --version              Print the version
  node server.mjs --help                 Show this help

Options
  --vault <path>        Export file or folder to read. Repeatable. (or AI_CHAT_VAULT_PATH)
  --no-autodiscover     Do not scan ~/.ai-chat-vault, ~/Downloads, ~/Documents, ~/Desktop

Environment
  AI_CHAT_VAULT_PATH               Vault export file(s) or folder(s); separate several with the OS path separator
  AI_CHAT_VAULT_LICENSE_KEY        Polar license key (CSMV-...) that unlocks Pro features
  AI_CHAT_VAULT_MCP_HOME           Config folder for license.json (default: ~/.ai-chat-vault-mcp)
  AI_CHAT_VAULT_MCP_OFFLINE=1      Never contact the license server; use the cached license within its 7-day grace
  AI_CHAT_VAULT_MCP_NO_AUTODISCOVER=1   Same as --no-autodiscover

Supported exports (read-only, from disk)
  AI-Chat-Vault-backup.json        AI Chat Vault extension → Backup (free)
  Obsidian note .md / export ZIP   AI Chat Vault Pro → Obsidian export
  Google Drive backup ZIP          AI Chat Vault Pro → Google Drive backup kit

The server reads local files only. The only network request it can make is the Polar license
check (activate / validate / deactivate); conversation text is never sent anywhere.

Store: ${STORE_URL} · Support: ${SUPPORT_EMAIL}
`;
}

function entitlementSummary(entitlement: Awaited<ReturnType<LicenseManager['getEntitlement']>>) {
  return {
    tier: entitlement.tier,
    is_pro: entitlement.isPro,
    status: entitlement.status,
    reason: entitlement.reason,
    has_license: entitlement.hasLicense,
    mode: entitlement.mode,
    last_validated_at: entitlement.lastValidatedAt,
    grace_until: entitlement.graceUntil,
    checkout_url: entitlement.checkoutUrl,
  };
}

function storeSummary(store?: VaultStore) {
  if (!store) return undefined;
  const index = store.getIndex(true);
  const stats = computeStats(index);
  return {
    conversations: stats.conversations,
    messages: stats.messages,
    characters: stats.characters,
    platforms: stats.platforms,
    first_saved_at: stats.first_saved_at,
    last_saved_at: stats.last_saved_at,
    sources: stats.sources,
    directories: stats.directories,
    warnings: stats.warnings,
  };
}

export async function runCli(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const args = parseArgs(argv);
  if (args.errors.length && args.command !== 'help') {
    for (const error of args.errors) console.error(`error: ${error}`);
    console.error('Run with --help for usage.');
    return 2;
  }
  if (args.command === 'help') {
    process.stdout.write(helpText());
    return 0;
  }
  if (args.command === 'version') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  const store = new VaultStore({
    paths: args.vaultPaths,
    autoDiscover: args.autoDiscover,
    env,
  });
  const license = new LicenseManager({ env });

  if (args.command === 'status') {
    const entitlement = await license.getEntitlement({ force: true });
    const stored = license.readStored();
    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          product: PRODUCT_NAME,
          version: VERSION,
          license: {
            ...entitlementSummary(entitlement),
            stored_license_file: license.storePath,
            stored_key: stored?.key ? maskLicenseKey(stored.key) : null,
            env_key_present: Boolean(normalizeLicenseKey(env.AI_CHAT_VAULT_LICENSE_KEY ?? env.AI_CHAT_VAULT_MCP_LICENSE_KEY ?? '')),
          },
        },
        null,
        2,
      ) + '\n',
    );
    return 0;
  }

  if (args.command === 'check') {
    const entitlement = await license.getEntitlement();
    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          product: PRODUCT_NAME,
          version: VERSION,
          node: process.version,
          vault: storeSummary(store),
          license: {
            ...entitlementSummary(entitlement),
            stored_license_file: license.storePath,
          },
          config: {
            vault_paths: args.vaultPaths,
            env_path: env.AI_CHAT_VAULT_PATH ?? null,
            autodiscover: args.autoDiscover && env.AI_CHAT_VAULT_MCP_NO_AUTODISCOVER !== '1',
            offline: env.AI_CHAT_VAULT_MCP_OFFLINE === '1',
            config_dir: path.dirname(license.storePath),
          },
        },
        null,
        2,
      ) + '\n',
    );
    return 0;
  }

  if (args.command === 'activate') {
    const result = await license.activate(args.activateKey ?? '');
    const stored = license.readStored();
    process.stdout.write(
      JSON.stringify(
        {
          ok: result.ok,
          ...(result.code ? { code: result.code } : {}),
          ...(result.message ? { message: result.message } : {}),
          ...(result.maskedKey ? { key: result.maskedKey } : {}),
          license_file: license.storePath,
          ...(result.entitlement ? { license: entitlementSummary(result.entitlement) } : {}),
          ...(result.ok && stored?.activationId ? { activation_id: stored.activationId } : {}),
        },
        null,
        2,
      ) + '\n',
    );
    return result.ok ? 0 : 1;
  }

  if (args.command === 'deactivate') {
    const result = await license.deactivate();
    process.stdout.write(JSON.stringify({ ok: result.ok, message: result.message }, null, 2) + '\n');
    return result.ok ? 0 : 1;
  }

  // Default: MCP server over stdio.
  const index = store.getIndex();
  const handlers = createToolHandlers({ store, license });
  const server = new McpServer({ name: SERVER_NAME, title: PRODUCT_NAME, version: VERSION });

  const toCallResult = (result: ToolTextResult): CallToolResult => ({
    content: [{ type: 'text', text: result.text }],
    ...(result.isError ? { isError: true } : {}),
  });
  const internalError = (error: unknown): CallToolResult => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: false, error: 'internal_error', message: (error as Error).message }, null, 2),
      },
    ],
    isError: true,
  });

  const baseAnnotations = { destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

  server.registerTool(
    'search_chats',
    {
      title: 'Search saved AI chats',
      description:
        'Full-text search over conversations saved with the AI Chat Vault extension (ChatGPT, Claude, Gemini) across titles and message bodies. Every word must match; wrap words in double quotes for an exact phrase. Filter by platform, saved date range, and tag. Returns ranked hits with chat ids (use with get_chat, export_chat_markdown, build_context_pack). Free tier searches the 20 most recent conversations; Pro/Lifetime searches the whole vault.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe('Words to find. All words must appear in the title or a message. Use double quotes for an exact phrase, e.g. "for loop".'),
        platform: z.string().optional().describe('Only this platform: ChatGPT, Claude or Gemini (case-insensitive).'),
        from: z.string().optional().describe('Only conversations saved on or after this date: YYYY-MM-DD (UTC day) or ISO 8601 date-time.'),
        to: z.string().optional().describe('Only conversations saved on or before this date: YYYY-MM-DD (UTC day) or ISO 8601 date-time.'),
        tag: z
          .string()
          .optional()
          .describe('Only conversations with this tag. Every chat carries ai-chat-vault and its platform slug (chatgpt, claude, gemini); other tags come from Obsidian frontmatter or a JSON record tags array.'),
        limit: z.number().int().min(1).max(50).optional().describe('Maximum results to return (default 10, max 50).'),
        offset: z.number().int().min(0).optional().describe('Skip this many ranked matches (paging).'),
      },
      annotations: { ...baseAnnotations, title: 'Search saved AI chats', readOnlyHint: true },
    },
    async (args) => {
      try {
        return toCallResult(await handlers.searchChats(args));
      } catch (error) {
        return internalError(error);
      }
    },
  );

  server.registerTool(
    'get_chat',
    {
      title: 'Get a full conversation',
      description:
        'Returns one saved conversation with its metadata and every message (role, content) by chat id, unique id prefix, or original conversation URL. Free tier can open the 20 most recent conversations; older conversations need Pro/Lifetime.',
      inputSchema: {
        chat_id: z
          .string()
          .min(1)
          .describe('Conversation id (64-char hex from search_chats / list_recent_chats), a unique id prefix (6+ chars), or the original conversation URL.'),
        max_message_chars: z
          .number()
          .int()
          .min(200)
          .max(2_000_000)
          .optional()
          .describe('Truncate each message to this many characters (default 20000). Truncated messages are flagged.'),
      },
      annotations: { ...baseAnnotations, title: 'Get a full conversation', readOnlyHint: true },
    },
    async (args) => {
      try {
        return toCallResult(await handlers.getChat(args));
      } catch (error) {
        return internalError(error);
      }
    },
  );

  server.registerTool(
    'list_recent_chats',
    {
      title: 'List recent conversations',
      description:
        'Lists saved conversations, newest first, with id, title, platform, saved time, URL, message count and the first question. Optional platform / date / tag filters. Free tier lists the 20 most recent conversations (limit max 20); Pro/Lifetime lists up to 100 per page across the whole vault.',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe('Number of conversations to return (default 10; Free max 20, Pro max 100).'),
        offset: z.number().int().min(0).optional().describe('Skip this many conversations (paging).'),
        platform: z.string().optional().describe('Only this platform: ChatGPT, Claude or Gemini (case-insensitive).'),
        from: z.string().optional().describe('Only conversations saved on or after this date: YYYY-MM-DD or ISO 8601 date-time.'),
        to: z.string().optional().describe('Only conversations saved on or before this date: YYYY-MM-DD or ISO 8601 date-time.'),
        tag: z.string().optional().describe('Only conversations with this tag.'),
      },
      annotations: { ...baseAnnotations, title: 'List recent conversations', readOnlyHint: true },
    },
    async (args) => {
      try {
        return toCallResult(await handlers.listRecentChats(args));
      } catch (error) {
        return internalError(error);
      }
    },
  );

  server.registerTool(
    'get_vault_stats',
    {
      title: 'Vault statistics',
      description:
        'Summarises what is in the local vault: conversation, message and character totals, breakdown by platform (ChatGPT, Claude, Gemini), date range, tags, and which export files were read. Always available on the Free tier.',
      inputSchema: {
        include_sources: z.boolean().optional().describe('Include the list of export files and folders that were read (default true).'),
      },
      annotations: { ...baseAnnotations, title: 'Vault statistics', readOnlyHint: true },
    },
    async (args) => {
      try {
        return toCallResult(await handlers.getVaultStats(args ?? {}));
      } catch (error) {
        return internalError(error);
      }
    },
  );

  server.registerTool(
    'export_chat_markdown',
    {
      title: 'Export a conversation as Markdown (Pro)',
      description:
        'Pro/Lifetime tool. Exports one conversation as a clean Markdown document — either plain Markdown (metadata list, ## You / ## Assistant sections separated by ---) or an Obsidian note (YAML frontmatter, tags, [!note] callout, [!question] callouts, ### Assistant sections) identical in shape to the AI Chat Vault extension export. Returns the document as text, or writes it to output_path when given.',
      inputSchema: {
        chat_id: z.string().min(1).describe('Conversation id (or unique id prefix, or original conversation URL).'),
        format: z
          .enum(['markdown', 'obsidian'])
          .optional()
          .describe('markdown = plain Markdown (default); obsidian = YAML frontmatter + callouts for an Obsidian vault.'),
        output_path: z.string().optional().describe('File path to write the note to (supports ~). Omit to get the Markdown back as text.'),
        overwrite: z.boolean().optional().describe('Allow replacing an existing file at output_path (default false).'),
      },
      annotations: { ...baseAnnotations, title: 'Export a conversation as Markdown (Pro)', readOnlyHint: false },
    },
    async (args) => {
      try {
        return toCallResult(await handlers.exportChatMarkdown(args));
      } catch (error) {
        return internalError(error);
      }
    },
  );

  server.registerTool(
    'build_context_pack',
    {
      title: 'Build a context pack from conversations (Pro)',
      description:
        'Pro/Lifetime tool. Packs several related conversations into one compact Markdown "context pack" that can be pasted straight into another chat as context. Give query to search the whole vault and pick the best matches, or chat_ids to pack specific conversations in order. Each conversation contributes its question and the most relevant answer passages, sized to max_chars.',
      inputSchema: {
        query: z.string().optional().describe('Topic to search the whole vault for; the top matching conversations are packed.'),
        chat_ids: z.array(z.string()).optional().describe('Specific conversation ids (or unique prefixes / URLs) to pack, in the given order — use instead of query.'),
        platform: z.string().optional().describe('Only conversations from this platform when searching by query.'),
        from: z.string().optional().describe('Only conversations saved on or after this date (with query).'),
        to: z.string().optional().describe('Only conversations saved on or before this date (with query).'),
        tag: z.string().optional().describe('Only conversations with this tag (with query).'),
        max_chats: z.number().int().min(1).max(20).optional().describe('Maximum conversations to include (default 5, max 20).'),
        max_chars: z.number().int().min(1000).max(60_000).optional().describe('Character budget for the whole pack (default 12000, 1000–60000).'),
        include_assistant: z.boolean().optional().describe('Include the most relevant assistant answer excerpts (default true).'),
      },
      annotations: { ...baseAnnotations, title: 'Build a context pack from conversations (Pro)', readOnlyHint: true },
    },
    async (args) => {
      try {
        return toCallResult(await handlers.buildContextPack(args));
      } catch (error) {
        return internalError(error);
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  const sourceNote = index.sources.length
    ? `${index.chats.length} conversations from ${index.sources.length} file(s); tier free covers the latest ${FREE_RECENT_LIMIT}`
    : 'no AI Chat Vault export found yet (see --check; export a backup from the extension or set AI_CHAT_VAULT_PATH)';
  console.error(`[${SERVER_NAME}] v${VERSION} ready on stdio — ${sourceNote}`);

  await new Promise<void>((resolve) => {
    const finish = (): void => resolve();
    process.stdin.once('end', finish);
    process.stdin.once('close', finish);
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
  });
  try {
    await server.close();
  } catch {
    /* already closed */
  }
  return 0;
}

const isDirectRun = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  runCli(process.argv.slice(2), process.env)
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(`[${SERVER_NAME}] fatal: ${(error as Error)?.stack ?? String(error)}`);
      process.exit(1);
    });
}

