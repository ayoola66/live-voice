# LiveVoice

Speaks out loud when people join, gift, follow or share on your TikTok or YouTube live.

## Run
1. Install Node.js 20 or newer from https://nodejs.org.
2. Start it, either way:
   - **Mac:** double-click `start-mac.command`. (First time only: right-click it, choose Open, then Open again, because macOS checks files from the internet.)
   - **Windows:** double-click `start-windows.bat`.
   - **Terminal:** in this folder run `npm install` once, then `npm start`.
3. The page opens at http://localhost:3000 (use Chrome or Edge). Pick TikTok or YouTube, press Connect.

LiveVoice runs while that window is open. Close the window or press Ctrl+C to stop it. It does not start by itself when you restart your computer.

Everything you set is saved on your computer, in the folder next to `server.js`, so it is still there after a refresh, a restart or a reboot:
- `config.json`: your usernames, API keys and YouTube check interval.
- `settings.json`: what to say, sounds, blocked words, voice, theme. TikTok and YouTube each keep their own rows. Changes save by themselves; the Save button at the top forces a save.
- `sounds/`: your sound files.
- `livevoice.log`: the same text as the Log card in the app (what worked, what failed).

## Sharing LiveVoice with others
Do not zip the folder by hand: `config.json` holds your API keys. Run `npm run pack` instead. It makes `../LiveVoice-share.zip` without your keys, settings, log or sound files (Mac and Linux; it needs the `zip` command). If you share through git, those files are already ignored. Whoever receives it starts with blank accounts and default messages, and fills in their own under Accounts.

## YouTube API key (one-time)
1. Go to console.cloud.google.com and create a project.
2. Enable "YouTube Data API v3".
3. Credentials > Create credentials > API key.
4. Pick YouTube at the top, paste it under Accounts and click out of the box (it saves by itself).

## TikTok
No key needed. You must already be live before pressing Connect.
If you see a rate-limit message, add a free Euler Stream API key under Accounts.

## Free natural voice (Kokoro)
Kokoro is the default voice. Under Voice you can switch to the plain browser voice. It runs on your computer, costs nothing and needs no key.
The first spoken line is slow because the voice model (about 90 MB) downloads once.
If Kokoro fails for any reason, the app falls back to the browser voice and shows why.

## Sound effects
Under Sound effects you can add your own mp3, wav, ogg or m4a files (up to 10 MB each). They are saved in the `sounds` folder.
Pick a sound for each kind of event, or add a row for one specific gift (Rose, Galaxy, Lion and so on). That row can play its own sound, say its own message, or both.
The sound plays first, then the spoken line. Five built-in sounds work without any files.
The full TikTok gift list loads into the gift picker the first time you connect to a TikTok live. You can also type any gift name.
