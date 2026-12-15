import { $ } from './dom.mjs';
import { buildSettings, fromOldBrowserStorage } from './settings.mjs';
import { clog, errorMessage } from './requests.mjs';
export async function loadPreferences() {
    const revisionHeader = 'X-Settings-Revision';
    let revision = '', settingsError = '', accountError = '';
    let settings, firstRun = false;
    try {
        const response = await fetch('/api/settings', { cache: 'no-store' });
        const saved = await response.json();
        if (!response.ok)
            throw new Error(saved?.error || 'Cannot read settings. Reload StreamSay.');
        const token = response.headers.get(revisionHeader);
        if (!token)
            throw new Error('Restart StreamSay and reload this tab.');
        firstRun = saved === null;
        settings = buildSettings(firstRun ? fromOldBrowserStorage() : saved);
        revision = token;
    }
    catch (err) {
        // Never write these temporary defaults, even on Save or pagehide.
        settings = buildSettings({});
        settingsError = 'Settings unavailable. Saving disabled. ' + errorMessage(err);
    }
    let saveTimer, dirty = false, saving = false;
    function setSaveState(text = '') {
        const error = [settingsError, accountError].filter(Boolean).join(' ');
        $('saveState').textContent = error || text;
        $('saveState').className = error ? 'bad' : '';
    }
    const timeNow = () => new Date().toLocaleTimeString([], { hour12: false });
    function persist() {
        if (!revision)
            return;
        dirty = true;
        setSaveState('Saving...');
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveSettings, 400);
    }
    async function saveSettings() {
        clearTimeout(saveTimer);
        if (!revision)
            return;
        if (saving) {
            dirty = true;
            return;
        }
        saving = true;
        dirty = false;
        try {
            const body = JSON.stringify(settings);
            const r = await fetch('/api/settings', {
                method: 'PUT', headers: { 'Content-Type': 'application/json', [revisionHeader]: revision },
                body, keepalive: new Blob([body]).size <= 65536,
            });
            if (!r.ok) {
                if (r.status === 409 || r.status === 428)
                    revision = '';
                throw new Error((await r.json().catch(() => ({}))).error || 'server said ' + r.status);
            }
            revision = r.headers.get(revisionHeader) || '';
            if (!revision)
                throw new Error('Reload before making more edits.');
            settingsError = '';
            if (!dirty)
                setSaveState('✓ Saved ' + timeNow());
        }
        catch (err) {
            dirty = true;
            settingsError = 'Settings not saved. ' + errorMessage(err);
            setSaveState();
            clog('error', 'app', settingsError);
            return;
        }
        finally {
            saving = false;
        }
        if (dirty)
            return saveSettings();
    }
    addEventListener('pagehide', () => { if (dirty)
        saveSettings(); });
    if (revision && firstRun)
        saveSettings();
    else if (revision)
        setSaveState('✓ Settings loaded');
    else
        setSaveState();
    function accountStatus(error) {
        accountError = error;
        setSaveState(dirty || saving ? 'Saving...' : '✓ Accounts saved ' + timeNow());
    }
    return { settings, persist, saveSettings, accountStatus };
}
