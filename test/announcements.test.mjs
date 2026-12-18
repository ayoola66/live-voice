import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnnouncements } from '../public/announcements.mjs';
import { buildSettings } from '../public/settings.mjs';
import { PlaybackWindow } from '../public/timing.mjs';
import { createPlayback, GIFT_RANK, RANK } from '../public/playback.mjs';

function harness(rememberGift = () => {}) {
  const queue = [];
  const skipped = [];
  let muted = false;
  const settings = buildSettings({});
  const events = createAnnouncements({
    settings, playbackWindow: new PlaybackWindow(),
    enqueue: (text, rank, sound, event) => queue.push({ text, rank, kind: event.kind }),
    noteSkip: reason => skipped.push(reason),
    isMuted: () => muted,
    mentionsMe: (_, text) => text?.includes('@host'),
    rememberGift, logEvent() {}, countHidden() {}, clog() {},
  });
  return { ...events, settings, queue, skipped, mute: on => { muted = on; } };
}

const chat = { platform: 'youtube', kind: 'chat', user: 'Viewer', userId: 'a', text: 'Hello' };

test('announcement cooldowns separate same-name viewers, simulations and successive sessions', () => {
  const h = harness();
  h.handleEvent(chat);
  h.handleEvent({ ...chat, text: 'HELLO!' });
  h.handleEvent({ ...chat, userId: 'b' });
  h.handleEvent({ ...chat, simulated: true });
  h.resetCooldowns();
  h.handleEvent(chat);
  assert.equal(h.queue.length, 4);
  assert.deepEqual(h.skipped, ['same message repeated by this person within 5 minutes']);
});

test('muting and editing moderation settings take effect immediately without consuming cooldowns', () => {
  const h = harness();
  h.mute(true);
  h.handleEvent(chat);
  h.mute(false);
  h.settings.common.blockedWords.push('hello');
  h.handleEvent(chat);
  h.settings.common.blockedWords.length = 0;
  h.handleEvent(chat);
  h.handleEvent({ ...chat, text: 'Hello @host' });
  assert.deepEqual(h.skipped, ['Mute is on', 'name or message has a blocked word']);
  assert.deepEqual(h.queue.map(item => item.rank), [RANK.chat, RANK.mention]);
});

test('an unavailable catalogue cannot swallow an announcement', () => {
  const h = harness(() => { throw new Error('catalogue unavailable'); });
  h.handleEvent({platform:'tiktok',kind:'gift',user:'Viewer',giftName:'Star',count:3,simulated:true});
  assert.equal(h.queue[0].text, 'Thank you Viewer for 3 Star');
});

test('TikTok thanks four distinct senders by value and keeps large gifts and house elevations individual', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const h = harness();
  h.settings.tiktok.giftRules.push(
    {name:'Perfume',tpl:'You make me smell well today',speak:true,sound:''},
    {name:'Whale diving',tpl:'Look at that diving whale!',speak:true,sound:''},
  );
  h.settings.tiktok.tiers = [];
  const gift = (user, total, giftName = 'Star') =>
    h.handleEvent({platform:'tiktok',kind:'gift',user,userId:user,total,giftName});
  gift('Rose Fan', 1);
  gift('Ada', 100, 'Perfume');
  gift('John', 50, 'Hat and Mustache');
  t.mock.timers.tick(1200);
  gift('Tunde', 200);
  gift('Ada', 205);
  gift('Kim', 25);
  gift('Whale Fan', 2000, 'Whale diving');
  gift('Big Fan', 500);
  gift('Huge Fan', 2100);
  h.handleEvent({platform:'tiktok',kind:'rush',user:'Bode',total:2500});
  assert.deepEqual(h.queue.map(item => item.rank), [GIFT_RANK.major, GIFT_RANK.individual, GIFT_RANK.major, GIFT_RANK.rush]);
  assert.match(h.queue[0].text, /Whale Fan.*Look at that diving whale/);
  assert.match(h.queue[2].text, /Huge Fan.*2,100 diamonds/);
  assert.match(h.queue[3].text, /Bode is elevating the house/);
  t.mock.timers.tick(1300);
  assert.equal(h.queue[4].text, 'Ada, Tunde, John, Kim, thank you so much for the gifts!');
  gift('Ada', 100, 'Perfume');
  t.mock.timers.tick(2500);
  assert.equal(h.queue[5].text, 'You make me smell well today');
  gift('John', 50);
  h.clearGifts();
  t.mock.timers.tick(2500);
  assert.equal(h.queue.length, 6);
});

test('the saved individual gift cutoff applies at the exact diamond value', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  assert.equal(buildSettings({}).tiktok.individualGiftDiamonds, 500);
  assert.equal(buildSettings({ tiktok: { individualGiftDiamonds: 0 } }).tiktok.individualGiftDiamonds, 500);
  for (const cutoff of [100, 200, 500]) {
    const h = harness();
    h.settings.tiktok.individualGiftDiamonds = buildSettings({
      tiktok: { individualGiftDiamonds: cutoff },
    }).tiktok.individualGiftDiamonds;
    const gift = { platform: 'tiktok', kind: 'gift', giftName: 'Rose', user: 'Ada' };
    h.handleEvent({ ...gift, total: cutoff - 1 });
    assert.equal(h.queue.length, 0);
    h.handleEvent({ ...gift, total: cutoff });
    assert.deepEqual(h.queue.map(item => item.rank), [GIFT_RANK.individual]);
    h.clearGifts();
  }
});

test('a slow voice keeps only the newest waiting small-gift thank-you and reads a major gift first', t => {
  const spoken = [];
  const element = () => ({ append() {}, replaceChildren() {} });
  t.mock.method(globalThis, 'setTimeout', () => 1);
  t.mock.method(globalThis, 'clearTimeout', () => {});
  const globals = {
    document: { getElementById: element, createElement: element, body: { classList: { add() {}, remove() {} } } },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: { speak: utterance => spoken.push(utterance), getVoices: () => [], cancel() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  t.after(() => Object.keys(globals).forEach(key => Reflect.deleteProperty(globalThis, key)));
  const playback = createPlayback({
    C: buildSettings({ common: { engine: 'browser' } }).common,
    isMuted: () => false, clog() {}, noteSkip() {}, overflow() {},
  });
  const gift = { platform: 'tiktok', kind: 'gift', deadline: Date.now() + 30_000 };
  playback.enqueue('In progress');
  for (let index = 0; index < 200; index++) {
    playback.enqueue(`Group ${index}`, RANK.gift, '', { ...gift, replaceableGift: true });
  }
  playback.enqueue('Major gift', GIFT_RANK.major, '', gift);
  spoken[0].onend();
  spoken[1].onend();
  spoken[2].onend();
  assert.deepEqual(spoken.map(item => item.text), ['In progress', 'Major gift', 'Group 199']);
  assert.equal(playback.isIdle(), true);
});

// Announcement traces represent grouped events or spoken output, not raw packets.
// Each tuple is [relative milliseconds, kind, anonymous viewer, optional count].
const traces = JSON.parse(readFileSync(new URL('../qa/replays.json', import.meta.url), 'utf8'));
for (const {name,platform,steps,expected} of traces.filter(row => row.platform)) {
  test('announcements: ' + name, t => {
    t.mock.timers.enable({apis:['setTimeout','Date'], now: 1_000_000});
    const h = harness();
    h.settings.tiktok.rules.chat.on = true;
    h.settings.tiktok.hidden = h.settings.tiktok.hidden.filter(k => k !== 'chat');
    for (const [index,[gap,kind,id,count = 1]] of steps.entries()) {
      // Large single jumps can fire the four-second welcome timer after its
      // entire 30-second expiry window. Advance through the intermediate ticks.
      for (let left = gap; left > 0; left -= 100) t.mock.timers.tick(Math.min(left, 100));
      if (kind === 'mute' || kind === 'unmute') {
        h.mute(kind === 'mute');
        h.clearJoins();
        h.clearGifts();
        continue;
      }
      if (kind === 'disconnect') {
        h.clearJoins();
        h.clearGifts();
        h.resetCooldowns();
        continue;
      }
      h.handleEvent({ platform, kind, user: 'Viewer ' + id, userId: String(id), giftName:'Star',
        shares:count, count, text:'Sample message ' + index, receivedAt:Date.now() });
    }
    t.mock.timers.tick(5000);
    assert.deepEqual(h.queue.map(item => item.kind), expected);
    assert.deepEqual(h.queue.map(item => item.rank), expected.map(kind => kind === 'rush' && platform === 'tiktok' ? GIFT_RANK.rush : RANK[kind]));
    assert.ok(h.queue.every(item => item.text.trim().length > 0));
  });
}
