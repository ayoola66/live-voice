import { test, expect } from 'bun:test';
import { evidence } from './regression';

const unit = (source: string) => evidence('test/session.test.mjs', source);
const browser = (source: string) => evidence('qa/checks.ts', source);
const original = "test('stale tab', () => { assert.equal(session.state, 'idle', 'message'); });";

test('comments, formatting, titles and messages cannot satisfy the gate', () => {
  expect(unit(original)).toHaveLength(1);
  expect(unit(original + '\n// assert.ok(session.active)')).toEqual(unit(original));
  expect(unit('test("other",()=>assert.equal((session.state), /* note */ "idle", "other"))')).toEqual(unit(original));
  expect(unit(original.replace('idle','connected'))).not.toEqual(unit(original));
  expect(unit(original.replace('assert.equal','assert.notEqual'))).not.toEqual(unit(original));
});

test('skips, empty tests, unrelated code and literal-only checks add no coverage', () => {
  for (const code of [original.replace('test(', 'test.skip('), original.replace('() =>', '{skip:true}, () =>'),
    "test('pending', () => {})", "test('pass', () => assert.ok(true))", "test('pass', () => assert.equal(1,1))",
    'const fake = "assert.ok(session)";', 'function unused() { assert.ok(session); }']) {
    expect(unit(code)).toEqual([]);
  }
});

test('browser conditions and endurance assertions count, labels and comments do not', () => {
  const check = browser("check('quiet', idle())");
  expect(check).toHaveLength(1);
  expect(browser("check('silent', idle()) // changed")).toEqual(check);
  expect(browser("check('silent', idle() && !playing)")).not.toEqual(check);
  expect(browser("check('silent', true)")).toEqual([]);
  expect(evidence('qa/endurance.ts','assert(counts.chat > 0)')).toHaveLength(1);
});

test('replay steps and expected output count independently of descriptive metadata', () => {
  const replay = (name: string, duration: number, expected: unknown[]) =>
    evidence('qa/replays.json', JSON.stringify([{name, steps:[['wait',duration]], expected}]));
  const before = replay('first', 1000, []);
  expect(replay('renamed',1000,[])).toEqual(before);
  expect(replay('first',2000,[])).not.toEqual(before);
  expect(replay('first',1000,[['gift',0,1]])).not.toEqual(before);
});
