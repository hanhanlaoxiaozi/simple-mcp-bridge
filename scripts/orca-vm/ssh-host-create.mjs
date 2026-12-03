#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const statePath = process.env.ORCA_SSH_STATE_PATH || resolve(scriptDir, 'ssh-host-state.json');

function fail(message) {
  console.error(`[ssh-host-create] ${message}`);
  process.exit(1);
}

function readState(filePath) {
  if (!existsSync(filePath)) {
    return {};
  }
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    fail(`Failed to read state file ${filePath}: ${error.message}`);
  }
}

function resolveValue(envNames, state, stateKey, fallback = '') {
  for (const name of envNames) {
    const value = process.env[name];
    if (value !== undefined && value !== '') {
      return value;
    }
  }
  const stateValue = state[stateKey];
  if (stateValue !== undefined && stateValue !== null && stateValue !== '') {
    return String(stateValue);
  }
  return fallback;
}

function resolveBool(envNames, state, stateKey, fallback = false) {
  for (const name of envNames) {
    const value = process.env[name];
    if (value !== undefined && value !== '') {
      return ['1', 'true', 'yes'].includes(value.toLowerCase());
    }
  }
  if (typeof state[stateKey] === 'boolean') {
    return state[stateKey];
  }
  return fallback;
}

function posixQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

const state = readState(statePath);

const label = resolveValue(['ORCA_SSH_LABEL'], state, 'label', 'simple-mcp-bridge-ssh');
const host = resolveValue(['ORCA_SSH_HOST'], state, 'host', '').trim();
const portRaw = resolveValue(['ORCA_SSH_PORT'], state, 'port', '22').trim();
const username = resolveValue(['ORCA_SSH_USERNAME'], state, 'username', '').trim();
const identityFile = resolveValue(['ORCA_SSH_IDENTITY_FILE'], state, 'identityFile', '').trim();
const identitiesOnly = resolveBool(['ORCA_SSH_IDENTITIES_ONLY'], state, 'identitiesOnly', false);
const jumpHost = resolveValue(['ORCA_SSH_JUMP_HOST'], state, 'jumpHost', '').trim();
const proxyCommand = resolveValue(['ORCA_SSH_PROXY_COMMAND'], state, 'proxyCommand', '').trim();
const projectRoot = resolveValue(['ORCA_SSH_PROJECT_ROOT'], state, 'projectRoot', '').trim();
const repoUrl = resolveValue(
  ['ORCA_SSH_REPO_URL', 'ORCA_REPO_URL'],
  state,
  'repoUrl',
  'https://github.com/hanhanchouxiaozi/simple-mcp-bridge.git',
).trim();
const repoRef = resolveValue(['ORCA_SSH_REPO_REF', 'ORCA_REPO_REF'], state, 'repoRef', 'main').trim();

const missing = [];
if (!host) missing.push('host (ORCA_SSH_HOST)');
if (!username) missing.push('username (ORCA_SSH_USERNAME)');
if (!projectRoot) missing.push('projectRoot (ORCA_SSH_PROJECT_ROOT)');
if (missing.length > 0) {
  fail(
    `Missing required SSH host settings: ${missing.join(', ')}. ` +
      `Fill them in ${statePath} or pass the corresponding ORCA_SSH_* environment variables.`,
  );
}

if (!projectRoot.startsWith('/')) {
  fail(`projectRoot must be an absolute POSIX path on the remote Linux host (got "${projectRoot}").`);
}

const port = Number.parseInt(portRaw, 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  fail(`Invalid SSH port "${portRaw}". Expected an integer between 1 and 65535.`);
}

if (jumpHost && proxyCommand) {
  fail('Set jumpHost or proxyCommand, never both.');
}

const sshArgs = ['-p', String(port), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'];
if (identityFile) {
  sshArgs.push('-i', identityFile);
}
if (identitiesOnly) {
  sshArgs.push('-o', 'IdentitiesOnly=yes');
}
if (jumpHost) {
  sshArgs.push('-J', jumpHost);
}
if (proxyCommand) {
  sshArgs.push('-o', `ProxyCommand=${proxyCommand}`);
}

const remoteSyncScript = [
  'set -euo pipefail',
  'export GIT_TERMINAL_PROMPT=0',
  'if [ ! -d "$project_root/.git" ]; then',
  '  mkdir -p "$(dirname "$project_root")"',
  '  git clone "$repo_url" "$project_root"',
  'fi',
  'cd "$project_root"',
  'git fetch origin "$repo_ref"',
  'git checkout -B "$repo_ref" FETCH_HEAD',
].join('\n');

const remoteCommand =
  `project_root=${posixQuote(projectRoot)} ` +
  `repo_url=${posixQuote(repoUrl)} ` +
  `repo_ref=${posixQuote(repoRef)} ` +
  `bash -lc ${posixQuote(remoteSyncScript)}`;

const sshTarget = `${username}@${host}`;
console.error(`[ssh-host-create] Syncing ${repoUrl} (${repoRef}) on ${sshTarget}:${port} -> ${projectRoot}`);

const syncResult = spawnSync('ssh', [...sshArgs, sshTarget, remoteCommand], {
  stdio: ['ignore', 'stderr', 'stderr'],
});

if (syncResult.error) {
  fail(`Failed to run ssh: ${syncResult.error.message}`);
}
if (syncResult.status !== 0) {
  fail(
    `Remote repo sync failed with exit code ${syncResult.status}. ` +
      'Verify host key in known_hosts, key authentication, and Git credentials on the remote host.',
  );
}

const target = {
  label,
  host,
  port,
  username,
};
if (identityFile) target.identityFile = identityFile;
if (identitiesOnly) target.identitiesOnly = true;
if (jumpHost) target.jumpHost = jumpHost;
if (proxyCommand) target.proxyCommand = proxyCommand;

const result = {
  schemaVersion: 1,
  connection: {
    type: 'ssh',
    projectRoot,
    target,
  },
};

process.stdout.write(`${JSON.stringify(result)}\n`);
