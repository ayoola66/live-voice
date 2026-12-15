const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { registerStorage } = require('../lib/storage');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamsay-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const config = file('config.json');
  const settings = file('settings.json');
  const folder = file('.streamsay-recovery');
  const start = () => registerStorage(express(), dir, true, () => {}, () => {});
  fs.writeFileSync(config, JSON.stringify({eulerApiKey:'fake-example-credential'}));
  fs.writeFileSync(settings, JSON.stringify({schemaVersion:1, common:{engine:'browser'}}));
  return {start, config, settings, folder, snapshot:path.join(folder, 'config.json.sealed')};
}

test('restart restores the latest valid saves and preserves the damaged originals encrypted', t => {
  const {start, config, settings, folder} = fixture(t);
  const first = start();
  first.saveConfig({...first.config, eulerApiKey:'different-test-credential'});
  fs.writeFileSync(config, '{"eulerApiKey":"different-test-credential');
  fs.writeFileSync(settings, '{');
  const restored = start();
  assert.equal(restored.config.eulerApiKey, 'different-test-credential');
  assert.equal(restored.loadSettings().common.engine, 'browser');
  const files = fs.readdirSync(folder);
  assert.equal(files.filter(name => name.includes('.damaged-')).length, 2);
  for (const name of files) {
    const item = path.join(folder, name);
    assert.doesNotMatch(fs.readFileSync(item, 'utf8'), /test-credential|example-credential|browser/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(item).mode & 0o077, 0);
  }
});

test('missing or unauthenticated recovery copies never replace damaged credentials', t => {
  const {start, config, snapshot} = fixture(t);
  start();
  fs.writeFileSync(config, '{');
  const bytes = fs.readFileSync(snapshot);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(snapshot, bytes);
  assert.throws(start, /Cannot read config/);
  assert.equal(fs.readFileSync(config,'utf8'), '{');
  fs.unlinkSync(snapshot);
  assert.throws(start, /Cannot read config/);
  assert.equal(fs.readFileSync(config,'utf8'), '{');
});

test('unsupported schemas, deliberate removal and mid-session damage are never silently reversed', t => {
  const {start, config, settings, snapshot} = fixture(t);
  const first = start();
  const future = '{"schemaVersion":99}';
  fs.writeFileSync(settings, future);
  fs.writeFileSync(config, future);
  assert.throws(() => first.saveConfig(first.config));
  assert.throws(start, /Cannot read config/);
  assert.equal(fs.readFileSync(config,'utf8'), future);
  fs.unlinkSync(config);
  const restarted = start();
  assert.equal(restarted.config.eulerApiKey, '');
  assert.equal(restarted.loadSettings(), null);
  assert.equal(fs.readFileSync(settings,'utf8'), future);
  assert.equal(fs.existsSync(snapshot), false);
});

test('a failed snapshot refresh cannot resurrect an externally rotated credential', t => {
  const {start, config, folder, snapshot} = fixture(t);
  start();
  const key = path.join(folder, 'local.key');
  const previous = fs.readFileSync(key);
  fs.writeFileSync(config, JSON.stringify({ eulerApiKey: 'new-test-credential' }));
  fs.writeFileSync(key, 'invalid');
  assert.equal(start().config.eulerApiKey, 'new-test-credential');
  assert.equal(fs.existsSync(snapshot), false);
  fs.writeFileSync(key, previous);
  fs.writeFileSync(config, '{');
  assert.throws(start, /Cannot read config/);
});
