import { $ } from './dom.mjs';
export const errorMessage = (err) => err instanceof Error ? err.message : String(err);
export async function post(url, body) {
    try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        if (!r.ok)
            throw new Error((await r.json().catch(() => ({}))).error || 'Local request failed (' + r.status + ')');
        return await r.json();
    }
    catch (err) {
        clog('error', 'app', errorMessage(err));
        if (url === '/api/connect' || url === '/api/disconnect') {
            $('statusMsg').textContent = errorMessage(err);
            $('pillText').textContent = 'Check connection';
            document.body.dataset.state = 'error';
        }
    }
}
// Keep free-form audience and error text out of diagnostic requests too.
const categories = ['Speaking', 'Playing sound', 'Speech timed out', 'Browser voice', 'Kokoro voice',
    'Sound', 'Gift rush', 'Gift', 'Comment', 'Muted', 'Unmuted', 'Skipped', 'Not spoken',
    'Blocked word', 'Fancy-font name', 'Settings not saved', 'Accounts not saved', 'The browser is blocking sound'];
export function clog(level, src, message) {
    const msg = categories.find(category => message.startsWith(category)) ?? 'Event';
    fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level, src, msg }) }).catch(() => { });
}
