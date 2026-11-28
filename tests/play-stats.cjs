const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const { allocatePort } = require('./support.cjs');
const root = path.resolve(__dirname, '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knightlight-play-stats-'));
for (const name of ['static', 'scripts', 'vendor']) fs.symlinkSync(path.join(root, name), path.join(dir, name));
fs.mkdirSync(path.join(dir, 'data'));
fs.symlinkSync(path.join(root, 'data/openings'), path.join(dir, 'data/openings'));
const port = allocatePort(), base = `http://127.0.0.1:${port}`;
const server = spawn(path.join(root, 'target/release/chess-study'), [], { cwd: dir, env: { ...process.env, PORT: String(port), CHESS_PLAYER: 'Stats tester' } });
let logs = '', browser;
server.stdout.on('data', b => logs += b); server.stderr.on('data', b => logs += b);
(async () => {
  for (let n = 0;;n++) {
    try { if ((await (await fetch(base + '/api/data')).json()).ready) break; } catch {}
    if (n > 300 || server.exitCode !== null) throw Error(logs);
    await new Promise(r => setTimeout(r, 100));
  }
  browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--enable-automation'], ...(process.env.CHESS_TEST_BROWSER ? { executablePath: process.env.CHESS_TEST_BROWSER } : {}) });
  const session = await browser.newBrowserCDPSession();
  assert((await session.send('Browser.getBrowserCommandLine')).arguments.includes('--mute-audio'));
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = []; page.on('pageerror', e => { errors.push(e.message); console.error('Browser error:', e.message); });
  await page.addInitScript(() => localStorage.setItem('chess-preferences', JSON.stringify({ voice: false, coach: false, pace: 'quick' })));
  await page.goto(base);
  await page.waitForFunction(() => typeof playClock !== 'undefined' && boards.play.turn === 'white' && data?.ready);
  const summaries = await page.evaluate(() => ({
    exchange: gameMaterialSummary(['e2e4','d7d5','e4d5','d8d5']),
    passant: gameMaterialSummary(['e2e4','a7a6','e4e5','d7d5','e5d6']),
    promotion: gameMaterialSummary(['a7a8q'], '7k/P7/8/8/8/8/8/7K w - - 0 1'),
    promotedCapture: gameMaterialSummary(['a7a8q','b8a8'], '1r5k/P7/8/8/8/8/8/7K w - - 0 1'),
    castle: gameMaterialSummary(['e1g1','f8f1'], '4kq2/8/8/8/8/8/8/4K2R w K - 0 1'),
    hour: formatThinkingTime(3661000),
  }));
  assert.deepEqual(summaries.exchange, { captured: { white: ['p'], black: ['P'] }, balance: 0 });
  assert.deepEqual(summaries.passant, { captured: { white: ['p'], black: [] }, balance: 1 });
  assert.equal(summaries.promotion.balance, 9); assert.deepEqual(summaries.promotion.captured.white, []);
  assert.deepEqual(summaries.promotedCapture, { captured: { white: [], black: ['Q'] }, balance: -5 });
  assert.deepEqual(summaries.castle.captured.black, ['R']);
  assert.equal(summaries.hour, '1:01:01');
  await page.locator('[data-page="play"]').click();
  await page.waitForTimeout(1200);
  const boardTop = await page.locator('#play-board').evaluate(e => e.getBoundingClientRect().top + scrollY);
  assert(await page.evaluate(() => thinkingTimeMs() >= 1000));
  await page.locator('[data-page="settings"]').click();
  const paused = await page.evaluate(() => thinkingTimeMs());
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(() => thinkingTimeMs()), paused);
  await page.locator('[data-page="play"]').click();
  let reply; const gate = new Promise(r => reply = r);
  await page.route('**/api/bot', async route => { await gate; await route.fulfill({ json: { move: 'e7e5', rating: 1100, style: 'balanced', source: 'Test', inference_ms: 0 } }); });
  await page.evaluate(() => { void movePiece('play','e2','e4'); });
  await page.waitForFunction(() => botBusy && boards.play.turn === 'black');
  const waiting = await page.evaluate(() => thinkingTimeMs());
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(() => thinkingTimeMs()), waiting, 'Bot thinking must not count');
  reply();
  await page.waitForFunction(() => canInteract('play'));
  await page.waitForTimeout(1100);
  assert(await page.evaluate(previous => thinkingTimeMs() > previous + 900, waiting));
  await page.evaluate(() => { persistBoard(); });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('chess-active-game')).turnTimeMs);
  await page.reload();
  await page.waitForFunction(() => playedMoves.length === 2 && canInteract('play'));
  assert(await page.evaluate(previous => thinkingTimeMs() >= previous, saved), 'Reload must keep accumulated time');
  await page.locator('[data-page="play"]').click();
  await page.waitForTimeout(300);
  await page.locator('#take-back').click();
  await page.waitForFunction(() => playedMoves.length === 0 && canInteract('play'));
  assert(await page.evaluate(previous => thinkingTimeMs() >= previous, saved), 'Take-back must not refund thinking time');
  // Clicking the lower take-back control scrolls the sticky board; compare at
  // the same scroll position rather than mistaking sticky behavior for a shift.
  await page.evaluate(() => scrollTo(0, 0));
  await page.evaluate(() => {
    playedMoves = ['e2e4','a7a6','e4e5','d7d5','e5d6']; syncPlayStats();
  });
  assert.equal(await page.locator('#play-captured-white').getAttribute('aria-label'), '1 pawn');
  assert.equal(await page.locator('#play-material-white').textContent(), '+1');
  if (process.env.CHESS_TEST_SCREENSHOT) await page.screenshot({ path: process.env.CHESS_TEST_SCREENSHOT });
  // A theoretical board preview cannot invent captures or change material.
  await page.evaluate(() => { boards.play.fen = '7k/8/8/8/8/8/8/7K w - - 0 1'; renderBoard('play'); });
  assert.equal(await page.locator('#play-material-white').textContent(), '+1');
  assert(Math.abs(await page.locator('#play-board').evaluate(e => e.getBoundingClientRect().top + scrollY) - boardTop) < 1);
  await page.evaluate(() => { playedMoves = []; syncPlayStats(); });
  assert.equal(await page.locator('#play-captured-white').textContent(), '—');
  await page.evaluate(() => { gameFinished = true; syncPlayStats(); });
  const ended = await page.evaluate(() => thinkingTimeMs());
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(() => thinkingTimeMs()), ended);
  await page.evaluate(() => newPractice());
  assert.equal(await page.locator('#play-clock-value').textContent(), '0:00');
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.locator('#play-clock').isVisible());
  assert(await page.locator('.capture-summary').isVisible());
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log('PASS cumulative turn timing, bot/away/end pauses, reload, reset, captured pieces, en passant, promotions, castling, previews, fixed board and mobile layout');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  if (server.exitCode === null) { const stopped = new Promise(r => server.once('exit', r)); server.kill('SIGTERM'); await stopped; }
  fs.rmSync(dir, { recursive: true, force: true });
});
