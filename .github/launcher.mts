// Run only in disposable hosted checkouts. No interactive browser, model or keys.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
assert(process.env.GITHUB_ACTIONS === 'true' && process.env.HOST_KIND === 'github-hosted');
const windows = process.platform === 'win32';
const dir = mkdtempSync(join(tmpdir(), 'streamsay launcher '));
writeFileSync(join(dir, 'settings.json'), JSON.stringify({common:{engine:'browser'}}));
const child = spawn(windows ? 'cmd.exe' : './start-mac.command', windows ? ['/d','/c','start-windows.bat'] : [], {
  env: {...process.env, STREAMSAY_TEST_MODE:'1', STREAMSAY_DATA_DIR: dir, STREAMSAY_NO_BROWSER:'1', PORT:'3000'},
  stdio: ['ignore','inherit','inherit'], detached: !windows,
});
try {
  const deadline = Date.now() + 45_000;
  while (true) {
    assert(child.exitCode === null && Date.now() < deadline, 'Launcher stopped or timed out');
    const response = await fetch('http://127.0.0.1:3000/api/config', {signal:AbortSignal.timeout(1500)}).catch(() => null);
    if (response?.ok) {
      const config = await response.json();
      assert(config.testMode && !config.has_eulerApiKey);
      console.log('Launcher reached isolated local server');
      break;
    }
    await sleep(400);
  }
} finally {
  if (child.pid && child.exitCode === null) {
    if (windows) spawnSync('taskkill',['/pid',String(child.pid),'/t','/f']);
    else process.kill(-child.pid, 'SIGTERM');
  }
}
