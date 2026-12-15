"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// The launchers use the exit code to refresh a stale installation. An unavailable
// optional voice must never put a browser-voice user into a reinstall loop.
const fs = require("node:fs");
const path = require("node:path");
const manifest = require('../package.json');
const lock = require('../package-lock.json').packages;
for (const name of [...Object.keys(manifest.dependencies), ...Object.keys(manifest.overrides)]) {
    const dir = 'node_modules/' + name;
    const file = path.join(__dirname, '..', dir, 'package.json');
    if (Object.hasOwn(manifest.overrides, name) && !fs.existsSync(file))
        continue;
    try {
        if (JSON.parse(fs.readFileSync(file, 'utf8')).version !== lock[dir].version)
            process.exit(1);
    }
    catch {
        process.exit(1);
    }
}
