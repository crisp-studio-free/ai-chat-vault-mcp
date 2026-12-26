import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ACTIVATION_LABEL_PREFIX,
  GRACE_DAYS,
  KEY_PATTERN,
  LicenseManager,
  activationLabel,
  maskLicenseKey,
  normalizeLicenseKey,
  type LicenseOptions,
} from '../src/license.js';
import {
  TEST_CHECKOUT_URL,
  TEST_KEY,
  TEST_ORG_ID,
  fakePolar,
  happyPolar,
  jsonResponse,
  tempDir,
  writeStoredLicense,
} from './helpers.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-26T12:00:00.000Z');

function manager(overrides: LicenseOptions = {}): LicenseManager {
  const configDir = overrides.configDir ?? tempDir('acv-lic-');
  return new LicenseManager({
    configDir,
    env: {},
    organizationId: TEST_ORG_ID,
    checkoutUrl: TEST_CHECKOUT_URL,
    now: () => NOW,
    ...overrides,
  });
}

test('license key format, normalization and masking', () => {
  assert.equal(normalizeLicenseKey('  csmv-1c285b2d-6ce6-4bc7-b8be-adb6a7e304da '), TEST_KEY);
  assert.equal(normalizeLicenseKey('CSMV-1C28 5B2D-6CE6-4BC7-B8BE-ADB6A7E304DA'), TEST_KEY);
  assert.ok(KEY_PATTERN.test(TEST_KEY));
  assert.ok(!KEY_PATTERN.test('CSJS-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA'));
  assert.ok(!KEY_PATTERN.test('CSMV-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA-EXTRA'));
  assert.ok(!KEY_PATTERN.test('CSMV-1c285b2d-6ce6-4bc7-b8be-adb6a7e304da'));
  assert.ok(!KEY_PATTERN.test(''));
  assert.equal(maskLicenseKey(TEST_KEY), 'CSMV-••••-••••-••••-04DA');
  assert.equal(activationLabel('abc'), `${ACTIVATION_LABEL_PREFIX}abc`);
});

test('no license key: free tier with the checkout link', async () => {
  const license = manager();
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.isPro, false);
  assert.equal(ent.status, 'free');
  assert.equal(ent.reason, 'no_license');
  assert.equal(ent.hasLicense, false);
  assert.equal(ent.checkoutUrl, TEST_CHECKOUT_URL);
});

test('a malformed key in the environment never unlocks Pro and makes no request', async () => {
  const polar = happyPolar();
  const license = manager({ env: { AI_CHAT_VAULT_LICENSE_KEY: 'CSJS-11111111-2222-4333-8444-555555555555' }, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.isPro, false);
  assert.equal(ent.status, 'invalid');
  assert.equal(ent.reason, 'invalid_key_format');
  assert.equal(ent.hasLicense, true);
  assert.equal(polar.calls.length, 0);
});

test('an environment key activates on first use (activate → validate) and is cached locally', async () => {
  const polar = happyPolar();
  const configDir = tempDir('acv-lic-');
  const license = manager({ configDir, env: { AI_CHAT_VAULT_LICENSE_KEY: TEST_KEY.toLowerCase() }, fetchImpl: polar.fetchImpl });

  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'pro');
  assert.equal(ent.isPro, true);
  assert.equal(ent.status, 'active');
  assert.equal(ent.mode, 'polar');

  assert.equal(polar.calls.length, 2);
  const [activate, validate] = polar.calls;
  assert.ok(activate.url.endsWith('/v1/customer-portal/license-keys/activate'));
  assert.ok(validate.url.endsWith('/v1/customer-portal/license-keys/validate'));
  assert.equal(activate.headers['content-type'], 'application/json');
  assert.equal(activate.headers['polar-version'], '2026-10');

  const deviceId = activate.body.conditions && (activate.body.conditions as Record<string, string>).device_id;
  assert.match(String(deviceId), /^[0-9a-f-]{36}$/);
  assert.equal(activate.body.key, TEST_KEY);
  assert.equal(activate.body.organization_id, TEST_ORG_ID);
  assert.equal(activate.body.label, `AI Chat Vault MCP ${deviceId}`);

  assert.equal(validate.body.key, TEST_KEY);
  assert.equal(validate.body.organization_id, TEST_ORG_ID);
  assert.equal(validate.body.activation_id, '00000000-0000-4000-8000-000000000001');
  assert.deepEqual(validate.body.conditions, { device_id: deviceId });

  const storedFile = path.join(configDir, 'license.json');
  const stored = JSON.parse(fs.readFileSync(storedFile, 'utf8'));
  assert.equal(stored.key, TEST_KEY);
  assert.equal(stored.status, 'granted');
  assert.equal(stored.deviceId, deviceId);
  assert.equal(stored.activationId, validate.body.activation_id);
  assert.equal(stored.lastValidatedAt, new Date(NOW).toISOString());
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(storedFile).mode & 0o777, 0o600);
  }

  // A second call inside the 24h window is served from the cache — no network.
  const again = await license.getEntitlement();
  assert.equal(again.tier, 'pro');
  assert.equal(polar.calls.length, 2);
});

test('a stored, freshly validated license is Pro without any network call', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir, { lastValidatedAt: new Date(NOW - 3_600_000).toISOString() });
  const polar = happyPolar();
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'pro');
  assert.equal(ent.status, 'active');
  assert.equal(polar.calls.length, 0);
});

test('a stale license revalidates with the existing activation (no new device slot)', async () => {
  const configDir = tempDir('acv-lic-');
  const activationId = '11111111-1111-4111-8111-111111111111';
  writeStoredLicense(configDir, {
    activationId,
    lastValidatedAt: new Date(NOW - 30 * 3_600_000).toISOString(),
  });
  const polar = happyPolar();
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'pro');
  assert.equal(ent.status, 'active');
  assert.equal(polar.calls.length, 1);
  assert.ok(polar.calls[0].url.endsWith('/validate'));
  assert.equal(polar.calls[0].body.activation_id, activationId);
  const stored = JSON.parse(fs.readFileSync(path.join(configDir, 'license.json'), 'utf8'));
  assert.equal(stored.lastValidatedAt, new Date(NOW).toISOString());
});

test('transient Polar errors inside the 7-day grace keep Pro active', async () => {
  const configDir = tempDir('acv-lic-');
  const lastValidatedAt = new Date(NOW - 2 * DAY).toISOString();
  writeStoredLicense(configDir, { lastValidatedAt });
  const polar = fakePolar(() => jsonResponse({ detail: 'server error' }, 503));
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'pro');
  assert.equal(ent.status, 'grace');
  assert.equal(ent.reason, 'network');
  assert.equal(ent.lastValidatedAt, lastValidatedAt);
  assert.equal(ent.graceUntil, new Date(Date.parse(lastValidatedAt) + GRACE_DAYS * DAY).toISOString());
  const stored = JSON.parse(fs.readFileSync(path.join(configDir, 'license.json'), 'utf8'));
  assert.equal(stored.lastValidatedAt, lastValidatedAt, 'failed validation must not extend the grace anchor');
});

test('a network failure (fetch rejects) inside grace also stays Pro', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir, { lastValidatedAt: new Date(NOW - 1 * DAY).toISOString() });
  const rejectingFetch = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  const license = manager({ configDir, fetchImpl: rejectingFetch });
  const ent = await license.getEntitlement({ force: true });
  assert.equal(ent.tier, 'pro');
  assert.equal(ent.status, 'grace');
});

test('after the 7-day grace, network failure drops to Free', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir, { lastValidatedAt: new Date(NOW - (GRACE_DAYS + 1) * DAY).toISOString() });
  const polar = fakePolar(() => jsonResponse({ detail: 'server error' }, 500));
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.isPro, false);
  assert.equal(ent.status, 'offline');
  assert.equal(ent.reason, 'network');
  assert.equal(ent.hasLicense, true);
});

test('a rejected key (404) marks the stored license invalid and stops retrying', async () => {
  const configDir = tempDir('acv-lic-');
  const lastValidatedAt = new Date(NOW - 2 * DAY).toISOString();
  writeStoredLicense(configDir, { lastValidatedAt });
  const polar = fakePolar(() => jsonResponse({ error: 'ResourceNotFound' }, 404));
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.status, 'invalid');
  assert.equal(ent.reason, 'rejected');
  const stored = JSON.parse(fs.readFileSync(path.join(configDir, 'license.json'), 'utf8'));
  assert.equal(stored.status, 'invalid');
  assert.equal(stored.lastValidatedAt, null);
  // Next call: no further Polar requests.
  await license.getEntitlement();
  assert.equal(polar.calls.length, 1);
});

test('an expired license from Polar is reported as expired', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir, { lastValidatedAt: new Date(NOW - 2 * DAY).toISOString() });
  const polar = fakePolar((action, body) => {
    if (action === 'validate') {
      return jsonResponse({
        key: body.key,
        organization_id: body.organization_id,
        status: 'granted',
        expires_at: '2026-01-01T00:00:00.000Z',
        activation: { id: body.activation_id, label: `AI Chat Vault MCP ${(body.conditions as Record<string, string>).device_id}` },
      });
    }
    return jsonResponse({}, 404);
  });
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.status, 'expired');
  assert.equal(ent.reason, 'expired');
});

test('a validate response with a foreign activation label is rejected', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir, { lastValidatedAt: new Date(NOW - 2 * DAY).toISOString() });
  const polar = fakePolar((_action, body) =>
    jsonResponse({
      key: body.key,
      organization_id: body.organization_id,
      status: 'granted',
      expires_at: null,
      activation: { id: body.activation_id, label: 'someone else device' },
    }),
  );
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.reason, 'rejected');
});

test('a clock rolled back behind the last validation is not trusted', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir, { lastValidatedAt: new Date(NOW + 3_600_000).toISOString() });
  const license = manager({ configDir, fetchImpl: happyPolar().fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.status, 'clock');
  assert.equal(ent.reason, 'clock_rollback');
});

test('offline mode never calls the network and honours the cached grace window', async () => {
  const polar = happyPolar();

  const freshDir = tempDir('acv-lic-');
  writeStoredLicense(freshDir, { lastValidatedAt: new Date(NOW - 1000).toISOString() });
  const fresh = manager({ configDir: freshDir, fetchImpl: polar.fetchImpl, offline: true });
  assert.equal((await fresh.getEntitlement()).status, 'active');

  const staleDir = tempDir('acv-lic-');
  writeStoredLicense(staleDir, { lastValidatedAt: new Date(NOW - 3 * DAY).toISOString() });
  const stale = manager({ configDir: staleDir, fetchImpl: polar.fetchImpl, offline: true });
  const grace = await stale.getEntitlement();
  assert.equal(grace.tier, 'pro');
  assert.equal(grace.status, 'grace');
  assert.equal(grace.reason, 'offline_mode');

  const expiredDir = tempDir('acv-lic-');
  writeStoredLicense(expiredDir, { lastValidatedAt: new Date(NOW - 10 * DAY).toISOString() });
  const expired = manager({ configDir: expiredDir, fetchImpl: polar.fetchImpl, offline: true });
  const free = await expired.getEntitlement();
  assert.equal(free.tier, 'free');
  assert.equal(free.reason, 'grace_expired');
  assert.equal(polar.calls.length, 0);
});

test('activate() rejects malformed keys before touching the network', async () => {
  const polar = happyPolar();
  const license = manager({ fetchImpl: polar.fetchImpl });
  const result = await license.activate('not-a-key');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'format');
  assert.match(result.message ?? '', /CSMV-/);
  assert.equal(polar.calls.length, 0);
});

test('activate() reports rejected and network failures clearly', async () => {
  const rejected = manager({ fetchImpl: fakePolar(() => jsonResponse({ error: 'ResourceNotFound' }, 404)).fetchImpl });
  const r1 = await rejected.activate(TEST_KEY);
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'rejected');
  assert.match(r1.message ?? '', /5/);

  const network = manager({
    fetchImpl: (async () => {
      throw new Error('offline');
    }) as typeof fetch,
  });
  const r2 = await network.activate(TEST_KEY);
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'network');
  assert.match(r2.message ?? '', /offline for up to 7 days/);

  const unauthorized = manager({ fetchImpl: fakePolar(() => jsonResponse({ error: 'Forbidden' }, 403)).fetchImpl });
  const r3 = await unauthorized.activate(TEST_KEY);
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'rejected');
});

test('activate() success stores the license and returns the Pro entitlement', async () => {
  const polar = happyPolar();
  const configDir = tempDir('acv-lic-');
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const result = await license.activate(TEST_KEY.toLowerCase());
  assert.equal(result.ok, true);
  assert.equal(result.maskedKey, 'CSMV-••••-••••-••••-04DA');
  assert.equal(result.entitlement?.tier, 'pro');
  assert.equal(result.entitlement?.status, 'active');

  const stored = JSON.parse(fs.readFileSync(path.join(configDir, 'license.json'), 'utf8'));
  assert.equal(stored.key, TEST_KEY);
  assert.equal(stored.status, 'granted');
  assert.equal(polar.calls.length, 2);

  // The server started afterwards (no env key) sees the stored license.
  const later = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await later.getEntitlement();
  assert.equal(ent.tier, 'pro');
  assert.equal(polar.calls.length, 2);
});

test('activating the same key again re-validates the existing activation instead of consuming a seat', async () => {
  const configDir = tempDir('acv-lic-');
  const activationId = '22222222-2222-4222-8222-222222222222';
  writeStoredLicense(configDir, { activationId, lastValidatedAt: new Date(NOW - 1 * DAY).toISOString() });
  const polar = happyPolar();
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const result = await license.activate(TEST_KEY);
  assert.equal(result.ok, true);
  assert.equal(polar.calls.length, 1);
  assert.ok(polar.calls[0].url.endsWith('/validate'));
  assert.equal(polar.calls[0].body.activation_id, activationId);
});

test('a pending activation is resumed by validate without a second activate call', async () => {
  const configDir = tempDir('acv-lic-');
  const activationId = '33333333-3333-4333-8333-333333333333';
  writeStoredLicense(configDir, { activationId, status: 'pending', lastValidatedAt: null });
  const polar = happyPolar();
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'pro');
  assert.equal(polar.calls.length, 1);
  assert.ok(polar.calls[0].url.endsWith('/validate'));
  assert.equal(polar.calls[0].body.activation_id, activationId);
});

test('deactivate() releases the Polar activation and clears the stored license but keeps the device id', async () => {
  const configDir = tempDir('acv-lic-');
  const activationId = '44444444-4444-4444-8444-444444444444';
  writeStoredLicense(configDir, { activationId });
  const before = JSON.parse(fs.readFileSync(path.join(configDir, 'license.json'), 'utf8'));
  const polar = happyPolar();
  const license = manager({ configDir, fetchImpl: polar.fetchImpl });

  const result = await license.deactivate();
  assert.equal(result.ok, true);
  assert.equal(polar.calls.length, 1);
  assert.ok(polar.calls[0].url.endsWith('/deactivate'));
  assert.equal(polar.calls[0].body.key, TEST_KEY);
  assert.equal(polar.calls[0].body.organization_id, TEST_ORG_ID);
  assert.equal(polar.calls[0].body.activation_id, activationId);

  const after = JSON.parse(fs.readFileSync(path.join(configDir, 'license.json'), 'utf8'));
  assert.equal(after.deviceId, before.deviceId);
  assert.equal(after.key, undefined);
  assert.equal(after.activationId, undefined);

  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.reason, 'no_license');
});

test('deactivate() keeps the license when Polar is unreachable', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir);
  const license = manager({
    configDir,
    fetchImpl: (async () => {
      throw new Error('offline');
    }) as typeof fetch,
  });
  const result = await license.deactivate();
  assert.equal(result.ok, false);
  const stored = JSON.parse(fs.readFileSync(path.join(configDir, 'license.json'), 'utf8'));
  assert.equal(stored.key, TEST_KEY);
  assert.equal(stored.status, 'granted');
});

test('the environment key takes precedence over a stored license', async () => {
  const configDir = tempDir('acv-lic-');
  writeStoredLicense(configDir, { key: 'CSMV-AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE', lastValidatedAt: new Date(NOW).toISOString() });
  const polar = happyPolar();
  const otherKey = 'CSMV-11111111-2222-4333-8444-555555555555';
  const license = manager({ configDir, env: { AI_CHAT_VAULT_LICENSE_KEY: otherKey }, fetchImpl: polar.fetchImpl });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'pro');
  assert.equal(polar.calls[0].body.key, otherKey);
});

test('failed activations are remembered briefly to avoid hammering Polar', async () => {
  const polar = fakePolar(() => jsonResponse({ error: 'ResourceNotFound' }, 404));
  const license = manager({ env: { AI_CHAT_VAULT_LICENSE_KEY: TEST_KEY }, fetchImpl: polar.fetchImpl });
  const first = await license.getEntitlement();
  assert.equal(first.reason, 'rejected');
  assert.equal(polar.calls.length, 1);
  const second = await license.getEntitlement();
  assert.equal(second.reason, 'rejected');
  assert.equal(polar.calls.length, 1, 'second call within the failure window must not call Polar again');
});

test('an unconfigured build falls back to Free with not_configured', async () => {
  const license = manager({ checkoutUrl: '', env: { AI_CHAT_VAULT_LICENSE_KEY: TEST_KEY } });
  const ent = await license.getEntitlement();
  assert.equal(ent.tier, 'free');
  assert.equal(ent.reason, 'not_configured');
  assert.equal(license.configured(), false);
});

test('a corrupt license.json is ignored instead of crashing', () => {
  const configDir = tempDir('acv-lic-');
  fs.writeFileSync(path.join(configDir, 'license.json'), '{not json');
  const license = manager({ configDir });
  assert.equal(license.readStored(), null);
});
