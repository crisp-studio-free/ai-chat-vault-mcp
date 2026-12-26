import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { readZip } from '../src/zip.js';
import { SAMPLE_DRIVE_ZIP, SAMPLE_OBSIDIAN_ZIP } from './helpers.js';

test('reads the extension’s stored Obsidian export ZIP', () => {
  const entries = readZip(fs.readFileSync(SAMPLE_OBSIDIAN_ZIP));
  const names = entries.map((e) => e.name).sort();
  assert.ok(names.includes('README-Obsidian.txt'));
  assert.ok(names.includes('Obsidian-Vault/2026-12-21 - Python 반복문 정리.md'));
  assert.equal(entries.length, 4);
  const python = entries.find((e) => e.name.endsWith('Python 반복문 정리.md'));
  assert.ok(python);
  const text = python.data.toString('utf8');
  assert.ok(text.startsWith('---\ntitle: "Python 반복문 정리"'));
});

test('reads the extension’s Google Drive backup ZIP and finds the backup JSON inside', () => {
  const entries = readZip(fs.readFileSync(SAMPLE_DRIVE_ZIP));
  const names = entries.map((e) => e.name);
  assert.ok(names.includes('AI-Chat-Vault-backup.json'));
  assert.ok(names.includes('All-Conversations.md'));
  const backup = JSON.parse(entries.find((e) => e.name === 'AI-Chat-Vault-backup.json')!.data.toString('utf8'));
  assert.equal(backup.format, 'ai-chat-vault');
  assert.equal(backup.version, 1);
  assert.equal(backup.conversations.length, 3);
});

test('reads deflate-compressed entries (ZIPs produced by other tools)', () => {
  const name = Buffer.from('folder/note.md', 'utf8');
  const raw = Buffer.from('# Hello\n\ncompressed content\n'.repeat(10), 'utf8');
  const compressed = deflateRawSync(raw);
  const crc = crc32(raw);

  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);

  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  name.copy(central, 46);

  const offset = local.length + compressed.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);

  const zip = Buffer.concat([local, compressed, central, eocd]);
  const entries = readZip(zip);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'folder/note.md');
  assert.deepEqual(entries[0].data, raw);
});

test('rejects files that are not ZIP archives', () => {
  assert.throws(() => readZip(Buffer.from('not a zip')), /too small|Not a ZIP/);
  assert.throws(() => readZip(Buffer.from('x'.repeat(100))), /end of central directory/);
  const broken = fs.readFileSync(SAMPLE_OBSIDIAN_ZIP);
  broken.writeUInt32LE(0x99999999, broken.length - 6);
  assert.throws(() => readZip(broken));
});

test('enforces entry limits', () => {
  assert.throws(() => readZip(fs.readFileSync(SAMPLE_OBSIDIAN_ZIP), { maxEntries: 1 }), /too many entries/);
  assert.throws(() => readZip(fs.readFileSync(SAMPLE_DRIVE_ZIP), { maxEntryBytes: 100 }), /too large/);
});

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
