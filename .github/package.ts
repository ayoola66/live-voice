// Validate exactly what gets distributed without overwriting a user's ZIP.
import { $ } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'streamsay-distribution-'));
try {
  const app = join(dir, 'StreamSay download');
  await $`mkdir -p ${app}`;
  const tree = (await $`git write-tree`.text()).trim();
  await $`git archive ${tree} | tar -x -C ${app}`;
  for (const path of ['config.json','settings.json','livevoice.log','streamsay.log','streamsay-private.log',
    '.streamsay-recovery/local.key','sounds/example.wav','.env','settings.json.id.tmp']) {
    await Bun.write(join(app,path), 'distribution test only');
  }
  await $`bun run pack`.cwd(app).quiet();
  const zip = join(dir, 'StreamSay-share.zip');
  await $`unzip -t ${zip}`.quiet();
  const files = (await $`unzip -Z1 ${zip}`.text()).trim().split('\n').filter(p => !p.endsWith('/')).sort();
  const folders = ['src','lib','public','test','qa','docs/videos'];
  const expected = ['.npmrc','LICENSE','README.md','SECURITY.md','package.json','package-lock.json',
    'tsconfig.browser.json','tsconfig.server.json','start-mac.command','start-windows.bat','server.js',
    ...(await $`git ls-files -z -- ${folders}`.text()).split('\0').filter(Boolean)].sort();
  assert.deepEqual(files,expected);
  for (const item of files) assert(!/(^|\/)(\.streamsay-recovery|.*\.log|.*\.tmp|config\.json|settings\.json|\.env.*)(\/|$)/.test(item));
  const unpacked = join(dir, 'unpacked');
  await $`unzip -q ${zip} -d ${unpacked}`;
  await $`test -x start-mac.command`.cwd(unpacked);
  await $`bun install --lockfile-only --ignore-scripts`.cwd(unpacked).quiet();
  await $`bun ci --ignore-scripts --omit=optional`.cwd(unpacked).quiet();
  await $`node lib/check-install.js`.cwd(unpacked);
  await $`node --test test/server.e2e.test.js`.cwd(unpacked).quiet();
  console.log('Verified ZIP contents, executable launcher and installed server tests', files.length);
} finally { rmSync(dir,{recursive:true,force:true}); }
