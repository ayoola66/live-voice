// Exact distribution manifest. Works in an extracted download without Git.
// Never walk local directories or update an existing archive in place.
import { $ } from 'bun';
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const approved = [
  '.npmrc',
  'LICENSE',
  'README.md',
  'SECURITY.md',
  'Start StreamSay.app/Contents/Info.plist',
  'Start StreamSay.app/Contents/MacOS/launch-streamsay',
  'docs/videos/1-get-euler-key.png',
  'docs/videos/2-paste-key.png',
  'docs/videos/3-first-test.png',
  'docs/videos/social-preview.png',
  'lib/check-install.js',
  'lib/desktop.js',
  'lib/errors.js',
  'lib/flow.js',
  'lib/logging.js',
  'lib/recovery.js',
  'lib/runtime.js',
  'lib/sessions.js',
  'lib/simulate.js',
  'lib/speech-child.js',
  'lib/speech-process.js',
  'lib/storage.js',
  'lib/tiktok.js',
  'lib/validation.js',
  'lib/voice.js',
  'lib/youtube.js',
  'package-lock.json',
  'package.json',
  'public/accounts.mjs',
  'public/announcements.mjs',
  'public/app.js',
  'public/appearance.js',
  'public/apple-touch-icon.png',
  'public/audio-controls.mjs',
  'public/dom.mjs',
  'public/enabled.mjs',
  'public/favicon-32.png',
  'public/favicon.ico',
  'public/favicon.svg',
  'public/gifts.mjs',
  'public/history.mjs',
  'public/idle-reminder.mjs',
  'public/icon-512.png',
  'public/index.html',
  'public/logo.svg',
  'public/logs.mjs',
  'public/names.mjs',
  'public/playback.mjs',
  'public/preferences.mjs',
  'public/requests.mjs',
  'public/session.mjs',
  'public/settings.mjs',
  'public/timing.mjs',
  'qa/browser.ts',
  'qa/checks.ts',
  'qa/endurance.ts',
  'qa/pack.ts',
  'qa/replays.json',
  'qa/run-endurance.ts',
  'server.js',
  'src/contracts.d.ts',
  'src/lib/check-install.ts',
  'src/lib/desktop.ts',
  'src/lib/errors.ts',
  'src/lib/flow.ts',
  'src/lib/logging.ts',
  'src/lib/recovery.ts',
  'src/lib/runtime.ts',
  'src/lib/sessions.ts',
  'src/lib/simulate.ts',
  'src/lib/speech-child.ts',
  'src/lib/speech-process.ts',
  'src/lib/storage.ts',
  'src/lib/tiktok.ts',
  'src/lib/validation.ts',
  'src/lib/voice.ts',
  'src/lib/youtube.ts',
  'src/public/accounts.mts',
  'src/public/announcements.mts',
  'src/public/app.ts',
  'src/public/appearance.ts',
  'src/public/audio-controls.mts',
  'src/public/dom.mts',
  'src/public/enabled.mts',
  'src/public/gifts.mts',
  'src/public/history.mts',
  'src/public/idle-reminder.mts',
  'src/public/logs.mts',
  'src/public/names.mts',
  'src/public/playback.mts',
  'src/public/preferences.mts',
  'src/public/requests.mts',
  'src/public/session.mts',
  'src/public/settings.mts',
  'src/public/timing.mts',
  'src/server.ts',
  'start-mac.command',
  'start-windows.bat',
  'test/announcements.test.mjs',
  'test/catalog.test.js',
  'test/enabled.test.mjs',
  'test/flow.test.js',
  'test/gifts.test.mjs',
  'test/names.test.mjs',
  'test/provider.test.js',
  'test/recovery.test.js',
  'test/server.e2e.test.js',
  'test/session.test.mjs',
  'test/speech.test.js',
  'tsconfig.browser.json',
  'tsconfig.server.json',
];

export async function pack(root: string, target: string) {
  const parent = dirname(target);
  const work = mkdtempSync(join(parent, '.streamsay-pack-'));
  try {
    for (const path of approved) {
      let directory = root;
      for (const part of path.split('/').slice(0, -1)) {
        directory = join(directory, part);
        if (!lstatSync(directory).isDirectory()) throw new Error('Expected regular directory for ' + path);
      }
      const source = join(root, path);
      if (!lstatSync(source).isFile()) throw new Error('Expected regular file for ' + path);
      const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('Refusing linked or non-file entry ' + path);
        const copy = join(work, path);
        mkdirSync(dirname(copy), { recursive: true });
        const data = readFileSync(fd);
        // Reject pasted account credentials even inside an approved source or document.
        if (/\b(?:euler[_-]?api[_-]?key|youtube[_-]?api[_-]?key)["']?\s*[:=]\s*["'`]?[-a-zA-Z0-9_./+=]{26,}/i.test(data.toString())) {
          throw new Error('Possible embedded API key in ' + path);
        }
        writeFileSync(copy, data, { flag: 'wx' });
      } finally { closeSync(fd); }
    }
    chmodSync(join(work,'start-mac.command'), 0o755);
    chmodSync(join(work,'Start StreamSay.app/Contents/MacOS/launch-streamsay'), 0o755);
    await $`zip -q -X release.zip ${approved}`.cwd(work);
    renameSync(join(work,'release.zip'), target);
    console.log('Created', target, 'from', approved.length, 'approved files');
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const root = dirname(import.meta.dir);
  await pack(root, join(dirname(root), 'StreamSay-share.zip'));
}
