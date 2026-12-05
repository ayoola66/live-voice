# LiveVoice

Speaks out loud when people join, gift, follow or share on your TikTok or YouTube live.

## Run
1. Install Node.js 20 or newer.
2. In this folder: `npm install`, then `npm start`.
3. Open http://localhost:3000 in Chrome or Edge, pick TikTok or YouTube, press Connect.

Accounts and keys are saved in `config.json`; voice settings are saved in the browser.

## YouTube API key (one-time)
1. Go to console.cloud.google.com and create a project.
2. Enable "YouTube Data API v3".
3. Credentials > Create credentials > API key.
4. Paste it under Accounts and press Save.

## TikTok
No key needed. You must already be live before pressing Connect.
If you see a rate-limit message, add a free Euler Stream API key under Accounts.

## Free natural voice (Kokoro)
Under Voice, set "Voice engine" to Kokoro. It runs on your computer, costs nothing and needs no key.
The first spoken line is slow because the voice model (about 90 MB) downloads once.
If Kokoro fails for any reason, the app falls back to the browser voice and shows why.

## Sound effects
Under Sound effects you can add your own mp3, wav, ogg or m4a files (up to 10 MB each). They are saved in the `sounds` folder.
Pick a sound for each kind of event, or add a row for one specific gift (Rose, Galaxy, Lion and so on). That row can play its own sound, say its own message, or both.
The sound plays first, then the spoken line. Five built-in sounds work without any files.
The full TikTok gift list loads into the gift picker the first time you connect to a TikTok live. You can also type any gift name.
