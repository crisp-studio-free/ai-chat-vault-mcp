import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  POLAR_API_BASE,
  POLAR_API_VERSION,
  POLAR_CHECKOUT_URL,
  POLAR_ORGANIZATION_ID,
} from './version.js';

/**
 * License handling for AI Chat Vault MCP.
 *
 * Pro / Lifetime keys are sold by Polar (one-time $19) and validated against Polar's public
 * license-key API — the same activate -> validate flow the Crisp Studio VS Code extensions use.
 * Keys look like CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA (prefix + uppercase UUID4).
 */

export const KEY_PATTERN = /^CSMV-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
export const REVALIDATE_HOURS = 24;
export const GRACE_DAYS = 7;
export const ACTIVATION_LABEL_PREFIX = 'AI Chat Vault MCP ';

/** Free tier works on the latest 20 conversations. */
export const FREE_RECENT_LIMIT = 20;
export const FREE_LIST_LIMIT = 20;
export const PRO_LIST_LIMIT = 100;
export const MAX_SEARCH_LIMIT = 50;

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DAY = 86_400_000;
const CLOCK_TOLERANCE = 5 * 60_000;
const FAILURE_CACHE_MS = 5 * 60_000;

export type StoredLicenseStatus = 'granted' | 'pending' | 'invalid' | 'expired';

export interface StoredLicense {
  version: 1;
  deviceId: string;
  key?: string;
  organizationId?: string;
  activationId?: string;
  status?: StoredLicenseStatus;
  expiresAt?: string | null;
  lastValidatedAt?: string | null;
  lastSeenAt?: string;
  label?: string;
}

export type EntitlementStatus = 'active' | 'grace' | 'free' | 'invalid' | 'expired' | 'clock' | 'offline';

export interface Entitlement {
  tier: 'free' | 'pro';
  isPro: boolean;
  status: EntitlementStatus;
  reason: string | null;
  hasLicense: boolean;
  mode: 'polar' | 'none';
  lastValidatedAt: string | null;
  graceUntil: string | null;
  checkoutUrl: string;
}

export interface ActivateResult {
  ok: boolean;
  code?: 'format' | 'rejected' | 'network' | 'expired' | 'invalid_response' | 'storage' | 'not_configured';
  message?: string;
  entitlement?: Entitlement;
  maskedKey?: string;
}

export class PolarError extends Error {
  readonly kind: 'transient' | 'rejected' | 'invalid' | 'expired';
  readonly status?: number;
  constructor(kind: 'transient' | 'rejected' | 'invalid' | 'expired', status?: number) {
    super(`Polar license request failed (${kind}${status ? ` ${status}` : ''})`);
    this.name = 'PolarError';
    this.kind = kind;
    this.status = status;
  }
}

export class LicenseStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LicenseStorageError';
  }
}

export interface LicenseOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  organizationId?: string;
  checkoutUrl?: string;
  apiBase?: string;
  apiVersion?: string;
  offline?: boolean;
  uuid?: () => string;
  revalidateHours?: number;
  graceDays?: number;
  requestTimeoutMs?: number;
}

export function normalizeLicenseKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function maskLicenseKey(key: string): string {
  const normalized = normalizeLicenseKey(key);
  if (normalized.length <= 8) return '••••';
  return `${normalized.slice(0, 4)}-••••-••••-••••-${normalized.slice(-4)}`;
}

export function activationLabel(deviceId: string): string {
  return `${ACTIVATION_LABEL_PREFIX}${deviceId}`;
}

const MESSAGES = {
  format:
    'That does not look like an AI Chat Vault MCP license key. Keys look like CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA (CSMV- followed by a UUID) and are shown on your Polar receipt and in the Polar customer portal.',
  rejected:
    'Polar rejected this license key — it may be mistyped, refunded, or already activated on the maximum number (5) of devices. Check the key on your Polar receipt, or deactivate an old device in the Polar customer portal and try again.',
  expired: 'This license key has expired according to Polar.',
  network:
    'Could not reach the Polar license server. Check your internet connection and try again. A license that was validated before keeps working offline for up to 7 days.',
  invalidResponse: 'The Polar license server returned an unexpected response. Try again later.',
  notConfigured: 'This build is not connected to a Polar store. Use a release build of AI Chat Vault MCP.',
  storage: 'Could not save the license to disk. Check that your home folder is writable and try again.',
} as const;

export { MESSAGES as LICENSE_MESSAGES };

export class LicenseManager {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly configDir: string;
  readonly storePath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly org: string;
  private readonly checkoutUrl: string;
  private readonly apiBase: string;
  private readonly apiVersion: string;
  private readonly offline: boolean;
  private readonly uuid: () => string;
  private readonly revalidateHours: number;
  private readonly graceDays: number;
  private readonly requestTimeoutMs: number;
  private readonly failures = new Map<string, { until: number; reason: string }>();

  constructor(options: LicenseOptions = {}) {
    const env = options.env ?? process.env;
    this.env = env;
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as typeof fetch);
    this.configDir =
      options.configDir ?? (env.AI_CHAT_VAULT_MCP_HOME?.trim() || path.join(os.homedir(), '.ai-chat-vault-mcp'));
    this.storePath = path.join(this.configDir, 'license.json');
    this.org = options.organizationId ?? POLAR_ORGANIZATION_ID;
    this.checkoutUrl = options.checkoutUrl ?? POLAR_CHECKOUT_URL;
    this.apiBase = options.apiBase ?? POLAR_API_BASE;
    this.apiVersion = options.apiVersion ?? POLAR_API_VERSION;
    this.offline = options.offline ?? env.AI_CHAT_VAULT_MCP_OFFLINE === '1';
    this.uuid = options.uuid ?? (() => globalThis.crypto.randomUUID());
    this.revalidateHours = options.revalidateHours ?? REVALIDATE_HOURS;
    this.graceDays = options.graceDays ?? GRACE_DAYS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  configured(): boolean {
    return UUID_RE.test(this.org) && /^https:\/\/buy\.polar\.sh\/polar_cl_[A-Za-z0-9]+$/.test(this.checkoutUrl);
  }

  private envKey(): string {
    return normalizeLicenseKey(this.env.AI_CHAT_VAULT_LICENSE_KEY ?? this.env.AI_CHAT_VAULT_MCP_LICENSE_KEY ?? '');
  }

  readStored(): StoredLicense | null {
    try {
      const text = fs.readFileSync(this.storePath, 'utf8');
      const data = JSON.parse(text) as Partial<StoredLicense> | null;
      if (!data || typeof data !== 'object') return null;
      if (typeof data.deviceId !== 'string' || !UUID_RE.test(data.deviceId)) return null;
      return { ...data, version: 1, deviceId: data.deviceId } as StoredLicense;
    } catch {
      return null;
    }
  }

  private writeStored(record: StoredLicense): void {
    try {
      fs.mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
      const tmp = path.join(this.configDir, `license.json.tmp-${process.pid}`);
      fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, this.storePath);
      try {
        fs.chmodSync(this.storePath, 0o600);
      } catch {
        /* best effort on platforms without chmod */
      }
    } catch (error) {
      throw new LicenseStorageError(`${MESSAGES.storage} (${(error as Error).message})`);
    }
  }

  private tryWrite(record: StoredLicense): void {
    try {
      this.writeStored(record);
    } catch {
      /* keep the in-memory entitlement; the next successful check retries the write */
    }
  }

  private clearLicenseState(deviceId: string): void {
    this.writeStored({ version: 1, deviceId });
  }

  private async request(action: 'activate' | 'validate' | 'deactivate', body: unknown): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.apiBase + action, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Polar-Version': this.apiVersion },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch {
        throw new PolarError('transient');
      }
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500) throw new PolarError('transient', response.status);
        // Never expose raw Polar responses, keys or customer objects.
        throw new PolarError('rejected', response.status);
      }
      if (action === 'deactivate') return null; // 204 No Content
      try {
        return await response.json();
      } catch {
        throw new PolarError('invalid');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private checkLicense(
    license: unknown,
    key: string,
    activationId: string,
    deviceId: string,
  ): { expiresAt: string | null } {
    const data = license as Record<string, unknown> | null;
    const activation = data?.activation as Record<string, unknown> | undefined;
    if (
      !data ||
      data.key !== key ||
      data.organization_id !== this.org ||
      data.status !== 'granted' ||
      activation?.id !== activationId
    ) {
      throw new PolarError('rejected');
    }
    if (activation?.label !== undefined && activation.label !== activationLabel(deviceId)) {
      throw new PolarError('rejected');
    }
    const expiresAt = data.expires_at ?? null;
    if (expiresAt !== null) {
      const expiry = Date.parse(String(expiresAt));
      if (!Number.isFinite(expiry) || expiry <= this.now()) throw new PolarError('expired');
    }
    return { expiresAt: expiresAt === null ? null : String(expiresAt) };
  }

  private proView(
    status: 'active' | 'grace',
    reason: string | null,
    record: StoredLicense | null,
    lastMs: number,
  ): Entitlement {
    return {
      tier: 'pro',
      isPro: true,
      status,
      reason,
      hasLicense: true,
      mode: 'polar',
      lastValidatedAt: record?.lastValidatedAt ?? null,
      graceUntil: new Date(lastMs + this.graceDays * DAY).toISOString(),
      checkoutUrl: this.checkoutUrl,
    };
  }

  private freeView(
    reason: string,
    options: { hasLicense: boolean; record?: StoredLicense | null; lastMs?: number },
  ): Entitlement {
    const record = options.record ?? null;
    const lastMs = options.lastMs ?? (record?.lastValidatedAt ? Date.parse(record.lastValidatedAt) : NaN);
    let status: EntitlementStatus = 'free';
    if (reason === 'invalid_key_format' || reason === 'rejected') status = 'invalid';
    else if (reason === 'expired') status = 'expired';
    else if (reason === 'clock_rollback') status = 'clock';
    else if (
      reason === 'network' ||
      reason === 'grace_expired' ||
      reason === 'offline_no_activation' ||
      reason === 'offline_mode'
    ) {
      status = 'offline';
    }
    return {
      tier: 'free',
      isPro: false,
      status,
      reason,
      hasLicense: options.hasLicense,
      mode: options.hasLicense ? 'polar' : 'none',
      lastValidatedAt: record?.lastValidatedAt ?? null,
      graceUntil: Number.isFinite(lastMs) ? new Date(lastMs + this.graceDays * DAY).toISOString() : null,
      checkoutUrl: this.checkoutUrl,
    };
  }

  private async activateOnPolar(key: string, stored: StoredLicense | null): Promise<StoredLicense> {
    const now = this.now();
    const storedKey = normalizeLicenseKey(stored?.key ?? '');
    const deviceId = stored && UUID_RE.test(stored.deviceId) ? stored.deviceId : this.uuid();
    let activationId: string | undefined;
    if (
      stored &&
      storedKey === key &&
      stored.organizationId === this.org &&
      typeof stored.activationId === 'string' &&
      UUID_RE.test(stored.activationId) &&
      (stored.status === 'granted' || stored.status === 'pending')
    ) {
      // Re-validating an existing activation must not consume another device slot.
      activationId = stored.activationId;
    }
    if (!activationId) {
      const activation = await this.request('activate', {
        key,
        organization_id: this.org,
        label: activationLabel(deviceId),
        conditions: { device_id: deviceId },
      });
      const id = (activation as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !UUID_RE.test(id)) throw new PolarError('invalid');
      activationId = id;
      // Save the allocation immediately for recovery, but do not unlock until validate succeeds.
      this.tryWrite({
        version: 1,
        deviceId,
        key,
        organizationId: this.org,
        activationId,
        status: 'pending',
        expiresAt: null,
        lastValidatedAt: null,
        lastSeenAt: new Date(now).toISOString(),
        label: activationLabel(deviceId),
      });
    }
    const license = await this.request('validate', {
      key,
      organization_id: this.org,
      activation_id: activationId,
      conditions: { device_id: deviceId },
    });
    const checked = this.checkLicense(license, key, activationId, deviceId);
    const record: StoredLicense = {
      version: 1,
      deviceId,
      key,
      organizationId: this.org,
      activationId,
      status: 'granted',
      expiresAt: checked.expiresAt,
      lastValidatedAt: new Date(this.now()).toISOString(),
      lastSeenAt: new Date(this.now()).toISOString(),
      label: activationLabel(deviceId),
    };
    this.writeStored(record);
    return record;
  }

  async getEntitlement({ force = false }: { force?: boolean } = {}): Promise<Entitlement> {
    const now = this.now();
    const stored = this.readStored();
    const envKey = this.envKey();
    const storedKey = normalizeLicenseKey(stored?.key ?? '');
    const key = envKey || storedKey;

    if (!key) return this.freeView('no_license', { hasLicense: false });
    if (!KEY_PATTERN.test(key)) return this.freeView('invalid_key_format', { hasLicense: true, record: stored });
    if (!this.configured()) return this.freeView('not_configured', { hasLicense: true, record: stored });

    const usableStored =
      stored !== null &&
      storedKey === key &&
      stored.organizationId === this.org &&
      stored.status === 'granted' &&
      UUID_RE.test(stored.activationId ?? '') &&
      UUID_RE.test(stored.deviceId) &&
      typeof stored.lastValidatedAt === 'string' &&
      Number.isFinite(Date.parse(stored.lastValidatedAt));

    if (usableStored && stored) {
      const lastMs = Date.parse(stored.lastValidatedAt as string);
      const withinGrace = now - lastMs <= this.graceDays * DAY;
      if (now < lastMs - CLOCK_TOLERANCE) {
        return this.freeView('clock_rollback', { hasLicense: true, record: stored, lastMs });
      }
      if (!force && now - lastMs < this.revalidateHours * 3_600_000) {
        return this.proView('active', null, stored, lastMs);
      }
      if (this.offline) {
        return withinGrace
          ? this.proView('grace', 'offline_mode', stored, lastMs)
          : this.freeView('grace_expired', { hasLicense: true, record: stored, lastMs });
      }
      try {
        const license = await this.request('validate', {
          key,
          organization_id: this.org,
          activation_id: stored.activationId,
          conditions: { device_id: stored.deviceId },
        });
        const checked = this.checkLicense(license, key, stored.activationId as string, stored.deviceId);
        const updated: StoredLicense = {
          ...stored,
          status: 'granted',
          expiresAt: checked.expiresAt,
          lastValidatedAt: new Date(this.now()).toISOString(),
          lastSeenAt: new Date(this.now()).toISOString(),
        };
        this.tryWrite(updated);
        return this.proView('active', null, updated, Date.parse(updated.lastValidatedAt as string));
      } catch (error) {
        const kind = error instanceof PolarError ? error.kind : 'invalid';
        if (kind === 'transient') {
          if (withinGrace) return this.proView('grace', 'network', stored, lastMs);
          return this.freeView('network', { hasLicense: true, record: stored, lastMs });
        }
        const denied: StoredLicense = {
          ...stored,
          status: kind === 'expired' ? 'expired' : 'invalid',
          lastValidatedAt: null,
        };
        this.tryWrite(denied);
        return this.freeView(kind === 'expired' ? 'expired' : 'rejected', { hasLicense: true, record: denied, lastMs });
      }
    }

    // No usable stored record for this key.
    if (stored && storedKey === key && (stored.status === 'invalid' || stored.status === 'expired')) {
      return this.freeView(stored.status === 'expired' ? 'expired' : 'rejected', {
        hasLicense: true,
        record: stored,
      });
    }
    if (this.offline) return this.freeView('offline_no_activation', { hasLicense: true, record: stored });

    const failure = this.failures.get(key);
    if (failure && !force && now < failure.until) {
      return this.freeView(failure.reason, { hasLicense: true, record: stored });
    }

    try {
      const record = await this.activateOnPolar(key, stored);
      this.failures.delete(key);
      return this.proView('active', null, record, Date.parse(record.lastValidatedAt as string));
    } catch (error) {
      let reason = 'rejected';
      if (error instanceof PolarError) {
        if (error.kind === 'transient') reason = 'network';
        else if (error.kind === 'expired') reason = 'expired';
      } else if (error instanceof LicenseStorageError) {
        reason = 'storage';
      }
      this.failures.set(key, { until: now + FAILURE_CACHE_MS, reason });
      return this.freeView(reason, { hasLicense: true, record: stored });
    }
  }

  /** Activates (or re-validates) a license key and stores the result in ~/.ai-chat-vault-mcp/license.json. */
  async activate(rawKey: string): Promise<ActivateResult> {
    const key = normalizeLicenseKey(rawKey);
    if (!KEY_PATTERN.test(key)) return { ok: false, code: 'format', message: MESSAGES.format };
    if (!this.configured()) return { ok: false, code: 'not_configured', message: MESSAGES.notConfigured };
    const stored = this.readStored();
    try {
      const record = await this.activateOnPolar(key, stored);
      this.failures.delete(key);
      return {
        ok: true,
        entitlement: this.proView('active', null, record, Date.parse(record.lastValidatedAt as string)),
        maskedKey: maskLicenseKey(key),
      };
    } catch (error) {
      if (error instanceof PolarError) {
        if (error.kind === 'transient') return { ok: false, code: 'network', message: MESSAGES.network };
        if (error.kind === 'expired') return { ok: false, code: 'expired', message: MESSAGES.expired };
        if (error.kind === 'rejected') return { ok: false, code: 'rejected', message: MESSAGES.rejected };
        return { ok: false, code: 'invalid_response', message: MESSAGES.invalidResponse };
      }
      if (error instanceof LicenseStorageError) return { ok: false, code: 'storage', message: error.message };
      return { ok: false, code: 'invalid_response', message: MESSAGES.invalidResponse };
    }
  }

  /** Releases this device's activation on Polar and removes the stored license. */
  async deactivate(): Promise<{ ok: boolean; message: string }> {
    const stored = this.readStored();
    if (!stored || !stored.key) {
      return { ok: true, message: 'No activated license is stored on this machine.' };
    }
    if (!stored.activationId || !stored.organizationId || !UUID_RE.test(stored.activationId)) {
      this.clearLicenseState(stored.deviceId);
      return { ok: true, message: 'Removed the local license record (no Polar activation was stored).' };
    }
    try {
      await this.request('deactivate', {
        key: stored.key,
        organization_id: stored.organizationId,
        activation_id: stored.activationId,
      });
    } catch (error) {
      if (error instanceof PolarError && error.kind === 'transient') {
        return { ok: false, message: MESSAGES.network };
      }
      return {
        ok: false,
        message:
          'Polar did not accept the deactivation for this activation (it may already be deactivated). Local license state was kept; try again or manage activations in the Polar customer portal.',
      };
    }
    this.clearLicenseState(stored.deviceId);
    const envNote = this.envKey()
      ? ' Note: AI_CHAT_VAULT_LICENSE_KEY is still set in your environment, so the server will try to activate it again.'
      : '';
    return { ok: true, message: `Released this device's activation (${stored.activationId}).${envNote}` };
  }
}
