import type { Platform, PublicConfig } from '../contracts.js';
import { $, el, input } from './dom.mjs';
import { clog, errorMessage } from './requests.mjs';

export function bindAccounts(accountStatus: (error: string) => void) {
  // @mentions of you: "@coachaog" in a TikTok comment, or your YouTube handle
  let myNames: Partial<Record<Platform, string>> = {};
  const mentionsMe = (platform: Platform, text = '') => {
    const name = String(myNames[platform] || '').replace(/^@/, '').trim().toLowerCase();
    return !!name && String(text || '').toLowerCase().includes('@' + name);
  };

  // accounts (saved by themselves when you click out of a box)
  const FIELDS = ['tiktokUsername', 'youtubeHandle', 'youtubeApiKey', 'eulerApiKey', 'youtubePollSeconds'];
  function showConfig(c: PublicConfig) {
    myNames = { tiktok: c.tiktokUsername, youtube: c.youtubeHandle };
    input('tiktokUsername').value = c.tiktokUsername; input('youtubeHandle').value = c.youtubeHandle;
    input('youtubePollSeconds').value = String(c.youtubePollSeconds);
    input('youtubeApiKey').value = ''; input('eulerApiKey').value = '';
    showKeyState('youtubeApiKey', 'ytKeyState', c.has_youtubeApiKey);
    showKeyState('eulerApiKey', 'euKeyState', c.has_eulerApiKey);
    showPollHint();
  }
  // A saved key is never sent back to the browser, so show dots in the empty box to prove one is stored.
  function showKeyState(inputId: string, labelId: string, has: boolean) {
    input(inputId).placeholder = has ? '••••••••••••••••••••  saved (type a new key to replace it)' : 'Paste your key here';
    $(labelId).textContent = has ? '✓ saved' : '(not set)';
    $(labelId).style.color = has ? 'var(--ok)' : '';
  }
  // YouTube chat polling costs about 5 quota units per check, and the free quota is 10,000 units a day.
  function showPollHint() {
    const s = Math.max(3, Number(input('youtubePollSeconds').value) || 8);
    const hours = Math.round((10000 * s) / 18000 * 10) / 10;
    $('pollHint').textContent = `About ${hours} hours of live per day on the free quota. Lower = faster voice, fewer hours.`;
  }
  $('youtubePollSeconds').oninput = showPollHint;
  // Save only edited fields. Never replace a newer input with an older response.
  const accountEdits = new Set<string>();
  let accountWrites = Promise.resolve();
  const header = 'X-Config-Revision';
  let revision = '';
  async function write(url: string, data: object) {
    if (!revision) throw new Error('Reload this tab before editing accounts.');
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', [header]: revision },
      body: JSON.stringify(data),
    });
    const body = await response.json();
    if (!response.ok) {
      if (response.status === 409 || response.status === 428) revision = '';
      throw new Error(body.error || 'server said ' + response.status);
    }
    revision = response.headers.get(header) || '';
    if (!revision) throw new Error('Restart StreamSay and reload this tab.');
    return body;
  }
  type Connection = { platform: Platform; owner: string; startedAt: number; current(): boolean };
  function saveAccounts(platform?: Platform, connect?: Connection) {
    accountWrites = accountWrites.then(async () => {
      try {
        if (accountEdits.size || platform) await saveEdits(platform);
        if (connect?.current()) {
          const { platform, owner, startedAt } = connect;
          await write('/api/connect', { platform, owner, startedAt });
        }
      } catch (err) {
        const error = (connect ? 'Cannot connect. ' : 'Accounts not saved. ') + errorMessage(err);
        accountStatus(error);
        clog('error', 'app', error);
        if (connect?.current()) {
          $('statusMsg').textContent = error;
          $('pillText').textContent = 'Check connection';
          document.body.dataset.state = 'error';
        }
      }
    });
    return accountWrites;
  }

  async function saveEdits(platform?: Platform) {
    const edits = Object.fromEntries([...accountEdits].map((f) => [f, input(f).value]));
    const config = await write('/api/config', platform ? { ...edits, platform } : edits);
    myNames = { tiktok: config.tiktokUsername, youtube: config.youtubeHandle };
    for (const [field, value] of Object.entries(edits)) {
      if (input(field).value !== value) continue;
      accountEdits.delete(field);
      if (field.endsWith('ApiKey')) {
        input(field).value = '';
        showKeyState(field, field === 'youtubeApiKey' ? 'ytKeyState' : 'euKeyState', config['has_' + field]);
      } else input(field).value = config[field];
    }
    showPollHint();
    accountStatus('');
  }
  FIELDS.forEach((f) => $(f).addEventListener('change', () => { accountEdits.add(f); saveAccounts(); }));

  async function loadAccounts(fallback: Platform) {
    try {
      const response = await fetch('/api/config', { cache: 'no-store' });
      if (!response.ok) throw new Error('Cannot read local accounts.');
      revision = response.headers.get(header) || '';
      if (!revision) throw new Error('Restart StreamSay and reload this tab.');
      const config: PublicConfig = await response.json();
      if (config.testMode) {
        document.title = 'TEST · StreamSay';
        $('saveState').before(el('strong', { textContent: 'TEST · Separate accounts and settings' }));
      }
      showConfig(config);
      return config.platform;
    } catch {
      // An empty form must not imply that the saved keys are gone.
      for (const field of FIELDS) input(field).disabled = true;
      for (const label of ['ytKeyState', 'euKeyState']) $(label).textContent = 'Unavailable';
      accountStatus('Could not load accounts. Check the local app and reload this tab.');
      return fallback;
    }
  }

  return { mentionsMe, saveAccounts, loadAccounts };
}
