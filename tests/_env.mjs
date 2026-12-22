// Test plumbing: a local server that runs the real src/worker.js over public/, and a Playwright
// resolver. No side effects on import.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const TESTS = path.join(ROOT, 'tests');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

async function fileResponse(dir, rel, method) {
  const file = path.normalize(path.join(dir, rel));
  if (!file.startsWith(dir + path.sep)) return new Response('Not Found', { status: 404 });
  try {
    const body = await readFile(file);
    const headers = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' };
    return new Response(method === 'HEAD' ? null : body, { headers });
  } catch { return new Response('Not Found', { status: 404 }); }
}

// env.ASSETS stand-in: serves public/ like Workers static assets ("/" -> index.html).
export const ASSETS = {
  fetch(req) {
    const p = decodeURIComponent(new URL(req.url).pathname);
    return fileResponse(PUBLIC, p === '/' ? 'index.html' : p.slice(1), req.method);
  },
};

// Start http://127.0.0.1:<free port>. Every request goes through worker.fetch(request, {ASSETS}),
// except /__test/<file> which serves tests/ (decoder modules for in-page analysis).
// opts.stall: a mutable { ms } - while ms > 0, GET / is held that long before it is answered
// (simulates a stalled mobile link for the service worker's navigation timeout).
export async function startServer(opts = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      if (opts.stall && opts.stall.ms > 0 && req.method === 'GET' && new URL(req.url, 'http://x').pathname === '/') {
        await new Promise((r) => setTimeout(r, opts.stall.ms));
      }
      const url = `http://${req.headers.host}${req.url}`;
      let response;
      if (req.url.startsWith('/__test/')) {
        response = await fileResponse(TESTS, new URL(url).pathname.slice('/__test/'.length), req.method);
      } else {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined;
        response = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body }), { ASSETS });
      }
      const headers = {};
      response.headers.forEach((v, k) => { headers[k] = v; });
      res.writeHead(response.status, headers);
      res.end(response.body ? Buffer.from(await response.arrayBuffer()) : undefined);
    } catch (e) {
      res.writeHead(500); res.end(String(e));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

// Resolve Playwright: the project's devDependency (bare name), then NODE_PATH entries, then
// WWVB_PLAYWRIGHT (a path to a playwright package directory). Throws (never skips) if none resolve.
export function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = ['playwright'];
  for (const p of (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean)) candidates.push(path.join(p, 'playwright'));
  if (process.env.WWVB_PLAYWRIGHT) candidates.push(process.env.WWVB_PLAYWRIGHT);
  const errors = [];
  for (const c of candidates) {
    try { return { playwright: req(c), from: c }; } catch (e) { errors.push(`${c}: ${e.code || e.message}`); }
  }
  throw new Error('Playwright not found; set NODE_PATH or WWVB_PLAYWRIGHT.\n' + errors.join('\n'));
}

// Chromium executable: WWVB_CHROMIUM, else the full Chromium that `npx playwright install chromium`
// puts in place (any platform), else undefined and Playwright picks its own default.
export function chromiumPath(chromium) {
  if (process.env.WWVB_CHROMIUM) return process.env.WWVB_CHROMIUM;
  try { const p = chromium.executablePath(); if (p && existsSync(p)) return p; } catch {}
  return undefined;
}

export async function launchChromium() {
  const { playwright } = loadPlaywright();
  return playwright.chromium.launch({ executablePath: chromiumPath(playwright.chromium) });
}
