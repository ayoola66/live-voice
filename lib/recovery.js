"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.protectedFile = protectedFile;
const fs = require("node:fs");
const path = require("node:path");
const node_crypto_1 = require("node:crypto");
const errors_1 = require("./errors");
function replace(file, data, invalidate) {
    const temp = file + '.' + (0, node_crypto_1.randomUUID)() + '.tmp';
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
        try {
            fs.writeFileSync(fd, data);
            fs.fsyncSync(fd);
        }
        finally {
            fs.closeSync(fd);
        }
        if (invalidate)
            fs.rmSync(invalidate, { force: true });
        fs.renameSync(temp, file);
    }
    finally {
        fs.rmSync(temp, { force: true });
    }
}
// Snapshots are for accidental corruption. The local key is available to the
// same OS user, so this is not a substitute for protecting the data directory.
function protectedFile(file, validate, log) {
    const folder = path.join(path.dirname(file), '.streamsay-recovery');
    const keyPath = path.join(folder, 'local.key');
    const name = path.basename(file);
    const snapshot = path.join(folder, name + '.sealed');
    function key(create) {
        if (create) {
            fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
            if (!fs.existsSync(keyPath))
                fs.writeFileSync(keyPath, (0, node_crypto_1.randomBytes)(32), { flag: 'wx', mode: 0o600 });
        }
        return fs.readFileSync(keyPath);
    }
    function seal(data, purpose) {
        const nonce = (0, node_crypto_1.randomBytes)(12);
        const cipher = (0, node_crypto_1.createCipheriv)('aes-256-gcm', key(true), nonce);
        cipher.setAAD(Buffer.from(purpose));
        const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
        return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    }
    function unseal() {
        const data = fs.readFileSync(snapshot);
        const cipher = (0, node_crypto_1.createDecipheriv)('aes-256-gcm', key(false), data.subarray(0, 12));
        cipher.setAAD(Buffer.from(name));
        cipher.setAuthTag(data.subarray(12, 28));
        return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
    }
    function backup(data) {
        try {
            replace(snapshot, seal(data, name));
        }
        catch {
            log('warn', 'app', 'Recovery copy unavailable');
        }
    }
    function startup() {
        let original;
        try {
            original = fs.readFileSync(file);
        }
        catch (err) {
            // Removal can be deliberate. Never resurrect a deleted credential.
            if ((0, errors_1.classifyError)(err, 'storage') === 'missing')
                fs.rmSync(snapshot, { force: true });
            return;
        }
        try {
            const supported = validate(JSON.parse(original.toString()));
            // External edits can supersede the previous key. Never keep an older
            // snapshot eligible for recovery if refreshing it fails.
            if (supported) {
                try {
                    if (unseal().equals(original))
                        return;
                }
                catch { /* replace below */ }
            }
            fs.rmSync(snapshot, { force: true });
            if (supported)
                backup(original);
            return;
        }
        catch (err) {
            if (!(err instanceof SyntaxError))
                throw new Error('Cannot refresh recovery data for ' + name);
        }
        try {
            const previous = unseal();
            if (!validate(JSON.parse(previous.toString())))
                throw new Error();
            const archive = name + '.damaged-' + (0, node_crypto_1.randomUUID)();
            replace(path.join(folder, archive), seal(original, archive));
            if (!fs.readFileSync(file).equals(original))
                throw new Error();
            replace(file, previous);
            log('warn', 'app', 'Recovered ' + name);
            console.warn('Recovered ' + name + ' from the last valid save. The damaged original is encrypted in .streamsay-recovery.');
        }
        catch {
            log('error', 'app', 'Recovery copy unavailable');
        }
    }
    function write(value) {
        const data = Buffer.from(JSON.stringify(value, null, 2));
        // A failed snapshot update must never roll back to a revoked credential.
        replace(file, data, snapshot);
        backup(data);
    }
    startup();
    return { write };
}
