import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import * as asar from '@electron/asar';
import { deploy, fingerprint, REQUIRED_BUILD_FILES } from '../../scripts/deploy.mjs';
import { classifyUpdateProcesses, inspectUpdateInstallation, listWindowsProcesses, parseUpdateArgs, probeWindowsMutexes, updatePreflight } from '../../scripts/update-preflight.mjs';

vi.setConfig({ testTimeout: 20000 });
const roots: string[] = [];
function put(filename: string, contents: string) { fs.mkdirSync(path.dirname(filename), { recursive: true }); fs.writeFileSync(filename, contents); }
function root() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-update-test-')));
  roots.push(directory); return directory;
}
function ide() {
  const directory = root();
  const resources = path.join(directory, 'Antigravity IDE/resources');
  const app = path.join(resources, 'app');
  put(path.join(app, 'package.json'), JSON.stringify({ main: 'out/main.js', version: '1.107.0' }));
  put(path.join(app, 'product.json'), JSON.stringify({ nameShort: 'Antigravity IDE', applicationName: 'antigravity-ide', ideVersion: '2.5.5', win32MutexName: 'antigravity-fixture' }));
  put(path.join(app, 'out/main.js'), '// unchanged vendor runtime');
  put(path.join(app, 'extensions/antigravity/package.json'), JSON.stringify({ contributes: { configuration: { properties: { 'jetski.cloudCodeUrl': { type: 'string' } } } } }));
  const settings = path.join(directory, 'profile/User/settings.json');
  put(settings, '{\n  "theme": "keep me"\n}\n');
  const executable = path.join(path.dirname(resources), 'Antigravity IDE.exe');
  put(executable, 'fixture executable, never run');
  const dataDirectory = path.join(directory, 'models');
  put(path.join(dataDirectory, 'custom_models.json'), 'saved models and credentials must remain untouched');
  return { root: directory, resources, settings, executable, dataDirectory, platform: 'win32' };
}
async function standalone() {
  const directory = root();
  const source = path.join(directory, 'vendor');
  const resources = path.join(directory, 'Antigravity/resources');
  const dist = path.join(directory, 'build');
  put(path.join(source, 'package.json'), JSON.stringify({ main: 'dist/main.js', version: '2.0.1' }));
  put(path.join(source, 'dist/main.js'), "const electron_1 = require('electron'); electron_1.app.whenReady().then(() => {});\n");
  put(path.join(source, 'dist/preload.js'), "const electron_1 = require('electron'); electron_1.contextBridge.exposeInMainWorld('wsl', { getState: () => electron_1.ipcRenderer.invoke('wsl:get-state') });\n");
  put(path.join(source, 'dist/languageServer.js'), "function startLanguageServer(port, csrf, options = {}) { const { headless, wsl } = options; return new Promise((resolve, reject) => { const args = ['--api_server_url', 'https://generativelanguage.googleapis.com', '--cloud_code_endpoint', 'https://daily-cloudcode-pa.googleapis.com']; resolve({port,args}); }); }\n");
  for (const file of REQUIRED_BUILD_FILES) put(path.join(dist, file), `// fixture ${file}\n`);
  fs.mkdirSync(resources, { recursive: true });
  await asar.createPackage(source, path.join(resources, 'app.asar'));
  const dataDirectory = path.join(directory, 'data');
  put(path.join(dataDirectory, 'custom_models.json'), 'keep credentials');
  return { root: directory, resources, dist, dataDirectory, platform: 'win32' };
}
const quiet = () => ({
  listProcesses: vi.fn(async () => []),
  probeMutexes: vi.fn(async (names: string[]) => names.map(name => ({ name, status: 'absent' }))),
  serviceCommand: vi.fn(async () => ({ status: 'stopped' })),
});

afterEach(() => {
  asar.uncacheAll();
  for (const directory of roots.splice(0)) {
    expect(path.dirname(directory)).toBe(fs.realpathSync(os.tmpdir()));
    expect(path.basename(directory)).toMatch(/^agy-update-test-/);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('Windows update recovery', () => {
  it('requires an explicit target and accepts no force/kill options', () => {
    expect(() => parseUpdateArgs(['prepare'])).toThrow('exact installation');
    expect(() => parseUpdateArgs(['prepare', '--resources', '.', '--force'])).toThrow('USAGE');
    expect(() => parseUpdateArgs(['check', '--resources', '--json'])).toThrow('USAGE');
    expect(parseUpdateArgs(['check', '--resources', '.', '--json'])).toMatchObject({ command: 'check', resources: path.resolve('.'), json: true });
    expect(() => inspectUpdateInstallation({})).toThrow('explicit');
  });

  it('uses canonical executable paths and a directory boundary, not names or PID guesses', () => {
    const f = ide();
    const other = path.join(f.root, 'Antigravity IDE-old', 'Antigravity IDE.exe'); put(other, 'other installation');
    const child = path.join(path.dirname(f.resources), 'resources/bin/helper.exe'); put(child, 'child');
    const report = classifyUpdateProcesses(path.dirname(f.resources), [
      { pid: 1, name: 'helper.exe', executable: child },
      { pid: 2, name: 'Antigravity IDE.exe', executable: other },
      { pid: 3, name: 'language_server_windows_x64.exe', executable: null },
      { pid: 4, name: 'unrelated.exe', executable: null },
    ], f);
    expect(report.matching.map((item: { pid: number }) => item.pid)).toEqual([1]);
    expect(report.otherInstallations.map((item: { pid: number }) => item.pid)).toEqual([2]);
    expect(report.unverifiable.map((item: { pid: number }) => item.pid)).toEqual([3]);
    expect(classifyUpdateProcesses(path.dirname(f.resources), [
      { pid: 5, name: 'Antigravity IDE.exe', executable: f.executable.toUpperCase() },
    ], { platform: 'win32', realpath: (value: string) => value }).matching).toHaveLength(1);
  });

  it('requests no process command lines and hides the bounded PowerShell probe', async () => {
    const run = vi.fn(async () => ({ stdout: JSON.stringify([{ ProcessId: 123, Name: 'Antigravity.exe', ExecutablePath: 'C:\\App\\Antigravity.exe' }]) }));
    expect(await listWindowsProcesses({ platform: 'win32', exec: run })).toEqual([{ pid: 123, name: 'Antigravity.exe', executable: 'C:\\App\\Antigravity.exe' }]);
    expect(run.mock.calls[0]?.[1]).toContain('Hidden');
    expect(JSON.stringify(run.mock.calls)).not.toContain('CommandLine');
    expect(run.mock.calls[0]?.[2]).toMatchObject({ windowsHide: true, timeout: 15000 });
  });

  it('opens existing mutexes read-only and validates the complete bounded probe response', async () => {
    const names = ['antigravity-fixture', 'antigravity-fixturesetup', 'antigravity-fixture-ready'];
    const result = names.map((name, i) => ({ name, status: i === 0 ? 'present' : i === 1 ? 'absent' : 'unverifiable', ...(i === 2 ? { errorCode: 5 } : {}) }));
    const run = vi.fn(async () => ({ stdout: JSON.stringify(result) }));
    expect(await probeWindowsMutexes(names, { platform: 'win32', exec: run })).toEqual(result);
    const args = run.mock.calls[0]?.[1] as string[];
    const script = args.at(-1)!;
    expect(script).toContain('OpenMutexW(0x00100000');
    expect(script).toContain('CloseHandle($handle)');
    expect(script).not.toMatch(/CreateMutex|ReleaseMutex|WaitFor|CommandLine|Stop-Process/);
    expect(args).toContain('Hidden');
    // Add-Type compiles C# on every run; a busy runner took longer than 15 s (main CI run 42482353252).
    expect(run.mock.calls[0]?.[2]).toMatchObject({ windowsHide: true, timeout: 60000 });
    for (const value of [[], [{ name: names[0], status: 'absent' }], 'not json']) {
      run.mockResolvedValueOnce({ stdout: typeof value === 'string' ? value : JSON.stringify(value) });
      await expect(probeWindowsMutexes(names, { platform: 'win32', exec: run })).rejects.toThrow('MUTEX_CHECK_UNAVAILABLE');
    }
    await expect(probeWindowsMutexes(["bad'; name"], { platform: 'win32', exec: run })).rejects.toThrow('MUTEX_METADATA_INVALID');
    await expect(probeWindowsMutexes([names[0], names[0]], { platform: 'win32', exec: run })).rejects.toThrow('MUTEX_METADATA_INVALID');
    await expect(probeWindowsMutexes(names, { platform: 'linux', exec: run })).rejects.toThrow('MUTEX_CHECK_UNAVAILABLE');
  });

  // Two real PowerShell probes, each allowed up to 60 s, must fit inside the test timeout.
  it.skipIf(process.platform !== 'win32')('can read absence of a unique Windows mutex without creating it', async () => {
    const name = `antigravity-test-${randomUUID()}`;
    expect(await probeWindowsMutexes([name])).toEqual([{ name, status: 'absent' }]);
    expect(await probeWindowsMutexes([name])).toEqual([{ name, status: 'absent' }]);
  }, 130000);

  it('does not invent restoration for an unmanaged target', async () => {
    const f = await standalone(); const before = fingerprint(f.resources); const hooks = quiet();
    const report = await updatePreflight({ ...f, command: 'prepare' }, hooks);
    expect(report.actions).toEqual([{ action: 'proxy', status: 'stopped' }]);
    expect(report.mutexes).toEqual({ status: 'not-applicable', items: [] });
    expect(hooks.probeMutexes).not.toHaveBeenCalled();
    expect(report.guidance).toContain('no application or settings files were restored');
    expect(fingerprint(f.resources)).toEqual(before);
  });

  it('restores only the matching standalone backup and works without compiled addon files', async () => {
    const f = await standalone(); const original = fingerprint(f.resources);
    const deployed = await deploy(f);
    expect(deployed.backup!.startsWith(path.join(f.dataDirectory, 'patch-backups'))).toBe(true);
    expect(fs.existsSync(path.join(f.resources, '.antigravity-model-patch/backups'))).toBe(false);
    const before = fingerprint(f.resources);
    const hooks = quiet();
    expect(await updatePreflight({ ...f, dist: path.join(f.root, 'absent'), command: 'check' }, hooks)).toMatchObject({ installation: { kind: 'standalone', status: 'managed' } });
    expect(fingerprint(f.resources)).toEqual(before);
    await updatePreflight({ ...f, dist: path.join(f.root, 'absent'), command: 'prepare' }, hooks);
    expect(fingerprint(f.resources)).toEqual(original);
    expect(fs.existsSync(deployed.backup!)).toBe(false);
    expect(fs.existsSync(path.join(f.resources, '.antigravity-model-patch'))).toBe(false);
    expect(fs.readFileSync(path.join(f.dataDirectory, 'custom_models.json'), 'utf8')).toBe('keep credentials');
    expect(inspectUpdateInstallation(f).status).toBe('unmanaged');
  });

  it('restores a legacy internal standalone backup during update preparation and cleans .antigravity-model-patch', async () => {
    const f = await standalone(); const original = fingerprint(f.resources);
    const deployed = await deploy(f);
    const state = JSON.parse(fs.readFileSync(path.join(f.resources, '.antigravity-model-patch/state.json'), 'utf8'));
    const legacyDir = path.join(f.resources, '.antigravity-model-patch/backups', state.backupId);
    fs.mkdirSync(path.dirname(legacyDir), { recursive: true });
    fs.cpSync(deployed.backup!, legacyDir, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    fs.rmSync(path.dirname(deployed.backup!), { recursive: true, force: true });
    const hooks = quiet();
    expect(await updatePreflight({ ...f, command: 'check' }, hooks)).toMatchObject({ installation: { kind: 'standalone', status: 'managed' } });
    await updatePreflight({ ...f, command: 'prepare' }, hooks);
    expect(fingerprint(f.resources)).toEqual(original);
    expect(fs.existsSync(path.join(f.resources, '.antigravity-model-patch'))).toBe(false);
    expect(fs.readFileSync(path.join(f.dataDirectory, 'custom_models.json'), 'utf8')).toBe('keep credentials');
  });

  it('refuses a changed installation or corrupted backup before stopping a service', async () => {
    for (const problem of ['installation', 'backup']) {
      const f = await standalone(); const deployed = await deploy(f);
      const target = problem === 'installation' ? f.resources : deployed.backup!;
      put(path.join(target, 'bin/language_server.exe'), 'changed');
      const before = fingerprint(f.resources); const hooks = quiet();
      await expect(updatePreflight({ ...f, command: 'prepare' }, hooks)).rejects.toThrow(problem === 'installation' ? 'RESTORE_REFUSED' : 'BACKUP_INVALID');
      expect(fingerprint(f.resources)).toEqual(before);
      expect(hooks.serviceCommand).not.toHaveBeenCalled();
    }
  });
});
