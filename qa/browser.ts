// Run bun qa/browser.ts and open the printed URL in Chrome. No real files,
// credentials, network providers or speakers are used by the test page.
const root = import.meta.dir + '/../public/';
const script = new Bun.Transpiler({ loader: 'ts' });
const automated = process.env.GITHUB_ACTIONS === 'true' && Bun.argv.includes('--ci');
const server = Bun.serve({
  hostname: '127.0.0.1', port: 34993,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/result' && req.method === 'POST') {
      if (!automated) return new Response(null, {status:204});
      if (req.headers.get('Origin') !== new URL(req.url).origin) return new Response(null,{status:403});
      const report = await req.text();
      console.log(report);
      const ok = report.endsWith('All checks passed') && !report.includes('FAIL') &&
        (report.match(/^PASS /gm)?.length ?? 0) >= 22;
      setTimeout(() => process.exit(ok ? 0 : 1), 100);
      return new Response(null,{status:204});
    }
    if (path === '/qa') return new Response(
      '<title>StreamSay playback checks</title><h1>StreamSay playback checks</h1><pre>Running…</pre><iframe width="100%" height="540" src="/"></iframe>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    if (path === '/') {
      const html = await Bun.file(root + 'index.html').text();
      return new Response(html.replace('<script type="module"', '<script src="/checks.js"></script><script type="module"'),
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (path === '/checks.js') return new Response(script.transformSync(await Bun.file(import.meta.dir + '/checks.ts').text()),
      { headers: { 'Content-Type': 'text/javascript' } });
    if (/^\/[\w-]+\.(m?js|png|svg|ico)$/.test(path)) return new Response(Bun.file(root + path.slice(1)));
    if (path === '/api/settings') return Response.json(req.method === 'GET' ? { common: { engine: 'browser' } } : { ok: true },
      { headers: { 'X-Settings-Revision': 'test1' } });
    if (path === '/api/config') return Response.json({ platform: 'tiktok', tiktokUsername: 'Test', youtubeHandle: '', youtubePollSeconds: 8 }, { headers: { 'X-Config-Revision': 'qa-current' } });
    if (path === '/api/version') return Response.json({ version: 10, appVersion: (await Bun.file(import.meta.dir + '/../package.json').json()).version });
    if (path === '/api/gifts') return Response.json({}); // invalid cache from an older server
    if (path.startsWith('/api/')) return Response.json([]);
    return new Response(null, { status: 404 });
  }
});
console.log(new URL('/qa', server.url).href);

if (automated) {
  const chrome = Bun.spawn(['google-chrome', '--headless', '--disable-gpu', '--no-first-run',
    '--user-data-dir=' + process.env.RUNNER_TEMP + '/streamsay-chrome', '--window-size=1440,960',
    new URL('/qa',server.url).href], {stderr:'inherit'});
  process.on('exit', () => chrome.kill());
  setTimeout(() => { console.error('Chrome did not report a result'); process.exit(1); }, 90000);
}
