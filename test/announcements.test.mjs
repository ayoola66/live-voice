import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnnouncements } from '../public/announcements.mjs';
import { buildSettings } from '../public/settings.mjs';
import { PlaybackWindow } from '../public/timing.mjs';
import { RANK } from '../public/playback.mjs';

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
  h.handleEvent({platform:'tiktok',kind:'gift',user:'Viewer',giftName:'Star',count:3});
  assert.equal(h.queue[0].text, 'Thank you Viewer for 3 Star');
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
        continue;
      }
      if (kind === 'disconnect') {
        h.clearJoins();
        h.resetCooldowns();
        continue;
      }
      h.handleEvent({ platform, kind, user: 'Viewer ' + id, userId: String(id), giftName:'Star',
        shares:count, count, text:'Sample message ' + index, receivedAt:Date.now() });
    }
    t.mock.timers.tick(5000);
    assert.deepEqual(h.queue.map(item => item.kind), expected);
    assert.deepEqual(h.queue.map(item => item.rank), expected.map(kind => RANK[kind]));
    assert.ok(h.queue.every(item => item.text.trim().length > 0));
  });
}
