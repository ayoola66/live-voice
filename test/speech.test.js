const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { SpeechProcess } = require('../lib/speech-process');

test('cancelling active generation frees the queue, then the model stays warm', {timeout: 8000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-test-'));
  const script = path.join(dir, 'mock.cjs');
  fs.writeFileSync(script, `
    process.on('message', ({line}) => {
      if (line?.text === 'stall') {
        require('node:fs').writeFileSync(__filename + '.active', String(process.pid));
        return;
      }
      process.send({audio: Buffer.from(String(process.pid))});
    });
  `);
  const processVoice = new SpeechProcess(script);
  t.after(() => {
    processVoice.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const cancel = new AbortController();
  const active = processVoice.request({text: 'stall'}, cancel.signal);
  const next = processVoice.request({text: 'next'});
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(script + '.active')) {
    assert.ok(Date.now() < deadline, 'mock voice did not start');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  cancel.abort();
  await assert.rejects(active, /cancelled/);
  const replacement = await next;
  assert.notEqual(replacement.toString(), fs.readFileSync(script + '.active', 'utf8'));
  assert.deepEqual(await processVoice.request({text: 'again'}), replacement);
});
