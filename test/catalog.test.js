const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { once } = require('node:events');
const { registerStorage } = require('../lib/storage');

test('gift cache serves only usable records even if the optional file is malformed', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamsay-catalog-'));
  const app = express();
  const sent = [];
  const storage = registerStorage(app, dir, true, (_, data) => sent.push(data), () => {});
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/gifts';
  const read = async () => (await fetch(url)).json();
  const cache = path.join(dir, 'gifts-cache.json');
  for (const raw of ['{}', 'null', '[', '[null,{},{"name":1},{"name":"  "}]']) {
    fs.writeFileSync(cache, raw);
    assert.deepEqual(await read(), []);
  }
  fs.writeFileSync(cache, '[null,{"name":"Rose","diamonds":1,"extra":"ignored"},{"name":{}}]');
  assert.deepEqual(await read(), [{name:'Rose',diamonds:1}]);
  storage.saveGiftCatalog([{name:1}, {name:' Star ', diamond_count:'5'}]);
  assert.deepEqual(await read(), [{name:'Star',diamonds:5}]);
  assert.deepEqual(sent, [{gifts:[{name:'Star',diamonds:5}]}]);
});
