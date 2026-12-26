import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SAMPLES = path.join(ROOT, 'samples', 'extension-export');
export const SAMPLE_BACKUP = path.join(SAMPLES, 'AI-Chat-Vault-backup.json');
export const SAMPLE_OBSIDIAN_DIR = path.join(SAMPLES, 'Obsidian-Vault');
export const SAMPLE_OBSIDIAN_ZIP = path.join(SAMPLES, 'AI-Chat-Vault-Obsidian-2026-12-21.zip');
export const SAMPLE_DRIVE_ZIP = path.join(SAMPLES, 'AI-Chat-Vault-GoogleDrive-Backup-2026-12-21.zip');
export const DIST_SERVER = path.join(ROOT, 'dist', 'server.mjs');

export const TEST_ORG_ID = 'b2a3011a-a290-4061-b972-79f97af05df0';
export const TEST_CHECKOUT_URL = 'https://buy.polar.sh/polar_cl_TESTLINK0000000000000000000000';
export const TEST_KEY = 'CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA';

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function tempDir(prefix = 'acv-mcp-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function readSampleBackup(): {
  format: string;
  version: number;
  exportedAt: string;
  conversations: Record<string, unknown>[];
} {
  return JSON.parse(fs.readFileSync(SAMPLE_BACKUP, 'utf8'));
}

export interface RecordOptions {
  platform?: 'ChatGPT' | 'Claude' | 'Gemini';
  title?: string;
  question?: string;
  answer?: string;
  savedAt?: string;
  tags?: string[];
  warnings?: string[];
  extraMessages?: { id?: string; role: 'user' | 'assistant'; content: string }[];
}

export const PLATFORM_URLS: Record<string, (slug: string) => string> = {
  ChatGPT: (slug) => `https://chatgpt.com/c/${slug}`,
  Claude: (slug) => `https://claude.ai/chat/${slug}`,
  Gemini: (slug) => `https://gemini.google.com/app/${slug}`,
};

/** Builds one record in the exact AI Chat Vault backup shape. */
export function makeRecord(n: number, options: RecordOptions = {}): Record<string, unknown> {
  const platform = options.platform ?? (['ChatGPT', 'Claude', 'Gemini'] as const)[n % 3];
  const slug = `chat-${String(n).padStart(4, '0')}`;
  const url = PLATFORM_URLS[platform](slug);
  const savedAt = options.savedAt ?? new Date(Date.UTC(2026, 11, 1, 0, 0, 0) + n * 3_600_000).toISOString();
  const messages = [
    { id: 'm0', role: 'user' as const, content: options.question ?? `Question ${n}: keyword-${String(n).padStart(2, '0')} alpha topic` },
    { id: 'm1', role: 'assistant' as const, content: options.answer ?? `Answer ${n}: details about keyword-${String(n).padStart(2, '0')} alpha.` },
  ];
  if (options.extraMessages) {
    messages.push(...options.extraMessages.map((m, i) => ({ id: m.id ?? `m${i + 2}`, role: m.role, content: m.content })));
  }
  return {
    url,
    platform,
    title: options.title ?? `Conversation ${String(n).padStart(2, '0')}`,
    messages,
    warnings: options.warnings ?? [],
    id: sha256(url),
    createdAt: savedAt,
    savedAt,
    schemaVersion: 1,
    ...(options.tags ? { tags: options.tags } : {}),
  };
}

export function makeBackup(conversations: unknown[], exportedAt = '2026-12-26T00:00:00.000Z') {
  return { format: 'ai-chat-vault', version: 1, exportedAt, conversations };
}

export function writeBackup(dir: string, conversations: unknown[], name = 'AI-Chat-Vault-backup.json'): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(makeBackup(conversations), null, 2));
  return file;
}

export function writeStoredLicense(
  configDir: string,
  overrides: Partial<{
    key: string;
    deviceId: string;
    activationId: string;
    lastValidatedAt: string | null;
    status: 'granted' | 'pending' | 'invalid' | 'expired';
    organizationId: string;
  }> = {},
): string {
  fs.mkdirSync(configDir, { recursive: true });
  const deviceId = overrides.deviceId ?? randomUUID();
  const record = {
    version: 1,
    deviceId,
    key: overrides.key ?? TEST_KEY,
    organizationId: overrides.organizationId ?? TEST_ORG_ID,
    activationId: overrides.activationId ?? randomUUID(),
    status: overrides.status ?? 'granted',
    expiresAt: null,
    lastValidatedAt: overrides.lastValidatedAt === undefined ? new Date().toISOString() : overrides.lastValidatedAt,
    lastSeenAt: new Date().toISOString(),
    label: `AI Chat Vault MCP ${deviceId}`,
  };
  const file = path.join(configDir, 'license.json');
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  return file;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export interface RecordedCall {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface FakePolar {
  calls: RecordedCall[];
  fetchImpl: typeof fetch;
}

type PolarHandler = (action: string, body: Record<string, unknown>, call: RecordedCall) => Response | Promise<Response>;

/** Builds a fetch mock that routes calls by the license API action (activate / validate / deactivate). */
export function fakePolar(handler: PolarHandler): FakePolar {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const headers: Record<string, string> = {};
    new Headers(init?.headers as Record<string, string>).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const call: RecordedCall = { url, body, headers };
    calls.push(call);
    const action = url.split('/').pop() ?? '';
    return handler(action, body, call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

/** Default happy-path Polar mock: activate returns an activation id, validate echoes a granted license. */
export function happyPolar(): FakePolar {
  const activations = new Map<string, { id: string; label: string }>();
  let counter = 0;
  return fakePolar((action, body) => {
    if (action === 'activate') {
      counter += 1;
      const id = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
      activations.set(`${body.key}`, { id, label: String(body.label) });
      return jsonResponse({ id, label: body.label, license_key_id: 'lk-1' });
    }
    if (action === 'validate') {
      const entry = activations.get(`${body.key}`) ?? {
        id: String(body.activation_id),
        label: `AI Chat Vault MCP ${(body.conditions as Record<string, string> | undefined)?.device_id ?? ''}`,
      };
      return jsonResponse({
        key: body.key,
        organization_id: body.organization_id,
        status: 'granted',
        expires_at: null,
        activation: { id: body.activation_id ?? entry.id, label: entry.label },
      });
    }
    if (action === 'deactivate') return new Response(null, { status: 204 });
    return jsonResponse({ error: 'ResourceNotFound' }, 404);
  });
}
