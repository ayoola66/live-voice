import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveSession } from '../public/session.mjs';

const connected = {state: 'connected', platform: 'tiktok', owner: 'first'};
const event = {platform: 'tiktok', owner: 'first', kind: 'follow', user: 'Viewer'};

test('status replay preserves counters and does not repeat the connection announcement', () => {
  const live = new LiveSession('first');
  assert.equal(live.transition(connected).announce, true);
  assert.equal(live.receive(event), true);
  assert.deepEqual(live.transition(connected), {stop: false, announce: false});
  assert.equal(live.events, 1);
});

test('ownership transfer stops playback and rejects delayed events from previous sessions', () => {
  const live = new LiveSession('first');
  live.transition(connected);
  live.receive(event);
  assert.equal(live.transition({...connected, owner: 'second'}).stop, true);
  assert.equal(live.receive(event), false);
  assert.equal(live.receive({...event, platform: 'youtube', owner: 'second'}), false);
  assert.equal(live.events, 0);
  assert.equal(live.receive({...event, owner: 'second'}), false);
  assert.equal(live.events, 1);
});

test('loss of connection clears platform timing and silences late events', () => {
  const live = new LiveSession('first');
  live.transition({...connected, platform: 'youtube'});
  live.pulse = {polls: 1};
  assert.equal(live.transition({state: 'error', platform: null, owner: null}).stop, true);
  assert.equal(live.pulse, null);
  assert.equal(live.receive({...event, platform: 'youtube'}), false);
  assert.equal(live.events, 0);
});
