'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventFlow, normalizeOpts, SHARE_MAX_MS, GIFT_MAX_MS, MAX_PARKED } = require('../lib/flow');

// A flow on a fake clock, collecting what it would say.
function setup(optsIn = {}) {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const out = [], logs = [];
  const opts = { ...optsIn };
  const flow = new EventFlow({ emit: (kind, user, extra) => out.push({ kind, user, ...extra }), log: (level, src, msg) => logs.push({ level, msg }), opts: () => opts });
  const tick = (ms) => test.mock.timers.tick(ms);
  return { flow, out, logs, opts, tick, kinds: () => out.map((e) => e.kind) };
}
const nameOf = (d) => d.user?.nickname;
const user = (name, id = 'id-' + name) => ({ nickname: name, userId: id, uniqueId: name.toLowerCase() });
// raw TikTok-shaped events
const gift = (from, { to, giftName = 'Rose', diamonds = 1, count = 1, type = 0, end = 0, id = '5655' } = {}) => ({
  user: user(from), giftId: id, gift: { name: giftName, type, diamondCount: diamonds }, repeatCount: count, repeatEnd: end,
  ...(to ? { toUser: user(to) } : {}),
});
const share = (from) => ({ user: user(from) });
const chat = (from) => ({ user: user(from) });

test.afterEach(() => test.mock.timers.reset());

// ---------------------------------------------------------------- options
test('options: defaults, clamping, and off switches', () => {
  const d = normalizeOpts({});
  assert.deepEqual([d.shareWaitMs, d.powerShareAt, d.giftGatherMs, d.rushRecipients], [5000, 10, 3000, 3]);
  const x = normalizeOpts({ shareWaitSec: 9999, powerShareAt: -4, giftGatherSec: 'abc', rushRecipients: 1, host: '@HostOne ' });
  assert.equal(x.shareWaitMs, 60000);            // capped
  assert.equal(x.powerShareAt, 0);               // negative = off
  assert.equal(x.giftGatherMs, 3000);            // junk falls back to the default
  assert.equal(x.rushRecipients, 2);             // 1 would make every gift a rush
  assert.equal(x.host, 'hostone');
  assert.equal(normalizeOpts({ shareWaitSec: 0 }).shareWaitMs, 0);
  assert.equal(normalizeOpts({ rushRecipients: 0 }).rushRecipients, 0);
  assert.equal(normalizeOpts(null).shareWaitMs, 5000);
  assert.equal(normalizeOpts({ giftGatherSec: '' }).giftGatherMs, 3000);
});

// ---------------------------------------------------------------- shares
test('share: one share is spoken once, after 5 seconds of quiet, not before', () => {
  const t = setup();
  t.flow.share(share('Ada'), nameOf);
  t.tick(4999);
  assert.equal(t.out.length, 0);
  t.tick(1);
  assert.deepEqual(t.out, [{ receivedAt: 0, kind: 'share', user: 'Ada', shares: 1 }]);
});

test('share: 5 shares by one person in a row are thanked once, as a plain share', () => {
  const t = setup();
  for (let i = 0; i < 5; i++) { t.flow.share(share('Ada'), nameOf); t.tick(1000); }
  assert.equal(t.out.length, 0);          // still inside the quiet period after the last one
  t.tick(4000);
  assert.deepEqual(t.out, [{ receivedAt: 0, kind: 'share', user: 'Ada', shares: 5 }]);
});

test('share: 9 is a plain share, 10 is a power share (boundary)', () => {
  for (const [n, kind] of [[9, 'share'], [10, 'powershare'], [11, 'powershare'], [60, 'powershare']]) {
    const t = setup();
    for (let i = 0; i < n; i++) { t.flow.share(share('Ada'), nameOf); t.tick(200); }
    t.tick(5000);
    assert.deepEqual(t.out.map((e) => [e.kind, e.shares]), [[kind, n]], `${n} shares`);
    test.mock.timers.reset();
  }
});

test('share: the wait restarts with every share, so a slow power share is still one event', () => {
  const t = setup();
  for (let i = 0; i < 12; i++) { t.flow.share(share('Ada'), nameOf); t.tick(4900); } // never quiet for 5s
  assert.equal(t.out.length, 0);
  t.tick(5000);
  assert.deepEqual(t.out.map((e) => [e.kind, e.shares]), [['powershare', 12]]);
});

test('share: shares more than 5 seconds apart are separate thank-yous', () => {
  const t = setup();
  t.flow.share(share('Ada'), nameOf); t.tick(5000);
  t.flow.share(share('Ada'), nameOf); t.tick(5000);
  assert.deepEqual(t.out.map((e) => [e.kind, e.shares]), [['share', 1], ['share', 1]]);
});

test('share: different people are counted separately, even when they share at the same time', () => {
  const t = setup();
  for (let i = 0; i < 12; i++) { t.flow.share(share('Ada'), nameOf); if (i < 2) t.flow.share(share('Sam'), nameOf); t.tick(100); }
  t.tick(5000);
  const byUser = Object.fromEntries(t.out.map((e) => [e.user, [e.kind, e.shares]]));
  assert.deepEqual(byUser, { Ada: ['powershare', 12], Sam: ['share', 2] });
});

test('share: a burst that never stops is spoken after 90 seconds and the next burst starts fresh', () => {
  const t = setup();
  const n0 = 95;
  for (let i = 0; i < n0; i++) { t.flow.share(share('Ada'), nameOf); t.tick(1000); } // 95 s of sharing, a share every second
  assert.equal(t.out.length >= 1, true);
  assert.equal(t.out[0].kind, 'powershare');
  assert.ok(t.out[0].shares >= 85 && t.out[0].shares <= 91, `first burst ${t.out[0].shares}`);
  t.tick(5000);
  const total = t.out.reduce((n, e) => n + e.shares, 0);
  assert.equal(total, n0);                // nothing lost, nothing counted twice
  assert.ok(SHARE_MAX_MS === 90000);
});

test('share: shareWaitSec 0 speaks every share at once and cannot detect power sharing', () => {
  const t = setup({ shareWaitSec: 0 });
  for (let i = 0; i < 12; i++) t.flow.share(share('Ada'), nameOf);
  assert.equal(t.out.length, 12);
  assert.ok(t.out.every((e) => e.kind === 'share'));
});

test('share: powerShareAt 0 means never a power share; the threshold is read live', () => {
  const t = setup({ powerShareAt: 0 });
  for (let i = 0; i < 30; i++) t.flow.share(share('Ada'), nameOf);
  t.tick(5000);
  assert.deepEqual(t.kinds(), ['share']);
  t.opts.powerShareAt = 3;                // changed in the settings while live
  for (let i = 0; i < 3; i++) t.flow.share(share('Ada'), nameOf);
  t.tick(5000);
  assert.deepEqual(t.kinds(), ['share', 'powershare']);
});

test('share: a share with no name still works (nameless account)', () => {
  const t = setup();
  t.flow.share({}, () => undefined);
  t.tick(5000);
  assert.deepEqual(t.out, [{ receivedAt: 0, kind: 'share', user: undefined, shares: 1 }]);
});

// ---------------------------------------------------------------- gifts, single and rush
test('gift: a single gift is spoken once after the gather wait, with its value', () => {
  const t = setup();
  t.flow.gift(gift('Ada', { giftName: 'Galaxy', diamonds: 1000, count: 2 }), nameOf);
  t.tick(2999);
  assert.equal(t.out.length, 0);
  t.tick(1);
  assert.deepEqual(t.out, [{ receivedAt: 0, kind: 'gift', user: 'Ada', userId: 'id-Ada', giftName: 'Galaxy', count: 2, diamonds: 1000, total: 2000, to: '' }]);
});

test('gift: giftGatherSec 0 speaks at once', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift(gift('Ada'), nameOf);
  assert.equal(t.out.length, 1);
});

test('rush: gifts to the host and two guests are one "rush", not three thank-yous', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);                          // host (no recipient given)
  t.tick(300); t.flow.gift(gift('Ada', { to: 'Maria' }), nameOf);
  t.tick(300); t.flow.gift(gift('Ada', { to: 'Chidi' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.out, [{ receivedAt: 0, kind: 'rush', user: 'Ada', recipients: 3, count: 3, total: 3, giftName: 'Rose' }]);
});

test('rush: three guests and no gift to the host also counts', () => {
  const t = setup();
  for (const to of ['Maria', 'Chidi', 'Lena']) t.flow.gift(gift('Ada', { to }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['rush']);
  assert.equal(t.out[0].recipients, 3);
});

test('rush: ten boxes, mixed gifts: counts and diamonds are added up, name says "gifts"', () => {
  const t = setup();
  const to = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9'];
  t.flow.gift(gift('Ada', { giftName: 'Rose', diamonds: 1 }), nameOf);
  to.forEach((x, i) => t.flow.gift(gift('Ada', { to: x, giftName: i % 2 ? 'Rose' : 'Doughnut', diamonds: i % 2 ? 1 : 30 }), nameOf));
  t.tick(3000);
  assert.equal(t.out.length, 1);
  assert.deepEqual(t.out[0], { receivedAt: 0, kind: 'rush', user: 'Ada', recipients: 10, count: 10, total: 1 + 30 * 5 + 4, giftName: 'gifts' });
});

test('rush: only two different people is not a rush; each gift is thanked, in order', () => {
  const t = setup();
  t.flow.gift(gift('Ada', { giftName: 'Rose' }), nameOf);
  t.flow.gift(gift('Ada', { to: 'Maria', giftName: 'Doughnut' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.out.map((e) => [e.kind, e.giftName, e.to]), [['gift', 'Rose', ''], ['gift', 'Doughnut', 'Maria']]);
});

test('rush: many gifts to the same person is not a rush', () => {
  const t = setup();
  for (let i = 0; i < 8; i++) t.flow.gift(gift('Ada', { to: 'Maria' }), nameOf);
  t.tick(3000);
  assert.equal(t.kinds().filter((k) => k === 'rush').length, 0);
  assert.equal(t.out.length, 8);
});

test('rush: the host counts once however it is written (no recipient, @username, or numeric id)', () => {
  const t = setup({ host: 'HostOne' });
  t.flow.gift(gift('Ada'), nameOf);                                                       // nothing given
  t.flow.gift({ ...gift('Ada'), toUser: { nickname: 'Coach', uniqueId: 'hostone', userId: '777' } }, nameOf); // the host by username
  t.flow.gift({ ...gift('Ada'), toUser: { nickname: 'Coach', userId: '777' } }, nameOf); // the host by the id learned just now
  t.flow.gift(gift('Ada', { to: 'Maria' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift', 'gift']); // two people only: host + Maria
});

test('rush: a gift with recipient fields in other shapes still counts as a different person', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.gift({ ...gift('Ada'), receiverUserId: '901' }, nameOf);
  t.flow.gift({ ...gift('Ada'), toMemberId: '902', toMemberNickname: 'Lena' }, nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['rush']);
});

test('rush: an empty or "0" recipient is read as the host, not as a new person', () => {
  const t = setup();
  t.flow.gift({ ...gift('Ada'), toMemberId: '0', receiverUserId: '' }, nameOf);
  t.flow.gift({ ...gift('Ada'), toUser: { userId: '0', uniqueId: '', nickname: '' } }, nameOf);
  t.flow.gift({ ...gift('Ada'), toMemberId: '' }, nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift']);
});

test('rush: gifts from different senders never mix', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.gift(gift('Sam', { to: 'Maria' }), nameOf);
  t.flow.gift(gift('Lee', { to: 'Chidi' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.out.map((e) => e.kind), ['gift', 'gift', 'gift']);
});

test('rush: two senders rushing at once each get their own single rush', () => {
  const t = setup();
  for (const to of ['X', 'Y', 'Z']) { t.flow.gift(gift('Ada', { to }), nameOf); t.flow.gift(gift('Sam', { to }), nameOf); }
  t.tick(3000);
  assert.deepEqual(t.out.map((e) => [e.kind, e.user]).sort(), [['rush', 'Ada'], ['rush', 'Sam']]);
});

test('rush: the wait slides: gifts closer than 3s together are one burst, further apart are separate', () => {
  let t = setup();
  t.flow.gift(gift('Ada'), nameOf); t.tick(2500);
  t.flow.gift(gift('Ada', { to: 'B' }), nameOf); t.tick(2500);
  t.flow.gift(gift('Ada', { to: 'C' }), nameOf); t.tick(3000);
  assert.deepEqual(t.kinds(), ['rush']);
  test.mock.timers.reset();

  t = setup();
  t.flow.gift(gift('Ada'), nameOf); t.tick(3000);
  t.flow.gift(gift('Ada', { to: 'B' }), nameOf); t.tick(3000);
  t.flow.gift(gift('Ada', { to: 'C' }), nameOf); t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift']);
});

test('rush: a gift stream that never pauses is cut at 15 seconds, nothing is lost', () => {
  const t = setup();
  let sent = 0;
  for (let i = 0; i < 40; i++) { t.flow.gift(gift('Ada', { to: 'P' + (i % 4) }), nameOf); sent++; t.tick(1000); }
  t.tick(3000);
  const spoken = t.out.reduce((n, e) => n + (e.kind === 'rush' ? e.count : e.count), 0);
  assert.equal(spoken, sent);
  assert.ok(t.out.length >= 2, 'cut into more than one event');
  assert.ok(GIFT_MAX_MS === 15000);
});

test('rush: rushRecipients is read live; 0 turns the rush off and speaks gifts at once', () => {
  const t = setup({ rushRecipients: 0 });
  for (const to of ['A', 'B', 'C']) t.flow.gift(gift('Ada', { to }), nameOf);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift']);   // no waiting either
  t.opts.rushRecipients = 4; t.opts.giftGatherSec = 3;
  for (const to of ['A', 'B', 'C']) t.flow.gift(gift('Sam', { to }), nameOf);
  t.tick(3000);
  assert.equal(t.kinds().slice(3).join(), 'gift,gift,gift'); // 3 people, needs 4
});

test('rush: a gift without a name is still handled and logs a warning', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift({ user: user('Ada'), repeatCount: 1, gift: {} }, nameOf);
  assert.equal(t.out[0].giftName, 'a gift');
  assert.ok(t.logs.some((l) => l.level === 'warn' && /without a name/.test(l.msg)));
});

// ---------------------------------------------------------------- streaks (existing behaviour, kept)
test('streak: taps are held, then spoken once with the final count when TikTok says the streak ended', () => {
  const t = setup({ giftGatherSec: 0 });
  for (let n = 1; n <= 3; n++) { t.flow.gift(gift('Ada', { type: 1, count: n }), nameOf); t.tick(600); }
  assert.equal(t.out.length, 0);
  t.flow.gift(gift('Ada', { type: 1, count: 3, end: 1 }), nameOf);
  assert.deepEqual(t.out.map((e) => [e.kind, e.count, e.total]), [['gift', 3, 3]]);
  t.tick(70000);
  assert.equal(t.out.length, 1);   // the fallback never fires afterwards
});

test('streak: with no end signal, the last count is spoken after 6 seconds of quiet, once', () => {
  const t = setup({ giftGatherSec: 0 });
  for (let n = 1; n <= 4; n++) { t.flow.gift(gift('Ada', { type: 1, count: n }), nameOf); t.tick(1000); }
  t.tick(4999);
  assert.equal(t.out.length, 0);
  t.tick(1);
  assert.deepEqual(t.out.map((e) => [e.count]), [[4]]);
  t.flow.gift(gift('Ada', { type: 1, count: 4, end: 1 }), nameOf);   // the late end event
  assert.equal(t.out.length, 1);
  assert.ok(t.logs.some((l) => /Late end-of-streak/.test(l.msg)));
});

test('streak: a new streak after an announced one is spoken again', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift(gift('Ada', { type: 1, count: 2 }), nameOf); t.tick(6000);
  t.flow.gift(gift('Ada', { type: 1, count: 1 }), nameOf); t.tick(6000);
  assert.deepEqual(t.out.map((e) => e.count), [2, 1]);
});

test('streak: taps to two different people are two streaks, even when TikTok sends no end signal', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift(gift('Ada', { type: 1, count: 5 }), nameOf);                 // to the host
  t.tick(500);
  t.flow.gift(gift('Ada', { type: 1, count: 2, to: 'Maria' }), nameOf);    // to a guest, same gift, same sender
  t.tick(6000);
  assert.deepEqual(t.out.map((e) => [e.count, e.to]).sort(), [[2, 'Maria'], [5, '']]); // neither is lost
});

test('streak: two streaks to different people that both end normally keep their own counts', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift(gift('Ada', { type: 1, count: 4 }), nameOf);
  t.flow.gift(gift('Ada', { type: 1, count: 2, to: 'Maria' }), nameOf);
  t.flow.gift(gift('Ada', { type: 1, count: 4, end: 1 }), nameOf);
  t.flow.gift(gift('Ada', { type: 1, count: 2, to: 'Maria', end: 1 }), nameOf);
  assert.deepEqual(t.out.map((e) => [e.count, e.to]), [[4, ''], [2, 'Maria']]);
});

test('streak: tap streaks to several people end up as one rush', () => {
  const t = setup();
  for (const to of [undefined, 'B', 'C', 'D']) t.flow.gift(gift('Ada', { type: 1, count: 3, to }), nameOf);
  for (const to of [undefined, 'B', 'C', 'D']) t.flow.gift(gift('Ada', { type: 1, count: 3, to, end: 1 }), nameOf);
  assert.equal(t.out.length, 0);          // still gathering
  t.tick(3000);
  assert.deepEqual(t.out.map((e) => [e.kind, e.recipients, e.count, e.total]), [['rush', 4, 12, 12]]);
});

// ---------------------------------------------------------------- comments wait for the sender's gift
test('chat: a comment with nothing pending is spoken at once', () => {
  const t = setup();
  t.flow.chat(chat('Ada'), nameOf, 'hello');
  assert.deepEqual(t.out, [{ receivedAt: 0, kind: 'chat', user: 'Ada', userId: 'id-Ada', text: 'hello' }]);
});

test('chat: a comment sent while the same person\'s gift is waiting comes out after the gift', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'first');
  t.flow.chat(chat('Ada'), nameOf, 'second');
  assert.equal(t.out.length, 0);
  t.tick(3000);
  assert.deepEqual(t.out.map((e) => e.kind + ':' + (e.text || e.giftName)), ['gift:Rose', 'chat:first', 'chat:second']);
});

test('chat: also held behind a gift streak that is still running, and released after it', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift(gift('Ada', { type: 1, count: 1 }), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'love this');
  assert.equal(t.out.length, 0);
  t.flow.gift(gift('Ada', { type: 1, count: 3, end: 1 }), nameOf);
  assert.deepEqual(t.out.map((e) => e.kind), ['gift', 'chat']);
});

test('chat: held behind a streak, then the gather wait, then released in order', () => {
  const t = setup();
  t.flow.gift(gift('Ada', { type: 1, count: 2 }), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'wow');
  t.flow.gift(gift('Ada', { type: 1, count: 2, end: 1 }), nameOf);
  assert.equal(t.out.length, 0);           // the gift is now in the gather wait, the comment still waits
  t.tick(3000);
  assert.deepEqual(t.out.map((e) => e.kind), ['gift', 'chat']);
});

test('chat: a comment during a rush is read after the rush thank-you', () => {
  const t = setup();
  for (const to of ['A', 'B', 'C']) t.flow.gift(gift('Ada', { to }), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'blessings');
  t.tick(3000);
  assert.deepEqual(t.out.map((e) => e.kind), ['rush', 'chat']);
});

test('chat: other people\'s comments are never held by someone else\'s gift', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.chat(chat('Sam'), nameOf, 'hi');
  assert.deepEqual(t.kinds(), ['chat']);
});

test('chat: a comment that arrives after the gift has been spoken is not held', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf); t.tick(3000);
  t.flow.chat(chat('Ada'), nameOf, 'late');
  assert.deepEqual(t.kinds(), ['gift', 'chat']);
});

test('chat: an announced streak that is only remembered (for late end events) does not hold comments', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift(gift('Ada', { type: 1, count: 2 }), nameOf); t.tick(6000);
  t.flow.chat(chat('Ada'), nameOf, 'ok');
  assert.deepEqual(t.kinds(), ['gift', 'chat']);
});

test('chat: when a person floods comments while their gift waits, the oldest go out rather than get lost', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  for (let i = 0; i < MAX_PARKED + 3; i++) t.flow.chat(chat('Ada'), nameOf, 'c' + i);
  assert.equal(t.out.length, 3);                    // the 3 oldest were released
  t.tick(3000);
  assert.equal(t.out.filter((e) => e.kind === 'chat').length, MAX_PARKED + 3);
  assert.equal(t.out.at(-1).text, 'c' + (MAX_PARKED + 2)); // the newest is last
});

// ---------------------------------------------------------------- housekeeping
test('clear: forgets everything waiting and cancels all timers', () => {
  const t = setup();
  t.flow.share(share('Ada'), nameOf);
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.gift(gift('Sam', { type: 1, count: 2 }), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'hi');
  t.flow.clear();
  t.tick(120000);
  assert.deepEqual(t.out, []);
  // and it works normally afterwards
  t.flow.share(share('Ada'), nameOf); t.tick(5000);
  assert.deepEqual(t.kinds(), ['share']);
});

test('the sender is told apart by id first, so two people with the same display name do not mix', () => {
  const t = setup();
  const a = { ...gift('Sam'), user: { nickname: 'Sam', userId: '1' } }, b = { ...gift('Sam', { to: 'X' }), user: { nickname: 'Sam', userId: '2' } };
  const c = { ...gift('Sam', { to: 'Y' }), user: { nickname: 'Sam', userId: '3' } };
  for (const d of [a, b, c]) t.flow.gift(d, nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift']);
});

// ---------------------------------------------------------------- found in review
const { PARK_MAX_MS } = require('../lib/flow');

test('chat: behind a gift streak that never ends, a comment is still read after 20 seconds', () => {
  const t = setup({ giftGatherSec: 0 });
  t.flow.gift(gift('Ada', { type: 1, count: 1 }), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'still here');
  for (let i = 0; i < 3; i++) { t.tick(5000); t.flow.gift(gift('Ada', { type: 1, count: 2 + i }), nameOf); } // keeps tapping, no end signal
  assert.equal(t.out.length, 0);
  t.tick(PARK_MAX_MS - 15000);                                  // 20 s since the comment was held
  assert.deepEqual(t.out.map((e) => e.kind + ':' + (e.text || '')), ['chat:still here']);
});

test('chat: the 20 second limit does not fire if the gift was thanked sooner', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'hi');
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'chat']);
  t.tick(60000);
  assert.deepEqual(t.kinds(), ['gift', 'chat']);                // nothing sent twice
});

test('host: an id learned from the room means a gift to that id is the host, never a second person', () => {
  const t = setup();
  t.flow.learnHost(['H1', '', '0', undefined]);
  t.flow.gift(gift('Ada'), nameOf);                                          // host, no recipient
  t.flow.gift({ ...gift('Ada'), toUser: { userId: 'H1', nickname: 'Host' } }, nameOf); // host by bare id
  t.flow.gift(gift('Ada', { to: 'Maria' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift']);                     // 2 people, not a rush
});

test('host: without that, the same sequence would count the host twice (why learnHost exists)', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.gift({ ...gift('Ada'), toUser: { userId: 'H1', nickname: 'Host' } }, nameOf);
  t.flow.gift(gift('Ada', { to: 'Maria' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['rush']);
});

test('host: forgotten on clear(), so the next live starts fresh', () => {
  const t = setup();
  t.flow.learnHost(['H1']);
  t.flow.clear();
  t.flow.gift({ ...gift('Ada'), toUser: { userId: 'H1', nickname: 'Old host' } }, nameOf);
  t.flow.gift(gift('Ada', { to: 'B' }), nameOf);
  t.flow.gift(gift('Ada', { to: 'C' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['rush']);                                     // H1 is just a guest now
});

test('chat: a sender with no id and no name is matched the same way for gifts and comments', () => {
  const t = setup();
  t.flow.gift({ gift: { name: 'Rose', type: 0, diamondCount: 1 }, repeatCount: 1 }, () => undefined);
  t.flow.chat({}, () => undefined, 'anyone?');
  assert.equal(t.out.length, 0);                                             // held behind the gift
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'chat']);
});

test('options: a blank string in settings means "use the default", not 0', () => {
  assert.equal(normalizeOpts({ shareWaitSec: ' ' }).shareWaitMs, 5000);
  assert.equal(normalizeOpts({ powerShareAt: '  ' }).powerShareAt, 10);
  assert.equal(normalizeOpts({ rushRecipients: '0' }).rushRecipients, 0);    // a real 0 still switches it off
});

test('clear: also cancels the comment time limit', () => {
  const t = setup();
  t.flow.gift(gift('Ada'), nameOf);
  t.flow.chat(chat('Ada'), nameOf, 'x');
  t.flow.clear();
  t.tick(120000);
  assert.deepEqual(t.out, []);
});

// ---------------------------------------------------------------- from the live log: the host was counted twice
const hostGift = (to, extra = {}) => ({ ...gift('Viewer A', { giftName: 'Finger Heart', diamonds: 5, type: 1, end: 1 }), ...(to ? { toUser: to } : {}), ...extra });
const guest = (name) => ({ nickname: name, userId: 'g-' + name, uniqueId: name.toLowerCase().replace(/\W/g, '') });

test('host: a nickname that is your username once emoji are stripped is you ("HostOne🧼💡🧠" is hostone)', () => {
  const t = setup({ host: 'hostone' });
  t.flow.gift(hostGift(), nameOf);                                                                   // no recipient: you
  t.flow.gift(hostGift({ nickname: 'HostOne🧼💡🧠', userId: '777' }), nameOf);                       // you, by nickname
  t.flow.gift(hostGift(guest('Guest B')), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift']);   // you + Sandy = 2 people, not a rush
});

// 0 indicates the implicit host, -1 the same host with a decorated name.
// Only the original sequence and relative identity relationships are retained.
for (const { name, steps, expected } of require('../qa/replays.json').filter(row => !row.platform)) {
  test('replay: ' + name, () => {
    const t = setup({ host: 'hostone' });
    for (const [op, value] of steps) {
      switch (op) {
        case 'gift': {
          const to = value === 0 ? undefined : value === -1
            ? { nickname: 'HostOne✨', userId: 'host' } : guest('Guest ' + value);
          t.flow.gift(hostGift(to), nameOf);
          break;
        }
        case 'chat': t.flow.chat(chat('Viewer A'), nameOf, 'hello'); break;
        case 'share': t.flow.share(share('Viewer A'), nameOf); break;
        case 'wait': t.tick(value); break;
        case 'disconnect': t.flow.clear(); break;
        default: assert.fail('Unknown replay instruction');
      }
    }
    assert.deepEqual(t.out.map(e => [e.kind, e.recipients || 0, e.count || e.shares || 0]), expected);
  });
}

test('host: someone whose nickname only contains your name is a guest, not you', () => {
  const t = setup({ host: 'hostone' });
  t.flow.gift(hostGift(), nameOf);
  t.flow.gift(hostGift({ nickname: 'HostOne fan 🔥', userId: '900' }), nameOf);
  t.flow.gift(hostGift({ nickname: 'not hostone', userId: '901' }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['rush']);                   // you + two different guests = 3 people
  assert.equal(t.out[0].recipients, 3);
});

test('host: once recognised by nickname, a later gift to that same id with no name is you too', () => {
  const t = setup({ host: 'hostone' });
  t.flow.gift(hostGift({ nickname: 'HostOne🧼💡🧠', userId: '777' }), nameOf);
  t.flow.gift(hostGift({ userId: '777' }), nameOf);
  t.flow.gift(hostGift(guest('Lena')), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift']);   // you + Lena
});

test('host: the match works with or without @ and capitals in the setting, and does nothing when no host is set', () => {
  for (const host of ['@HostOne', 'HostOne', ' hostone ']) {
    const t = setup({ host });
    t.flow.gift(hostGift(), nameOf);
    t.flow.gift(hostGift({ nickname: 'HostOne🧼💡🧠', userId: '777' }), nameOf);
    t.flow.gift(hostGift(guest('Lena')), nameOf);
    t.tick(3000);
    assert.deepEqual(t.kinds(), ['gift', 'gift', 'gift'], host);
    test.mock.timers.reset();
  }
  const t = setup({ host: '' });                           // no username set: nothing can be matched, so the old behaviour
  t.flow.gift(hostGift(), nameOf);
  t.flow.gift(hostGift({ nickname: 'HostOne🧼💡🧠', userId: '777' }), nameOf);
  t.flow.gift(hostGift(guest('Lena')), nameOf);
  t.tick(3000);
  assert.deepEqual(t.kinds(), ['rush']);
});

test('log: each new recipient is described once, saying whether it counted as you or a guest', () => {
  const t = setup({ host: 'hostone' });
  const a = hostGift({ nickname: 'HostOne🧼💡🧠', userId: '777', uniqueId: '' }), b = hostGift(guest('Lena'));
  for (const d of [a, b, a, b, b]) t.flow.gift(d, nameOf);
  const notes = t.logs.filter((l) => /Gift recipient:/.test(l.msg)).map((l) => l.msg);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /HostOne.*counted as you \(the host\)/);
  assert.match(notes[1], /Lena.*counted as a guest/);
  assert.equal(t.logs.filter((l) => /Gift recipient:/.test(l.msg)).length, 2);   // not repeated
  t.flow.clear(); t.flow.gift(a, nameOf);
  assert.equal(t.logs.filter((l) => /Gift recipient:/.test(l.msg)).length, 3);   // described again on the next connection
});

test('log: a gift with no recipient at all adds no recipient line', () => {
  const t = setup({ host: 'hostone' });
  t.flow.gift(hostGift(), nameOf);
  assert.equal(t.logs.filter((l) => /Gift recipient:/.test(l.msg)).length, 0);
});

test('a delayed streak and parked chat retain their independent receipt times', () => {
  const t = setup();
  t.tick(100);
  t.flow.gift(gift('Ada', { type: 1 }), nameOf);
  t.tick(300);
  t.flow.chat(chat('Ada'), nameOf, 'hello');
  t.tick(300);
  t.flow.gift(gift('Ada', { type: 1, count: 2, end: 1 }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.out.map(e => [e.kind, e.receivedAt]), [['gift', 100], ['chat', 400]]);
});

test('a late streak can be the earliest gift in a rush', () => {
  const t = setup();
  t.tick(100);
  t.flow.gift(gift('Ada', { type: 1 }), nameOf);
  t.tick(300);
  for (const to of ['Grace', 'Dele']) t.flow.gift(gift('Ada', { to }), nameOf);
  t.tick(300);
  t.flow.gift(gift('Ada', { type: 1, count: 2, end: 1 }), nameOf);
  t.tick(3000);
  assert.deepEqual(t.out.map(e => [e.kind, e.receivedAt]), [['rush', 100]]);
});

test('control changes suppress pre-existing groups without affecting other event types', async () => {
  const { PlaybackWindow } = await import('../public/timing.mjs');
  const t = setup();
  const playback = new PlaybackWindow();
  t.flow.share(share('Ada'), nameOf);
  t.tick(100);
  playback.enable('tiktok', 'share');
  t.tick(5000);
  const event = { ...t.out[0], platform: 'tiktok' };
  assert.equal(playback.accepts(event), false);
  assert.equal(playback.accepts({ ...event, kind: 'powershare' }), true);
  playback.resume();
  assert.equal(playback.accepts({ ...event, kind: 'powershare' }), false);
  t.tick(1);
  assert.equal(playback.accepts({ ...event, receivedAt: Date.now() }), true);
});

test('expiry includes time spent grouping, with bounded grace for long share waits', async () => {
  const { expiresAt } = await import('../public/timing.mjs');
  const base = { receivedAt: 100, emittedAt: 20_100 };
  assert.equal(expiresAt({ ...base, kind: 'chat' }), 30_100);
  assert.equal(expiresAt({ ...base, kind: 'join' }), 30_100);
  assert.equal(expiresAt({ ...base, kind: 'gift' }), 300_100);
  assert.equal(expiresAt({ ...base, kind: 'share' }), 30_100);
  assert.equal(expiresAt({ ...base, kind: 'powershare', emittedAt: 60_100 }), 65_100);
  assert.equal(expiresAt({ ...base, kind: 'powershare', emittedAt: 160_100 }), 95_100);
});
