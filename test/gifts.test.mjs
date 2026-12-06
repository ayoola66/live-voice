import test from 'node:test';
import assert from 'node:assert/strict';
import { pickGiftRule, reachedTier, ownRow } from '../public/gifts.mjs';

const S = {
  tiers: [{ min: 50, tpl: 'fifty plus' }, { min: 100, tpl: 'hundred plus' }, { min: 1000, tpl: 'thousand plus' }],
  giftRules: [
    { name: 'Money Gun', sound: 'builtin:coin', speak: true, tpl: 'Money Gun? Take it!' },
    { name: 'Corgi', sound: 'builtin:coin', speak: true, tpl: 'Shakey bum bum dog' },
    { name: '', sound: 'x', speak: true, tpl: 'blank row must never match' },
  ],
};

test('the reported case: Money Gun worth 500 uses the Money Gun row, not the "100 plus" tier', () => {
  const r = pickGiftRule(S, { kind: 'gift', giftName: 'Money Gun', total: 500 });
  assert.equal(r.pick.tpl, 'Money Gun? Take it!');
  assert.equal(r.row.name, 'Money Gun');
  assert.equal(r.tier, null);
  assert.equal(r.reached.min, 100);   // still reported, so the Log can say the row was used instead
});

test('a gift with a row wins at any value, including one that reaches the top tier', () => {
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: 'Corgi', total: 29999 }).pick.tpl, 'Shakey bum bum dog');
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: 'Corgi', total: 1 }).pick.tpl, 'Shakey bum bum dog');
});

test('a gift with no row of its own still gets the tier its value reaches (highest wins)', () => {
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: 'Tropical Mask', total: 299 }).pick.tpl, 'hundred plus');
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: 'Rose', total: 500 }).pick.tpl, 'hundred plus');
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: 'Galaxy', total: 1000 }).pick.tpl, 'thousand plus');
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: 'Galaxy', total: 50 }).pick.tpl, 'fifty plus');
});

test('below every tier and with no row: nothing is picked, so the general Gifts rule is used', () => {
  const r = pickGiftRule(S, { kind: 'gift', giftName: 'Rosa', total: 30 });
  assert.equal(r.pick, null);
  assert.equal(r.reached, null);
});

test('names match ignoring case and spaces; a blank gift name matches nothing', () => {
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: '  money gun ', total: 500 }).row.name, 'Money Gun');
  assert.equal(ownRow(S, 'CORGI').name, 'Corgi');
  assert.equal(ownRow(S, ''), null);
  assert.equal(ownRow(S, undefined), null);
  assert.equal(ownRow(S, '   '), null);
});

test('a name that only partly matches a row does not use it', () => {
  assert.equal(ownRow(S, 'Money Gun Deluxe'), null);
  assert.equal(pickGiftRule(S, { kind: 'gift', giftName: 'Money Gun Deluxe', total: 500 }).pick.tpl, 'hundred plus');
});

test('a gift rush has no gift name, so rows are ignored and only tiers can apply', () => {
  assert.equal(pickGiftRule(S, { kind: 'rush', giftName: 'Money Gun', total: 500 }).pick.tpl, 'hundred plus');
  assert.equal(pickGiftRule(S, { kind: 'rush', giftName: 'Money Gun', total: 5 }).pick, null);
});

test('events that are not gifts never pick a row or a tier, whatever their numbers are', () => {
  for (const kind of ['chat', 'join', 'follow', 'share', 'powershare', 'like', 'subscribe']) {
    assert.deepEqual(pickGiftRule(S, { kind, giftName: 'Money Gun', total: 5000 }), { row: null, tier: null, reached: null, pick: null }, kind);
  }
});

test('settings with no tiers, no rows, or junk values do not break', () => {
  assert.equal(pickGiftRule({}, { kind: 'gift', giftName: 'Rose', total: 999 }).pick, null);
  assert.equal(pickGiftRule({ tiers: [{ min: 0, tpl: 'zero' }, { min: 'abc' }, {}] }, { kind: 'gift', giftName: 'Rose', total: 5 }).pick, null); // min 0 / junk never match
  assert.equal(reachedTier(S, undefined), null);
  assert.equal(reachedTier(S, '120').min, 100);   // a total that arrives as text
});

test('a row set to say nothing out loud still wins (its sound is the point)', () => {
  const quiet = { giftRules: [{ name: 'Rose', sound: 'builtin:coin', speak: false, tpl: '' }], tiers: [{ min: 10, tpl: 'ten plus', speak: true }] };
  const r = pickGiftRule(quiet, { kind: 'gift', giftName: 'Rose', total: 500 });
  assert.equal(r.pick.speak, false);
  assert.equal(r.pick.sound, 'builtin:coin');
});
