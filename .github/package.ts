// Validate exactly what gets distributed without overwriting a user's ZIP.
import { $ } from 'bun';
import { mkdtempSync, rmSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { buildDownload, verifyDownload } from './download';

const dir = mkdtempSync(join(tmpdir(), 'streamsay-distribution-'));
try {
  const app = join(dir, 'StreamSay download');
  await $`mkdir -p ${app}`;
  const tree = (await $`git write-tree`.text()).trim();
  await $`git archive ${tree} | tar -x -C ${app}`;
  for (const path of ['config.json','settings.json','livevoice.log','streamsay.log','streamsay-private.log',
    '.streamsay-recovery/local.key','sounds/example.wav','.env','settings.json.id.tmp',
    'qa/private-notes.txt','public/.env','src/lib/private.log','docs/videos/local.png','test/data/config.json']) {
    await Bun.write(join(app,path), 'distribution test only');
  }
  const tag = 'v' + (await Bun.file(join(app,'package.json')).json()).version;
  const download = join(dir, 'StreamSay.zip');
  const sample = 'synthetic-' + 'Z'.repeat(36);
  await Bun.write(join(app,'config.json'), JSON.stringify({eulerApiKey: sample}));
  await buildDownload(app, download, tag);
  await assert.rejects(buildDownload(app, join(dir,'wrong.zip'), tag + '-wrong'), /Release tag/);
  const readme = join(app,'README.md');
  const clean = await Bun.file(readme).text();
  await Bun.write(readme, clean + JSON.stringify({eulerApiKey: sample}));
  await assert.rejects(buildDownload(app, download, tag), /Possible embedded API key/);
  await Bun.write(readme, clean);
  await $`bun run pack`.cwd(app).quiet();
  const zip = join(dir, 'StreamSay-share.zip');
  await $`unzip -t ${zip}`.quiet();
  await verifyDownload(download, zip);
  const contents = await $`unzip -p ${zip}`.quiet();
  assert(!contents.stdout.includes(sample), 'Local credential leaked');
  const altered = join(dir,'altered.zip');
  await $`cp ${zip} ${altered}`;
  await $`zip -q ${altered} config.json`.cwd(app);
  await assert.rejects(verifyDownload(download, altered), /Unexpected release files/);
  const files = (await $`unzip -Z1 ${zip}`.text()).trim().split('\n').filter(p => !p.endsWith('/')).sort();
  const folders = ['src','lib','public','test','qa','docs/videos'];
  const expected = ['.npmrc','LICENSE','README.md','SECURITY.md','package.json','package-lock.json',
    'tsconfig.browser.json','tsconfig.server.json','start-mac.command','start-windows.bat','server.js',
    'Start StreamSay.app/Contents/Info.plist','Start StreamSay.app/Contents/MacOS/launch-streamsay',
    ...(await $`git ls-files -z -- ${folders}`.text()).split('\0').filter(Boolean)].sort();
  assert.deepEqual(files,expected);
  for (const item of files) assert(!/(^|\/)(\.streamsay-recovery|.*\.log|.*\.tmp|config\.json|settings\.json|\.env.*)(\/|$)/.test(item));
  const unpacked = join(dir, 'unpacked');
  await $`unzip -q ${zip} -d ${unpacked}`;
  // A linked approved file or directory must abort before changing the good ZIP.
  const original = await Bun.file(zip).arrayBuffer();
  for (const path of ['public/logo.svg','src/lib']) {
    const entry = join(app,path);
    const moved = entry + '.original';
    renameSync(entry,moved);
    symlinkSync(moved,entry);
    const result = await $`bun run pack`.cwd(app).quiet().nothrow();
    assert.notEqual(result.exitCode,0, 'Accepted symbolic link at ' + path);
    assert.deepEqual(await Bun.file(zip).arrayBuffer(),original);
    unlinkSync(entry);
    renameSync(moved,entry);
  }
  await $`test -x start-mac.command`.cwd(unpacked);
  await $`test -x ${'Start StreamSay.app/Contents/MacOS/launch-streamsay'}`.cwd(unpacked);
  await $`bun install --lockfile-only --ignore-scripts`.cwd(unpacked).quiet();
  await $`bun ci --ignore-scripts --omit=optional`.cwd(unpacked).quiet();
  await $`node lib/check-install.js`.cwd(unpacked);
  await $`node --test test/server.e2e.test.js`.cwd(unpacked).quiet();
  console.log('Verified ZIP contents, executable launcher and installed server tests', files.length);
} finally { rmSync(dir,{recursive:true,force:true}); }
