# Compatibility and Recovery

## Standalone Desktop Agent Scope

This patch targets the **standalone Electron desktop agent** (`Resources/app.asar` with a `dist/main.js` entry point and `dist/preload.js`). The installer preserves the installed application's runtime and adds custom-model modules under `dist/modelPatch`. It validates three integration hooks before changing files: desktop startup, language-server endpoint arguments, and the preload addon. An unfamiliar runtime fails preflight with `UNSUPPORTED_RUNTIME`.

Unpacked IDE `Resources/app/out` layouts or archived `out/main.js` layouts are rejected with `NOT_SUPPORTED` before modifying application files.

| Installation | Behavior |
| --- | --- |
| Standalone Electron `app.asar`, entry `dist/main.js` | Validated runtime hooks; vendor APIs, certificate handling, WSL integration, updater, and window code are retained |
| Standalone Windows app connected to WSL | Vendor WSL behavior is retained; custom-model proxy routing applies only to local sessions |
| Unpacked or archived IDE (`out/main.js` / `app/out`) | Unsupported; refused without modifying files |
| Missing or unrecognized application layout | Explicit error; no files changed |

Deployment preserves the vendor preload (including every exposed bridge), IPC handlers, WSL and host-bridge integration, certificate policy, updater, and window settings. The custom UI (`src/customPreload.ts`) is injected in its own scope, proxy startup and endpoint hooks are inserted only at validated hooks, and Antigravity 2.33.0's `--remote-debugging-port=0` switch is restored at startup (`src/desktop.ts`) when absent so optional CDP tooling can attach cleanly.

## Install, Check, and Restore

Use Node.js **22.12.0 or newer**, then:

```sh
npm ci --ignore-scripts
npm run build
node scripts/deploy.mjs --check
```

Quit the standalone app and its language server before deployment. All platform wrappers accept the same arguments:

```powershell
# Windows
.\deploy.ps1 --check --patch-language-server
.\deploy.ps1 --patch-language-server
```

```sh
# macOS standalone desktop agent
bash deploy.sh --check --resources "/Applications/Antigravity.app"
bash deploy.sh --resources "/Applications/Antigravity.app"

# Linux
bash deploy_linux.sh --check --resources /opt/antigravity/resources
bash deploy_linux.sh --resources /opt/antigravity/resources
```

`--resources` accepts a `Resources` directory, an installation root, or a macOS `.app` bundle. `--check` performs preflight without modifying files. Reopen the application manually after deployment.

The installer records patch state in `Resources/.antigravity-model-patch/state.json` and stores version/fingerprint-specific original backups externally under `~/.gemini/antigravity/patch-backups` (or `--backup-dir` / `ANTIGRAVITY_PATCH_BACKUP_DIR`, and `<data-dir>/patch-backups` when `--data-dir` is passed to `update-preflight.mjs`) using compact per-installation folder names so official updates do not hit Windows `MAX_PATH` limits. Existing legacy backups under `Resources/.antigravity-model-patch/backups` are still recognized for recovery and migrated cleanly on restore or redeploy. To undo the deployment:

```sh
node scripts/deploy.mjs --restore --resources "/path/to/Resources"
```

Restore refuses to overwrite application files that changed after deployment (such as after an upstream update). On macOS, patching a `.app` bundle in place invalidates its code signature; copy the `.app` bundle to a separate location and re-sign it ad hoc if you want to keep the signed official bundle untouched.

## Windows Update Preflight

Before applying an official Windows Antigravity update, inspect or prepare the managed installation:

```powershell
node scripts/update-preflight.mjs check --resources "C:\path\to\Antigravity\resources" --json
node scripts/update-preflight.mjs prepare --resources "C:\path\to\Antigravity\resources"
```

If using a custom data directory, add `--data-dir "C:\path\to\data-dir"`. Preparation restores only verified managed changes, stops any live app/language-server blockers from running unguarded, and preserves `hermes_models.yaml`, `.env`, and `custom_model_identities.json`.

## Optional Windows Language-Server Endpoint Patch

Some standalone Windows builds bypass the configurable API server for model-list requests. An explicit equal-length endpoint patch is available:

```powershell
.\deploy.ps1 --check --patch-language-server
.\deploy.ps1 --patch-language-server
```

This option updates `resources/bin/language_server.exe` transactionally alongside backup/rollback and requires local proxy port **50999**. Normal unpatched operation retains dynamic-port fallback.

## Local Proxy Trust Boundary & Security

- The local proxy binds exclusively to loopback (`127.0.0.1`) and validates `Host` and browser `Origin` headers before routing.
- `GetAvailableModels` forwarding accepts only the active local language-server port and known model-list RPC paths.
- API keys remain exclusively in `~/.gemini/antigravity/.env`, are masked in IPC/UI responses (`maskSecret`), and are stripped from discovery caches and error logs.
- HTTP `400/422` payload debug dumps are opt-in only (`ANTIGRAVITY_DEBUG_400_DUMP=1`) and are skipped during automated tests and automatic effort-downgrade retries.
- Only the verified JS allowlist in `scripts/deploy.mjs` (`REQUIRED_BUILD_FILES`) is deployed into `Resources/app.asar`.
