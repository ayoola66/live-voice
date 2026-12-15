import { HistoryView } from './history.mjs';
import { $, el, HISTORY_MS, MAX_HISTORY_ROWS } from './dom.mjs';
let initialLogId = Infinity;
let maxLogId = 0, logFilter = 'all';
const view = new HistoryView($('syslog'), renderEntry);
const logEntries = [];
let currentLogRun, loadingLog;
export function clearLogView(through = maxLogId) {
    maxLogId = through;
    logEntries.length = 0;
    view.reset();
    $('logBadge').hidden = true;
}
export async function syncLogs(run) {
    if (currentLogRun !== run) {
        clearLogView(0);
        currentLogRun = run;
        initialLogId = Infinity;
    }
    const buffered = [];
    loadingLog = buffered;
    try {
        const history = await fetch('/api/log', { cache: 'no-store' }).then((r) => r.json());
        if (loadingLog === buffered)
            history.forEach(addLog);
    }
    catch {
        $('logNote').textContent = 'Could not load previous entries.';
    }
    finally {
        if (loadingLog === buffered) {
            initialLogId = maxLogId;
            loadingLog = null;
            buffered.forEach(addLog);
        }
    }
}
const isProblem = (l) => l === 'warn' || l === 'error';
export function trimLogs() {
    view.trim();
    const cutoff = Date.now() - HISTORY_MS;
    while (logEntries.length && (logEntries.length > MAX_HISTORY_ROWS || logEntries[0].t < cutoff))
        logEntries.shift();
}
function addLog(e) {
    if (e.id <= maxLogId)
        return;
    maxLogId = e.id;
    logEntries.push(e);
    if (e.level === 'error' && e.id > initialLogId && !$('panel-log').classList.contains('on'))
        $('logBadge').hidden = false;
    view.add(e);
    trimLogs();
}
function renderEntry(e) {
    const row = el('div', { className: e.level }, el('span', { className: 't', textContent: new Date(e.t).toLocaleTimeString([], { hour12: false }) }), el('span', { className: 'l', textContent: e.level }), el('span', { className: 's', textContent: e.src }), el('span', { className: 'm', textContent: e.msg }));
    row.dataset.level = e.level;
    row.dataset.at = String(e.t);
    return row;
}
document.querySelectorAll('#logFilter button').forEach((b) => (b.onclick = () => {
    logFilter = b.dataset.f || 'all';
    document.querySelectorAll('#logFilter button').forEach((x) => x.classList.toggle('on', x === b));
    view.reset(logEntries, e => logFilter !== 'problems' || isProblem(e.level));
}));
$('logClear').onclick = async () => {
    if (!confirm('Clear the Log in all tabs and delete streamsay-private.log from this computer?'))
        return;
    try {
        const result = await fetch('/api/log', { method: 'DELETE' });
        if (!result.ok)
            throw new Error();
        $('logNote').textContent = 'Cleared the Log and streamsay-private.log.';
    }
    catch {
        $('logNote').textContent = 'Could not confirm deletion. Check streamsay-private.log.';
    }
};
$('logCopy').onclick = async () => {
    trimLogs();
    const text = logEntries.map((e) => `${new Date(e.t).toISOString()} [${e.level}] ${e.src}: ${e.category || 'Event'}`).join('\n');
    try {
        await navigator.clipboard.writeText(text);
        $('logNote').textContent = `Copied ${logEntries.length} lines.`;
    }
    catch {
        $('logNote').textContent = 'Clipboard unavailable. Check browser permissions and try again.';
    }
};
export function receiveLog(entry) {
    if (!loadingLog)
        return addLog(entry);
    if (loadingLog.length >= MAX_HISTORY_ROWS)
        loadingLog.shift();
    loadingLog.push(entry);
}
