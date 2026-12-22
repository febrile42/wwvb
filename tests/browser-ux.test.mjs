// UX regressions at phone size: the whole first screen fits without scrolling, a live region that announces
// phases only, and a frame ring that is idle until keying starts, then fills from the second keying joined.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchChromium } from './_env.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchChromium(); });
after(async () => { await browser?.close(); await server?.close(); });

async function open() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.base + '/');
  await page.waitForFunction(() => window.WWVB && WWVB.timeSync.state === 'ok', null, { timeout: 15000 });
  return { ctx, page, errors };
}

// Bottom edge of each first-screen element; all of them must sit inside 844 px with no scrolling.
const FIRST_SCREEN = ['#theme', '#utc', '#cells', '#go', '#statusline', '#chip', '#checklist', 'a[href="#howto"]', 'a[href="#diag"]'];
async function firstScreen(page) {
  return page.evaluate((sels) => ({
    bottoms: Object.fromEntries(sels.map((s) => [s, document.querySelector(s).getBoundingClientRect().bottom])),
    scrollY: window.scrollY, text: document.getElementById('checklist').textContent,
  }), FIRST_SCREEN);
}

test('first screen fits 390x844 idle and transmitting, with the right reminder line, and the links open their cards', async () => {
  const { ctx, page, errors } = await open();
  try {
    const idle = await firstScreen(page);
    for (const [sel, bottom] of Object.entries(idle.bottoms)) assert.ok(bottom <= 844, `idle: ${sel} bottom ${bottom}`);
    assert.equal(idle.scrollY, 0);
    assert.equal(idle.text, 'US home city · volume max · Bluetooth off');
    await page.click('#go');
    await page.waitForFunction(() => WWVB.engine.phase === 'armed' && WWVB.utcNow() >= WWVB.engine.firstFrameUtc, null, { timeout: 5000 });
    await page.waitForTimeout(400);
    const tx = await firstScreen(page);
    for (const [sel, bottom] of Object.entries(tx.bottoms)) assert.ok(bottom <= 844, `transmitting: ${sel} bottom ${bottom}`);
    assert.equal(tx.text, 'Watch beside the speaker · start a manual receive · ~10 min');
    assert.match(await page.textContent('#elapsed'), /^\d+ s$|^\d+ min \d+ s$/);
    await page.click('#go');
    // Touch targets on the main screen and the cards below it.
    for (const sel of ['#chip', '#go', 'label[for="th-light"]', 'label[for="th-dark"]', 'label[for="th-system"]',
      'a[href="#howto"]', 'a[href="#diag"]', '#howto > summary', '#diag > summary']) {
      const h = await page.locator(sel).evaluate((el) => el.getBoundingClientRect().height);
      assert.ok(h >= 44, `${sel} is ${h} px tall`);
    }
    // The quiet footer links open their card and bring it into view.
    assert.equal(await page.evaluate(() => document.getElementById('diag').open), false);
    await page.click('a[href="#diag"]');
    await page.waitForFunction(() => { const r = document.getElementById('diag').getBoundingClientRect(); return r.top >= -1 && r.top < 844; }, null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => document.getElementById('diag').open), true);
    await page.evaluate(() => { document.getElementById('howto').open = false; window.scrollTo(0, 0); });
    await page.click('a[href="#howto"]');
    await page.waitForFunction(() => { const r = document.getElementById('howto').getBoundingClientRect(); return r.top >= -1 && r.top < 844; }, null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => document.getElementById('howto').open), true);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('status live region announces phases only; ring is idle until keying starts, then fills from the join second', async () => {
  const { ctx, page, errors } = await open();
  try {
    // Idle: no second is highlighted and the grid is dimmed.
    assert.equal(await page.locator('.cell.now').count(), 0);
    assert.equal(await page.locator('#cells.idle').count(), 1);
    // Corrected UTC = hh:mm:30: keying joins this minute about a second after Start.
    await page.evaluate(() => { const n = Date.now(); WWVB.setClockOffsetForTest(Math.floor(n / 60000) * 60000 + 30000 - n); });
    await page.evaluate(() => {
      window.__live = [];
      new MutationObserver(() => __live.push(document.getElementById('status').textContent))
        .observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true });
      window.__detail = new Set();
      setInterval(() => __detail.add(document.getElementById('status-detail').textContent), 100);
    });
    await page.click('#go');
    // Lead-in: still idle, nothing highlighted.
    assert.equal(await page.locator('.cell.now').count(), 0, 'no highlighted second during the lead-in');
    await page.waitForFunction(() => document.querySelectorAll('.cell.now').length === 1, null, { timeout: 2500 });
    await page.waitForTimeout(3000);
    const r = await page.evaluate(() => ({ live: __live, detail: [...__detail],
      now: [...document.querySelectorAll('.cell')].findIndex((c) => c.classList.contains('now')),
      past: [...document.querySelectorAll('.cell')].flatMap((c, i) => (c.classList.contains('past') ? [i] : [])),
      status: document.getElementById('statusline').textContent,
      sec: new Date(WWVB.utcNow()).getUTCSeconds(), first: WWVB.engine.firstFrameUtc,
      idle: document.getElementById('cells').classList.contains('idle'),
      aria: document.getElementById('status-detail').getAttribute('aria-live'), role: document.getElementById('status-detail').getAttribute('role') }));
    assert.ok(r.live.length <= 2, `live region changed ${r.live.length} times: ${JSON.stringify(r.live)}`);
    assert.equal(r.aria, null); assert.equal(r.role, null);
    assert.equal(r.idle, false);
    assert.ok((r.sec - r.now + 60) % 60 <= 1, `highlighted ${r.now} at second ${r.sec}`);
    const k = new Date(r.first).getUTCSeconds();
    assert.ok(k >= 31 && k <= 32, `joined at second ${k}`);
    assert.ok(r.detail.some((d) => d.includes(`Joined this minute at second ${k},`)), JSON.stringify(r.detail));
    // The ring fills only the seconds really sent: from the join second up to (not including) the current one.
    assert.deepEqual(r.past, Array.from({ length: Math.max(0, r.now - k) }, (_, i) => k + i), `past ticks ${r.past}, joined ${k}, now ${r.now}`);
    assert.equal(r.status, 'Sending · minute 1 of ~10');
    assert.ok(!r.detail.some((d) => /begins in/.test(d)), 'no countdown to the first frame');
    await page.click('#go');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('a sample rate below 42 kHz refuses to transmit and says why', async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(server.base + '/?sr=32000');
    await page.click('#go');
    await page.waitForFunction(() => !document.getElementById('errnote').hidden, null, { timeout: 3000 });
    const r = await page.evaluate(() => ({ running: WWVB.engine.running, note: document.getElementById('errnote').textContent,
      hidden: document.getElementById('errnote').hidden, go: document.getElementById('go').textContent }));
    assert.equal(r.running, false);
    assert.equal(r.hidden, false);
    assert.match(r.note, /32000 Hz, too low for the 20 kHz carrier/);
    assert.equal(r.go, 'Start');
  } finally { await ctx.close(); }
});
