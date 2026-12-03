#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const major = Number.parseInt(process.versions.node.split('.')[0], 10);

if (Number.isNaN(major) || major < 22) {
  console.error(`Node.js >= 22 is required (found ${process.versions.node}).`);
  process.exit(1);
}

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function runStep(label, args) {
  console.error(`[orca-setup] ${label}`);
  const result = spawnSync(npmCmd, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) {
    console.error(`[orca-setup] Failed to start ${npmCmd}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

runStep('Installing dependencies with npm ci...', ['ci']);
runStep('Running test suite with npm test...', ['test']);
console.error('[orca-setup] Workspace is ready.');
