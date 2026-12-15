const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyError, ProviderError, retryDelay } = require('../lib/errors');
const { connectYouTube } = require('../lib/youtube');

test('retry policy bounds transient failures and respects both forms of Retry-After', () => {
  for (const err of [new TypeError('fetch failed'), new DOMException('', 'TimeoutError'),
    new ProviderError(408), new ProviderError(503), new ProviderError(429), new ProviderError(403, 'rateLimitExceeded')]) {
    assert.deepEqual([0, 1, 2, 3].map(i => retryDelay(err, i)), [2000, 4000, 8000, null]);
  }
  assert.equal(retryDelay(new ProviderError(429, '', '6'), 0), 6000);
  assert.equal(retryDelay(new ProviderError(429, '', new Date(9000).toUTCString()), 0, 1000), 8000);
  assert.equal(retryDelay(new ProviderError(429, '', '90'), 0), null);
  for (const err of [new ProviderError(429, 'quotaExceeded'), new ProviderError(401),
    new ProviderError(403, 'liveChatEnded'), new DOMException('', 'AbortError')]) {
    assert.equal(retryDelay(err, 0), null);
  }
});

test('error policy distinguishes storage, speech and provider failures', () => {
  assert.equal(classifyError({code: 'ENOENT'}, 'storage'), 'missing');
  assert.equal(classifyError({code: 'ENOSPC'}, 'storage'), 'capacity');
  assert.equal(classifyError(new Error('Speech timed out'), 'voice'), 'timeout');
  assert.equal(classifyError(new Error('Speech cancelled'), 'voice'), 'cancelled');
  assert.equal(classifyError(new Error('Business plan'), 'tiktok'), 'plan');
  assert.equal(classifyError(new ProviderError(403, 'quotaExceeded'), 'youtube'), 'quota');
});

function setup() {
  const session = { abort: new AbortController(), cutoff: 0 };
  const context = {
    storage: { config: { youtubeApiKey: 'fake', youtubeHandle: 'test', youtubePollSeconds: 3 } },
    log() {}, setStatus() {}, markConnected() {}, send() {}, push() {},
    endSession: () => assert.fail('unexpected provider termination'),
  };
  return { session, context };
}

test('stopping a stream cancels discovery backoff without another lookup', { timeout: 1500 }, async t => {
  const { session, context } = setup();
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 429}));
  context.log = () => session.abort.abort();
  await connectYouTube(session, context);
  assert.equal(fetch.mock.callCount(), 1);
});

test('initial lookup retries a rate limit and optional subscriber failures do not stall chat', { timeout: 6000 }, async t => {
  const { session, context } = setup();
  t.after(() => session.abort.abort());
  let lookups = 0, polls = 0, statistics = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.searchParams.get('part') === 'statistics') {
      statistics++;
      return new Response(null, { status: 503, headers: { 'Retry-After': '10' } });
    }
    if (url.pathname.endsWith('/channels')) {
      if (++lookups === 1) return new Response(null, {status: 429});
      return Response.json({items: [{id: 'channel'}]});
    }
    if (url.pathname.endsWith('/search')) return Response.json({items: [{id: {videoId: 'video'}}]});
    if (url.pathname.endsWith('/videos')) return Response.json({items: [{liveStreamingDetails: {activeLiveChatId: 'chat'}}]});
    polls++;
    return Response.json({items: []});
  });
  context.push = () => session.abort.abort();
  await connectYouTube(session, context);
  assert.deepEqual([lookups, polls, statistics], [2, 1, 1]);
});
