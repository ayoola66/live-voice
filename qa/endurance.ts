// Run the compiled EventFlow on Node's controllable clock. No providers or files.
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const { EventFlow } = require('./lib/flow.js');
const hours = Number(process.env.STREAMSAY_BENCH_HOURS ?? 8);
assert(Number.isInteger(hours) && hours >= 1 && hours <= 48);
const start = performance.now();
const cpu = process.cpuUsage();
const heap = () => { global.gc!(); return process.memoryUsage().heapUsed; };
const baseline = heap();
const counts = { chat: 0, gift: 0, share: 0 };
const flow = new EventFlow({ emit(kind: keyof typeof counts) {
  assert(Object.hasOwn(counts, kind));
  counts[kind]++;
} });
const nameOf = (d: {user: {nickname: string}}) => d.user.nickname;
mock.timers.enable({ apis: ['Date', 'setTimeout'] });
let peak = baseline;
try {
  for (let minute = 0; minute < hours * 60; minute++) {
    for (let second = 0; second < 54; second++) {
      for (let i = 0; i < 10; i++) {
        const id = String((minute * 60 + second) * 10 + i);
        const event = { user: { nickname: 'Viewer', userId: id }, gift: {name:'Rose', diamondCount:1} };
        flow.gift(event, nameOf);
        flow.chat(event, nameOf, 'sample');
        flow.share(event, nameOf);
      }
      mock.timers.tick(1000);
    }
    mock.timers.tick(6000);
    for (const total of Object.values(counts)) assert.equal(total, (minute + 1) * 540);
    // Leave pending work across a disconnect. Any late callback breaks the next count.
    if ((minute + 1) % 15 === 0) {
      flow.share({ user: { nickname: 'pending' } }, nameOf);
      flow.clear();
      peak = Math.max(peak, heap());
    }
  }
  mock.timers.tick(6000);
  assert.equal(counts.share, hours * 60 * 540);
} finally {
  flow.clear();
  mock.timers.reset();
}
const usage = process.cpuUsage(cpu);
const retainedMiB = (peak - baseline) / 1024 ** 2;
console.log({ simulatedHours: hours, events: counts.chat * 3, resets: hours * 4,
  elapsedMs: Math.round(performance.now() - start), cpuMs: Math.round((usage.user + usage.system) / 1000),
  maxRetainedGrowthMiB: retainedMiB.toFixed(2) });
assert(retainedMiB < 32, 'retained heap grew over 32 MiB');
