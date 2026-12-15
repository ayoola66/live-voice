import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnnouncements } from '../public/announcements.mjs';
import { buildSettings } from '../public/settings.mjs';
import { PlaybackWindow } from '../public/timing.mjs';
import { RANK } from '../public/playback.mjs';

function harness() {
  const queue = [];
  const skipped = [];
  let muted = false;
  const settings = buildSettings({});
  const events = createAnnouncements({
    settings, playbackWindow: new PlaybackWindow(),
    enqueue: (text, rank) => queue.push({ text, rank }),
    noteSkip: reason => skipped.push(reason),
    isMuted: () => muted,
    mentionsMe: (_, text) => text?.includes('@host'),
    rememberGift() {}, logEvent() {}, countHidden() {}, clog() {},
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
