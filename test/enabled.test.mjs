import test from 'node:test';
import assert from 'node:assert/strict';
import { isEnabled, setEnabled, syncEnabled } from '../public/enabled.mjs';

const make = (on = {}, hidden = []) => ({
  hidden: [...hidden],
  rules: Object.fromEntries(['join', 'gift', 'chat', 'like'].map((k) => [k, { on: on[k] ?? true, tpl: 'x', sound: '' }])),
});

test('a kind is enabled only when its switch is on and it is not hidden', () => {
  const S = make({ like: false }, ['gift']);
  assert.equal(isEnabled(S, 'join'), true);
  assert.equal(isEnabled(S, 'like'), false);   // switched off
  assert.equal(isEnabled(S, 'gift'), false);   // hidden
  assert.equal(isEnabled(S, 'nope'), false);   // unknown kind
  assert.equal(isEnabled({ rules: {} }, 'chat'), false);
});

test('turning a kind off sets the switch and lists it as hidden, once', () => {
  const S = make();
  setEnabled(S, 'chat', false);
  setEnabled(S, 'chat', false);                // pressing twice changes nothing more
  assert.equal(S.rules.chat.on, false);
  assert.deepEqual(S.hidden, ['chat']);
  assert.equal(isEnabled(S, 'chat'), false);
});

test('turning it back on restores both, and leaves the other kinds alone', () => {
  const S = make({}, []);
  setEnabled(S, 'chat', false); setEnabled(S, 'join', false);
  setEnabled(S, 'chat', true);
  assert.equal(S.rules.chat.on, true);
  assert.deepEqual(S.hidden, ['join']);
  assert.equal(isEnabled(S, 'chat'), true);
  assert.equal(isEnabled(S, 'join'), false);
});

test('turning on a kind that was off since the start works (the switch is the one source of truth)', () => {
  const S = syncEnabled(make({ chat: false }, []));
  assert.equal(isEnabled(S, 'chat'), false);
  setEnabled(S, 'chat', true);
  assert.equal(isEnabled(S, 'chat'), true);
});

test('setEnabled ignores a kind the platform does not have', () => {
  const S = make();
  setEnabled(S, 'subscribe', false);
  assert.deepEqual(S.hidden, []);
  assert.equal(S.rules.subscribe, undefined);
});

test('syncEnabled: old saves where the two disagreed become one answer (off wins)', () => {
  const S = syncEnabled(make({ like: false, chat: true, gift: true }, ['chat', 'bogus']));
  assert.equal(S.rules.like.on, false);        // was off, not hidden -> off
  assert.equal(S.rules.chat.on, false);        // was on but hidden -> off, so it no longer talks
  assert.equal(S.rules.gift.on, true);
  assert.deepEqual([...S.hidden].sort(), ['chat', 'like']);   // stale "bogus" dropped
});

test('syncEnabled leaves an all-on setup all on, and copes with missing parts', () => {
  const S = syncEnabled(make());
  assert.deepEqual(S.hidden, []);
  assert.ok(Object.values(S.rules).every((r) => r.on));
  assert.deepEqual(syncEnabled({ rules: { a: { on: true } } }).hidden, []);
  assert.deepEqual(syncEnabled({ hidden: 'oops', rules: { a: { on: false } } }).hidden, ['a']);
});
