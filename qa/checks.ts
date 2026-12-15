// Runs inside the isolated app frame before app.js. Keep timing and audio deterministic.
const report = parent.document.querySelector('pre')!;
report.textContent = 'Browser playback tests';
function check(label: string, ok: boolean) {
  report.textContent += '\n' + (ok ? 'PASS ' : 'FAIL ') + label;
}
window.onerror = message => check(String(message), false);
window.onunhandledrejection = event => check(String(event.reason), false);
let stream: EventSource;
window.EventSource = class extends EventTarget {
  static CLOSED = 2;
  readyState = 0;
  constructor() { super(); stream = this as unknown as EventSource; }
} as unknown as typeof EventSource;
const timers = new Map<number, () => void>();
const reminders = new Map<number, { ms: number; fn: () => void }>();
const nativeTimeout = window.setTimeout.bind(window);
window.setTimeout = ((fn: () => void, ms: number) => {
  const id = nativeTimeout(fn, ms);
  if (ms === 4000 || ms === 45000) timers.set(id, fn);
  if (ms >= 120000 && ms <= 3600000 && ms % 60000 === 0) reminders.set(id, { ms, fn });
  return id;
}) as typeof setTimeout;
const clear = window.clearTimeout.bind(window);
window.clearTimeout = id => { timers.delete(Number(id)); reminders.delete(Number(id)); clear(id); };
function advance() {
  for (const [id, fn] of [...timers]) {
    if (timers.has(id)) { clearTimeout(id); fn(); }
  }
}
let notes = 0, stops = 0, voices = 0, cancels = 0;
window.AudioContext = class {
  currentTime = 0;
  createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  createOscillator() {
    return { frequency: { setValueAtTime() {} }, connect: (gain: unknown) => gain,
      start() { notes++; }, stop() {}, disconnect() { stops++; } };
  }
} as unknown as typeof AudioContext;
speechSynthesis.speak = () => { voices++; }; // Deliberately never calls onend.
speechSynthesis.cancel = () => { cancels++; };
let played = '', paused = false;
window.Audio = class {
  constructor(private url: string) {}
  async play() { played = this.url; }
  pause() { paused = true; }
} as unknown as typeof Audio;
const control = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const clickControl = (selector: string) => control(selector).click();
function send(data: object) {
  stream.onmessage!(new MessageEvent('message', { data: JSON.stringify(data) }));
}
async function run() {
  if (!stream?.onmessage) {
    if (performance.now() > 10_000) return check('App did not initialise', false);
    return nativeTimeout(run, 50);
  }
  const nativeFetch = window.fetch.bind(window);
  let diagnostics = '';
  window.fetch = (url, init) => {
    if (url === '/api/log' && init?.body) diagnostics += String(init.body);
    return nativeFetch(url, init);
  };
  clickControl('[data-nav="audio"]');
  const select = document.querySelector<HTMLSelectElement>('#kindSounds select')!;
  select.value = 'builtin:chime';
  select.dispatchEvent(new Event('change'));
  const preview = () => clickControl('#kindSounds button');
  const idle = () => control('#nowSpeaking').hidden && control('#queueInfo').textContent === 'Queue: 0';
  preview();
  check('Chime enters playback', notes > 0 && !control('#nowSpeaking').hidden && /Chime/.test(control('#nowSpeaking').textContent!));
  clickControl('#skip');
  check('Skip cancels every note', idle() && stops === notes);
  select.add(new Option('Sample file', 'Test clip.wav', false, true));
  select.dispatchEvent(new Event('change'));
  preview();
  check('Uploaded sound reaches audio player', played === '/sounds/Test%20clip.wav' && !idle());
  clickControl('#mute');
  check('Mute stops active file preview', paused && idle());
  select.value = 'builtin:chime';
  select.dispatchEvent(new Event('change'));
  const before = notes;
  preview();
  check('Muted preview stays silent', idle() && notes === before);
  clickControl('[data-nav="live"]');
  send({ type: 'event', simulated: true, platform: 'tiktok', kind: 'join', user: 'Ada' });
  clickControl('#mute');
  advance();
  check('No delayed welcome after unmute', idle() && notes === before && voices === 0);
  for (const user of ['Sam', 'Jo']) send({ type: 'event', simulated: true, platform: 'tiktok', kind: 'follow', user });
  check('Diagnostic requests omit audience names', diagnostics.includes('Speaking') && !diagnostics.includes('Sam'));
  check('First voice holds second in queue', voices === 1 && control('#queueInfo').textContent === 'Queue: 1');
  advance();
  check('Stalled speech cancelled and queue resumed', voices === 2 && cancels > 0);
  clickControl('#disconnect');
  check('Disconnect clears playback', idle() && cancels >= 2);
  const receivedAt = Date.now() - 1000;
  clickControl('#mute');
  clickControl('#mute');
  send({type: 'event', simulated: true, platform: 'tiktok', kind: 'share', user: 'Before mute', receivedAt});
  check('Delayed share stays cancelled after unmute', idle());
  const initialVoices = voices;
  send({ type: 'event', simulated: true, platform: 'tiktok', kind: 'gift', giftName: 'FirstGift', count: 1, user: 'Guest' });
  check('First gift announced despite damaged catalogue', voices === initialVoices + 1 && control('#nowSpeaking').textContent!.includes('FirstGift'));
  clickControl('#disconnect');
  send({type: 'gifts', gifts: [null, {name: 2}, {name:'ValidGift'}]});
  check('Mixed catalogue keeps valid options', !!document.querySelector('#giftNames option[value="ValidGift"]'));
  const suggested = (name: string) => !!document.querySelector(`#giftNames option[value="${name}"]`);
  const setLastGift = (value: string) => {
    const field = control('#giftRules > :last-child input[list]') as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  clickControl('#addGift');
  setLastGift('Rose');
  clickControl('#addGift');
  setLastGift(' validgift ');
  clickControl('#addGift');
  check('Third gift picker omits both assigned names', !suggested('Rose') && !suggested('ValidGift') && suggested('Lion'));
  send({type: 'gifts', gifts: [{name:'Rose'}, {name:'ValidGift'}]});
  check('Catalogue refresh keeps assigned gifts hidden', !suggested('Rose') && !suggested('ValidGift'));
  setLastGift('FirstGift');
  check('Previously received gift disappears when assigned', !suggested('FirstGift'));
  setLastGift('Lion');
  check('Renaming restores the previous suggestion', suggested('FirstGift') && !suggested('Lion'));
  setLastGift('');
  check('Clearing restores the suggestion', suggested('Lion'));
  const removeGift = () => clickControl('#giftRules > :first-child button:last-child');
  removeGift();
  check('Removing a row restores only its gift', suggested('Rose') && !suggested('ValidGift'));
  removeGift();
  removeGift();
  for (let i = 0; i < 10000; i++) {
    send({type: 'event', simulated: true, platform: 'tiktok', kind: 'follow', user: 'Guest' + i});
  }
  check('Burst of 10,000 events stays within the queue limit', control('#queueInfo').textContent === 'Queue: 120');
  clickControl('#disconnect');
  check('Disconnect discards the entire backlog', idle());
  const frames = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const history = control('#log');
  await frames();
  check('Newest activity visible with bounded rendered rows', history.textContent!.includes('Guest9999') &&
    history.querySelectorAll('div').length < 400);
  history.scrollTop = history.scrollHeight;
  await frames();
  await frames();
  check('Scrolling retrieves the oldest retained activity', history.textContent!.includes('Guest5000') &&
    !history.textContent!.includes('Guest4999'));
  history.scrollTop = 0;
  await frames();
  check('Newest activity returns after scrolling', history.textContent!.includes('Guest9999'));
  send({ type: 'status', state: 'connected', platform: 'tiktok', message: 'Connected' });
  check('Active stream locks the platform selector', document.querySelector<HTMLButtonElement>('[data-p="youtube"]')!.disabled);
  stream.onerror!(new Event('error'));
  check('Stream loss displays reconnecting', /Reconnecting/.test(control('#pillText').textContent!));
  const pending = () => [...reminders.keys()][0];
  const fireReminder = () => {
    const id = pending();
    const timer = reminders.get(id);
    clearTimeout(id);
    timer?.fn();
  };
  const setReminder = (selector: string, value: string, type: string) => {
    const field = control(selector) as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event(type));
  };
  check('Reminder defaults off and offers 2 through 60 minutes',
    !(control('#reminderOn') as HTMLInputElement).checked &&
    [...(control('#reminderMinutes') as HTMLSelectElement).options].every((option, i) => +option.value === i + 2) &&
    document.querySelectorAll('#reminderMinutes option').length === 59);
  setReminder('#reminderMinutes', '2', 'change');
  const previewReminder = control('#reminderPreview') as HTMLButtonElement;
  const beforeTyping = voices;
  setReminder('#reminderMessage', 'a'.repeat(141), 'input');
  check('Overlong autofill stops at the reminder limit', (control('#reminderMessage') as HTMLInputElement).value.length === 140 &&
    control('#reminderCount').textContent === '140/140');
  setReminder('#reminderMessage', 'kilode, Key-Low-Day', 'input');
  check('Reminder typing stays silent and counts characters', voices === beforeTyping &&
    (control('#reminderMessage') as HTMLInputElement).maxLength === 140 &&
    control('#reminderCount').textContent === '19/140');
  previewReminder.click();
  check('Preview speaks both spellings offline', voices === beforeTyping + 1 &&
    control('#nowSpeaking').textContent!.includes('kilode, Key-Low-Day') && !reminders.size);
  clickControl('#skip');
  setReminder('#reminderMessage', 'Please tap the screen!', 'input');
  clickControl('#reminderOn');
  check('No reminders offline', !reminders.size);
  clickControl('#connect');
  const owner = sessionStorage.getItem('streamsay-live-owner');
  const connected = { type: 'status', state: 'connected', platform: 'tiktok', message: 'Connected', owner };
  send(connected);
  const first = pending();
  check('Owning live tab arms a two-minute timer', !!owner && reminders.get(first)?.ms === 120000);
  send({type:'event', platform:'tiktok', owner, kind:'like', user:'Guest'});
  const afterTap = pending();
  check('Taps restart the timer with like announcements off', !!afterTap && first !== afterTap && reminders.size === 1);
  send({type:'shareActivity', owner});
  const afterShare = pending();
  check('Raw share resets before grouped thanks', !!afterShare && afterTap !== afterShare);
  send({type:'shareActivity', owner:'other'});
  send({type:'event', platform:'tiktok', owner, kind:'chat', user:'Guest', text:'Hello'});
  check('Chat and other sessions leave timer alone', pending() === afterShare);
  fireReminder();
  check('Busy playback does not queue a stale reminder', !reminders.size && control('#queueInfo').textContent === 'Queue: 0');
  clickControl('#skip');
  send({type:'shareActivity', owner});
  fireReminder();
  check('Custom reminder speaks and repeats after another quiet interval',
    control('#nowSpeaking').textContent!.includes('Please tap the screen!') && reminders.get(pending())?.ms === 120000);
  clickControl('#skip');
  const beforeRepeat = voices;
  fireReminder();
  check('Continued inactivity speaks exactly once more', voices === beforeRepeat + 1 && reminders.size === 1);
  clickControl('#mute');
  check('Mute clears the reminder and timer', !reminders.size && idle());
  check('Muted reminders cannot preview', previewReminder.disabled);
  clickControl('#mute');
  setReminder('#reminderMinutes', '60', 'change');
  check('Interval changes take effect live', reminders.get(pending())?.ms === 3600000);
  setReminder('#reminderMessage', '   ', 'input');
  check('Blank reminder messages stay silent', !reminders.size);
  check('Empty reminder cannot preview', previewReminder.disabled);
  setReminder('#reminderMessage', 'Tap and share!', 'input');
  check('Restoring the message restarts timing', reminders.size === 1);
  send({...connected, owner:'other'});
  check('Losing playback ownership stops reminders', !reminders.size);
  send(connected);
  clickControl('#disconnect');
  check('Disconnect cancels future reminders', !reminders.size);
  clickControl('#reminderOn');
  const { appVersion } = await fetch('/api/version').then(r => r.json());
  const labels = document.querySelectorAll('.credit .heart + .app-version');
  check('Both credits show the package version after the heart', labels.length === 2 &&
    Array.from(labels).every(label => label.textContent === 'V' + appVersion));
  // Exercise failed reads independently of the already-loaded preferences.
  let writes = 0;
  window.fetch = async (url, init) => {
    if (url !== '/api/settings') return nativeFetch(url, init);
    if (init?.method === 'PUT') writes++;
    return Response.json({error:'Simulated disk error'}, {status:500});
  };
  const {loadPreferences} = await import('/preferences.mjs');
  const failed = await loadPreferences();
  failed.persist();
  await failed.saveSettings();
  check('Failed settings read disables writes', writes === 0 && control('#saveState').textContent!.includes('Saving disabled'));
  window.fetch = nativeFetch;
  report.textContent += report.textContent.includes('FAIL') ? '\nFAILED' : '\nAll checks passed';
  await fetch('/result', { method: 'POST', body: report.textContent });
}
addEventListener('load', run);
