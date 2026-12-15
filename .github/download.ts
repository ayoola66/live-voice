// Run the reviewed packer from main. Treat the release checkout strictly as input.
import { $ } from 'bun';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pack } from '../qa/pack';

export async function buildDownload(root: string, target: string, tag: string) {
  await pack(root, target);
  await $`unzip -tq ${target}`.quiet();
  const manifest = JSON.parse(await $`unzip -p ${target} package.json`.text());
  assert.equal(manifest.version, tag.replace(/^v/, ''), 'Release tag must match package.json');
}

// Existing ZIPs can have different creation dates. Compare names and file bytes.
export async function verifyDownload(expected: string, actual: string) {
  const entries = async (file: string) => (await $`unzip -Z1 ${file}`.text()).trimEnd().split('\n').sort();
  const files = await entries(expected);
  assert.deepEqual(await entries(actual), files, 'Unexpected release files');
  for (const file of files) {
    const original = await $`unzip -p ${expected} ${file}`.quiet();
    const downloaded = await $`unzip -p ${actual} ${file}`.quiet();
    assert(original.stdout.equals(downloaded.stdout), 'Published file differs from tag: ' + file);
  }
  console.log('Verified', files.length, 'files in the published StreamSay.zip');
}

if (import.meta.main) {
  const target = resolve('StreamSay.zip');
  if (process.argv[2] === 'build') await buildDownload(resolve('tagged'), target, process.env.TAG || '');
  else if (process.argv[2] === 'verify') await verifyDownload(target, resolve('published/StreamSay.zip'));
  else throw new Error('Expected build or verify');
}
