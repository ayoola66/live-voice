// Run only in disposable hosted checkouts. No interactive browser, model or keys.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
assert(process.env.GITHUB_ACTIONS === 'true' && process.env.HOST_KIND === 'github-hosted');
const windows = process.platform === 'win32';
const dir = mkdtempSync(join(tmpdir(), 'streamsay launcher '));
writeFileSync(join(dir, 'settings.json'), JSON.stringify({common:{engine:'browser'}}));
const busy = createServer();
await new Promise<void>((resolve, reject) => busy.listen(0, '127.0.0.1', resolve).once('error', reject));
const address = busy.address();
assert(address && typeof address !== 'string');
const readyFile = join(dir, 'url');
const child = spawn(windows ? 'cmd.exe' : './Start StreamSay.app/Contents/MacOS/launch-streamsay', windows ? ['/d','/c','start-windows.bat'] : [], {
  env: {...process.env, STREAMSAY_TEST_MODE:'1', STREAMSAY_DATA_DIR: dir, STREAMSAY_NO_BROWSER:'1',
    STREAMSAY_READY_FILE: readyFile, PORT: String(address.port)},
  stdio: ['ignore','inherit','inherit'], detached: !windows,
});
try {
  const deadline = Date.now() + 45_000;
  while (true) {
    assert(child.exitCode === null && Date.now() < deadline, 'Launcher stopped or timed out');
    const url = readLauncherAddress();
    const response = url && await fetch(new URL('/api/config', url), {signal:AbortSignal.timeout(1500)}).catch(() => null);
    if (response?.ok) {
      assert(url && Number(url.port) > address.port);
      const config = await response.json();
      assert(config.testMode && !config.has_eulerApiKey);
      console.log('Launcher reached isolated local server');
      break;
    }
    await sleep(400);
  }
} finally {
  busy.close();
  if (child.pid && child.exitCode === null) {
    if (windows) spawnSync('taskkill',['/pid',String(child.pid),'/t','/f']);
    else process.kill(-child.pid, 'SIGTERM');
  }
}

function readLauncherAddress() {
  // The Mac Finder wrapper also uses a private status file for its window.
  try { return new URL(readFileSync(readyFile, 'utf8')); } catch { return null; }
}
