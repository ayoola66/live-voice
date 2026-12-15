import fs = require('node:fs');
import path = require('node:path');
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { classifyError } from './errors';
import type { Log } from './runtime';

function replace(file: string, data: Buffer, invalidate?: string) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (invalidate) fs.rmSync(invalidate, { force: true });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

// Snapshots are for accidental corruption. The local key is available to the
// same OS user, so this is not a substitute for protecting the data directory.
export function protectedFile(file: string, validate: (data: unknown) => boolean, log: Log) {
  const folder = path.join(path.dirname(file), '.streamsay-recovery');
  const keyPath = path.join(folder, 'local.key');
  const name = path.basename(file);
  const snapshot = path.join(folder, name + '.sealed');

  function key(create: boolean) {
    if (create) {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!fs.existsSync(keyPath)) fs.writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
    }
    return fs.readFileSync(keyPath);
  }

  function seal(data: Buffer, purpose: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(true), nonce);
    cipher.setAAD(Buffer.from(purpose));
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  function unseal() {
    const data = fs.readFileSync(snapshot);
    const cipher = createDecipheriv('aes-256-gcm', key(false), data.subarray(0, 12));
    cipher.setAAD(Buffer.from(name));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
  }

  function backup(data: Buffer) {
    try { replace(snapshot, seal(data, name)); }
    catch { log('warn', 'app', 'Recovery copy unavailable'); }
  }

  function startup() {
    let original: Buffer;
    try { original = fs.readFileSync(file); }
    catch (err) {
      // Removal can be deliberate. Never resurrect a deleted credential.
      if (classifyError(err, 'storage') === 'missing') fs.rmSync(snapshot, { force: true });
      return;
    }
    try {
      const supported = validate(JSON.parse(original.toString()));
      // External edits can supersede the previous key. Never keep an older
      // snapshot eligible for recovery if refreshing it fails.
      if (supported) {
        try { if (unseal().equals(original)) return; } catch { /* replace below */ }
      }
      fs.rmSync(snapshot, { force: true });
      if (supported) backup(original);
      return;
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw new Error('Cannot refresh recovery data for ' + name);
    }
    try {
      const previous = unseal();
      if (!validate(JSON.parse(previous.toString()))) throw new Error();
      const archive = name + '.damaged-' + randomUUID();
      replace(path.join(folder, archive), seal(original, archive));
      if (!fs.readFileSync(file).equals(original)) throw new Error();
      replace(file, previous);
      log('warn', 'app', 'Recovered ' + name);
      console.warn('Recovered ' + name + ' from the last valid save. The damaged original is encrypted in .streamsay-recovery.');
    } catch {
      log('error', 'app', 'Recovery copy unavailable');
    }
  }

  function write(value: unknown) {
    const data = Buffer.from(JSON.stringify(value, null, 2));
    // A failed snapshot update must never roll back to a revoked credential.
    replace(file, data, snapshot);
    backup(data);
  }

  startup();
  return { write };
}
