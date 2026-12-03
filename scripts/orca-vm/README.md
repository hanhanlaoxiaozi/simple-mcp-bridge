# Orca Workspace & SSH Host Setup

## 1. Local Orca Workspace (`scripts.setup`)

`orca.yaml` configures `scripts.setup` to run `node ./scripts/orca-vm/setup.mjs`.
When Orca creates a workspace for this repo, it automatically:

1. Verifies Node.js `>= 22`.
2. Installs dependencies with `npm ci`.
3. Runs `npm test` (local mock test suite, no API key required).

To verify locally at any time:

```sh
orca vm env doctor --run-setup --json
```

## 2. Remote Linux SSH Host Recipe (`environmentRecipes: ssh-host`)

`orca.yaml` also defines a minimal SSH recipe (`ssh-host`) that connects Orca to an existing Linux host over SSH without running `orca serve`.

Before using it:

1. **Prepare the Linux host once** (interactive steps you run on the host):
   - Install `git`, `node` (`>= 22`), `npm`, `gh`, `claude`, and `codex`.
   - Configure Git credentials on the host (e.g., `gh auth login && gh auth setup-git` or host SSH keys).
   - Sign in to the coding agents over an interactive SSH session using device auth (for example, `ssh -t <user>@<host> 'codex login --device-auth'` and `ssh -t <user>@<host> 'claude'`).
   - Verify the host key via a trusted channel and record it in your desktop's `known_hosts` (never disable `StrictHostKeyChecking`).
2. **Fill in non-secret host wiring** in `scripts/orca-vm/ssh-host-state.json` (or set `ORCA_SSH_HOST`, `ORCA_SSH_USERNAME`, `ORCA_SSH_PROJECT_ROOT` in your environment):
   - `host`: IP or hostname
   - `username`: SSH login user
   - `projectRoot`: absolute POSIX path on the Linux host (e.g., `/home/ubuntu/simple-mcp-bridge`)
   - Optional: `port` (default `22`), `identityFile`, `identitiesOnly`, `jumpHost` or `proxyCommand` (never both)
3. **Validate with Orca doctors**:
   - Static wiring: `orca vm recipe doctor ssh-host --json`
   - End-to-end SSH sync & contract check: `orca vm recipe doctor ssh-host --provision --json`
   - Inside the remote workspace: `orca vm env doctor --run-setup --json`

> Note: Orca's composer reads `environmentRecipes` from the primary checkout (`main`), so merge the PR into `main` for `Linux SSH Host` to appear in the "Run on" picker.
