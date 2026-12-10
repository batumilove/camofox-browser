/**
 * Tests for scripts/plugin.js -- plugin install, remove, list.
 */

import fs from 'fs';
import path from 'path';
import os from 'node:os';
import { execFileSync } from './exec.js';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'camofox-plugin-cli-'));
const SCRIPT = path.join(ROOT, 'scripts', 'plugin.js');
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const CONFIG_PATH = path.join(ROOT, 'camofox.config.json');

const run = (args) => execFileSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf-8' });

beforeAll(() => {
  fs.mkdirSync(path.join(ROOT, 'scripts'));
  fs.mkdirSync(path.join(ROOT, 'lib'));
  fs.mkdirSync(path.join(PLUGINS_DIR, 'youtube'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const file of ['plugin.js', 'exec.js']) fs.copyFileSync(path.join(__dirname, file), path.join(ROOT, 'scripts', file));
  fs.copyFileSync(path.join(__dirname, '../lib/plugins.js'), path.join(ROOT, 'lib/plugins.js'));
});
beforeEach(() => fs.writeFileSync(CONFIG_PATH, JSON.stringify({ plugins: { youtube: { enabled: true } } })));
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('plugin list', () => {
  test('lists youtube as enabled', () => {
    const out = run(['list']);
    expect(out).toContain('youtube');
    expect(out).toContain('[ok]');
  });
});

describe('plugin install (local)', () => {
  const tmpDir = path.join(ROOT, 'fixture-plugin');

  beforeEach(() => {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'index.js'),
      'export function register(app, ctx) { app.get("/test", (req, res) => res.json({})); }');
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true });
    const installed = path.join(PLUGINS_DIR, 'fixture-plugin');
    if (fs.existsSync(installed)) fs.rmSync(installed, { recursive: true });
  });

  test('copies plugin dir and updates config', () => {
    const out = run(['install', tmpDir]);
    expect(out).toContain('Installed');

    // Plugin dir exists
    const installed = path.join(PLUGINS_DIR, 'fixture-plugin');
    expect(fs.existsSync(installed)).toBe(true);
    expect(fs.existsSync(path.join(installed, 'index.js'))).toBe(true);

    // Config updated
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    if (Array.isArray(config.plugins)) {
      expect(config.plugins).toContain('fixture-plugin');
    } else {
      expect(config.plugins['fixture-plugin']).toBeDefined();
    }
  });

  test('rejects duplicate install', () => {
    run(['install', tmpDir]);
    expect(() => run(['install', tmpDir])).toThrow();
  });
});

describe('plugin remove', () => {
  const tmpDir = path.join(ROOT, 'fixture-plugin-rm');

  beforeEach(() => {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'index.js'),
      'export function register(app, ctx) {}');
    run(['install', tmpDir]);
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true });
    const installed = path.join(PLUGINS_DIR, 'fixture-plugin-rm');
    if (fs.existsSync(installed)) fs.rmSync(installed, { recursive: true });
  });

  test('removes plugin dir and config entry', () => {
    const out = run(['remove', 'fixture-plugin-rm']);
    expect(out).toContain('Removed');

    const installed = path.join(PLUGINS_DIR, 'fixture-plugin-rm');
    expect(fs.existsSync(installed)).toBe(false);

    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    if (Array.isArray(config.plugins)) {
      expect(config.plugins).not.toContain('fixture-plugin-rm');
    } else {
      expect(config.plugins['fixture-plugin-rm']).toBeUndefined();
    }
  });

  test('errors on unknown plugin', () => {
    expect(() => run(['remove', 'nonexistent-plugin-xyz'])).toThrow();
  });
});

describe('plugin help', () => {
  test('shows usage with no args', () => {
    const out = run([]);
    expect(out).toContain('Usage');
    expect(out).toContain('install');
    expect(out).toContain('remove');
  });
});
