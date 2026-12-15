// CI only. No local account files or settings are read.
import assert from 'node:assert/strict';
import { $ } from 'bun';

const files = (await $`git ls-files -z`.text()).split('\0');
for (const path of files) {
  assert(!/(^|\/)(config\.json(\.tmp)?|settings\.json(\.tmp)?|gifts-cache\.json|\.env(\..*)?|.*\.log|sounds\/.*)$/.test(path),
    'Remove local data from the tracked files: ' + path);
}
const app = await Bun.file('public/app.js').text();
// Sound previews must enter the queue. Only pump should call the raw audio function.
const calls = app.match(/\bplaySound\s*\([^)]*\)/g)?.filter(call => !call.startsWith('playSound(id,'));
assert.deepEqual(calls, ['playSound(sound, speak, signal)'], 'Review direct audio calls for lost cancellation signals');

const manifest = await Bun.file('package.json').json();
const lock = await Bun.file('package-lock.json').json();
for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
  assert.deepEqual(lock.packages[''][field], manifest[field], 'Outdated package lock for ' + field);
}
const packages: Record<string, string[]> = Object.create(null);
for (const [key, entry] of Object.entries<{version: string; resolved: string; integrity: string}>(lock.packages)) {
  if (!key) continue;
  assert.equal(new URL(entry.resolved).origin, 'https://registry.npmjs.org', key);
  assert.match(entry.integrity, /^sha512-[a-zA-Z0-9+/]{86}==$/, key);
  const name = key.split('node_modules/').at(-1)!;
  (packages[name] ??= []).push(entry.version);
}

// Only public dependency names and versions go to the registry.
const response = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(packages), signal: AbortSignal.timeout(30_000),
});
assert(response.ok, 'Dependency audit unavailable: ' + response.status);
type Advisory = { severity: string; url: string };
const findings: Record<string, Advisory[]> = await response.json();
// Existing optional Kokoro transitive advisories. Exact version and ID only.
// Remove entries when compatible upstream fixes ship. Critical alerts always fail.
const known = new Set([
  "sharp@0.34.5:GHSA-f88m-g3jw-g9cj",
  "sharp@0.34.5:GHSA-rgj7-g3m4-5g8c",
  "sharp@0.34.5:GHSA-wq5f-xc86-pv6w",
  "tar@7.5.24:GHSA-25mm-r35j-6hgm",
  "tar@7.5.24:GHSA-343g-5v7x-x325",
  "tar@7.5.24:GHSA-3wwj-8j6r-q339",
  "tar@7.5.24:GHSA-4pf9-5fpx-xmr6",
  "tar@7.5.24:GHSA-5qxq-cgm8-6j7r",
  "tar@7.5.24:GHSA-6wwr-g865-f46r",
  "tar@7.5.24:GHSA-72fp-85cc-g945",
  "tar@7.5.24:GHSA-7c32-79xj-j3jp",
  "tar@7.5.24:GHSA-9239-v992-p74f",
  "tar@7.5.24:GHSA-98v3-7xjr-fg83",
  "tar@7.5.24:GHSA-9hmx-4f52-v64x",
  "tar@7.5.24:GHSA-ffhw-4r4q-5cwv",
  "tar@7.5.24:GHSA-gvrf-jx37-rjv5",
  "tar@7.5.24:GHSA-hqgx-p3r3-2cfg",
  "tar@7.5.24:GHSA-jmj2-9c5q-vw73",
  "tar@7.5.24:GHSA-mhqm-9wj8-w7r4",
  "tar@7.5.24:GHSA-mpg7-vg3p-wc3m",
  "tar@7.5.24:GHSA-qv2w-fc3h-pm27",
  "tar@7.5.24:GHSA-rgjp-p5j7-w36x",
  "tar@7.5.24:GHSA-wpwg-r92p-fjjh",
  "tar@7.5.24:GHSA-xm6h-2993-3ch9"
]);
const failures = [];
for (const [name, issues] of Object.entries(findings)) {
  for (const issue of issues) {
    if (!['critical', 'high'].includes(issue.severity)) continue;
    const id = new URL(issue.url).pathname.split('/').at(-1)!;
    const description = name + ' ' + issue.severity + ' ' + issue.url;
    if (issue.severity === 'high' && known.has(name + '@' + packages[name].join(',') + ':' + id)) {
      console.warn('::warning::Existing optional voice dependency advisory ' + description);
    } else failures.push(description);
  }
}
assert.equal(failures.length, 0, 'Review dependency alerts:\n' + failures.join('\n'));
