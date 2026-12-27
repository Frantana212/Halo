// Run Halo on your own machine or server:  node server.js
// Serves public/ and the same /api/* handlers Vercel uses. No dependencies.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// Load .env if present (KEY=value per line).
if (existsSync(join(root, '.env'))) {
  for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

const routes = {};
for (const name of ['status', 'places', 'search', 'flex', 'offer', 'book', 'card-key', 'ask', 'pay-start', 'pay-complete', 'revolut-webhook']) {
  routes['/api/' + name] = (await import(`./api/${name}.js`)).default;
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.status = c => { res.statusCode = c; return res; };
  res.json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };

  const route = routes[url.pathname];
  if (route) {
    req.query = Object.fromEntries(url.searchParams);
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 100_000) { res.status(413).json({ error: 'Too large' }); return; } }
    req.rawBody = raw;
    req.headers = req.headers || {};
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { res.status(400).json({ error: 'Invalid JSON body.' }); return; }
    return route(req, res);
  }

  let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (path.endsWith('/')) path += 'index.html';
  const file = join(root, 'public', path);
  if (!file.startsWith(join(root, 'public'))) { res.statusCode = 403; return res.end(); }
  try {
    const data = await readFile(file);
    res.setHeader('Content-Type', TYPES[extname(file)] || 'application/octet-stream');
    res.end(data);
  } catch {
    res.statusCode = 404; res.end('Not found');
  }
}).listen(process.env.PORT || 3000, () => {
  const t = process.env.DUFFEL_ACCESS_TOKEN || '';
  console.log(`Halo running on http://localhost:${process.env.PORT || 3000}  (Duffel: ${!t ? 'no token — demo fares' : t.startsWith('duffel_test') ? 'test mode' : 'LIVE'})`);
});
