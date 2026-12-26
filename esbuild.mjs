import { build } from 'esbuild';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const testMode = process.argv.includes('--tests');

if (testMode) {
  rmSync('.test-dist', { recursive: true, force: true });
  const entries = readdirSync('test')
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => join('test', name));
  await build({
    entryPoints: entries,
    outdir: '.test-dist',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
  });
  console.log(`built ${entries.length} test files into .test-dist/`);
} else {
  await build({
    entryPoints: ['src/server.ts'],
    outfile: 'dist/server.mjs',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    legalComments: 'none',
    banner: { js: '#!/usr/bin/env node' },
    logLevel: 'warning',
  });
  console.log('built src/server.ts into dist/server.mjs');
}
