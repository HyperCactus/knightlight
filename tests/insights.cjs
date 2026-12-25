// Real Rust service, isolated profile, and verified-muted headless Chromium.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const root = path.resolve(__dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "knightlight-insights-"));
const port = require("./support.cjs").allocatePort();
const base = "http://127.0.0.1:" + port;
for (const folder of ["static", "scripts", "vendor"])
  fs.symlinkSync(path.join(root, folder), path.join(dir, folder));
fs.mkdirSync(path.join(dir, "data"));
fs.symlinkSync(
  path.join(root, "data/openings"),
  path.join(dir, "data/openings"),
);
const pack = ["P7", "1P6", "2P5", "3P4", "4P3", "5P2", "6P1", "7P"].map(
  (rank, i) => ({
    id: "finish-" + i,
    fen: "7k/5K2/6Q1/8/8/8/" + rank + "/8 w - - 0 1",
    moves: ["g6g7"],
    rating: 1050,
    theme: "Checkmate patterns",
    game_url: "https://lichess.org",
  }),
);
pack.push({
  id: "fork",
  fen: "3r3k/6pp/8/4N3/8/8/P7/6K1 w - - 0 12",
  moves: ["e5f7", "h8g8", "f7d8"],
  rating: 1100,
  theme: "Forks & double attacks",
  game_url: "https://lichess.org",
});
fs.writeFileSync(
  path.join(dir, "data/public-puzzles.json"),
  JSON.stringify(pack),
);
fs.writeFileSync(
  path.join(dir, "fixture.pgn"),
  `[White "Study"]
[Black "Visitor"]
[Date "2026.11.06"]
[Result "0-1"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. a3 Nxh5 0-1

[White "Visitor"]
[Black "Study"]
[Date "2026.11.07"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0

[White "Study"]
[Black "Earlier"]
[Date "2026.02.07"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0
`,
);
const server = spawn(path.join(root, "target/release/chess-study"), [], {
  cwd: dir,
  env: { ...process.env, PORT: String(port), CHESS_PLAYER: "Study" },
});
const get = async (name) => (await fetch(base + "/api/" + name)).json();
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let browser;
(async () => {
  for (let n = 0; ; n++) {
    try {
      if ((await get("data")).ready) break;
    } catch {}
    if (server.exitCode !== null || n > 300) throw Error("Study server failed");
    await delay(100);
  }
  browser = await chromium.launch({
    headless: true,
    args: ["--mute-audio", "--enable-automation"],
    ...(process.env.CHESS_TEST_BROWSER
      ? { executablePath: process.env.CHESS_TEST_BROWSER }
      : {}),
  });
  const cdp = await browser.newBrowserCDPSession();
  assert(
    (await cdp.send("Browser.getBrowserCommandLine")).arguments.includes(
      "--mute-audio",
    ),
  );
  const errors = [];
  const page = await browser.newPage({
    viewport: { width: 1366, height: 768 },
  });
  page.on("pageerror", (e) => {
    console.error(e.message);
    errors.push(e.message);
  });
  page.setDefaultTimeout(12000);
  const wait = (f) => page.waitForFunction(f);
  const click = (s) => page.locator(s).click();
  const post = (endpoint, body) =>
    fetch(base + "/api/" + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const reportReady = () =>
    wait(
      () =>
        !!insightState.report &&
        $("#game-insights").getAttribute("aria-busy") === "false",
    );
  const solving = () =>
    wait(() => opponentChallenge?.phase === "solving" && canInteract("game"));
  const games = (await get("data")).games;
  const progress = () =>
    JSON.parse(fs.readFileSync(path.join(dir, "data/practice.json"), "utf8"));
  const report = await (
    await post("insights", { indices: [2, 1, 0, 1, 999], limit: 5 })
  ).json();
  assert.equal(report.sample.games, 3);
  assert.equal(report.sample.moves, 11);
  assert.equal(report.previous, null);
  assert.equal(report.phases[1].accuracy, null);
  assert.equal(report.phases[0].examples.filter((x) => x.ply === 6).length, 1);
  assert.equal(
    report.phases[0].examples.find((x) => x.ply === 6).recall,
    false,
  );
  assert(!JSON.stringify(report).includes("h5f7"));
  assert.equal(
    (await post("insights", { indices: Array(61).fill(1), limit: 5 })).status,
    400,
  );
  assert.equal(
    (
      await post("insights/recall", {
        game: 0,
        ply: 0,
        id: "other",
        clean: true,
      })
    ).status,
    400,
  );
  const earlier = games.findIndex((g) => g.black === "Earlier");
  const perfect = await (
    await post("insights", { indices: [earlier], limit: 5 })
  ).json();
  assert(perfect.phases[0].examples.some((x) => x.recall && x.ply === 6));
  console.log(
    "PASS personal filters, player-only counts, invalid indices, duplicate boards, positive recall and hidden solution",
  );
  await page.goto(base);
  await reportReady();
  await wait(() => activeDrill && !boards.puzzle.busy);
  assert.equal(await page.locator("#decision-board [data-cell]").count(), 64);
  const xp = await page.evaluate(() => practiceData.xp);
  await page.selectOption("#insight-side", "white");
  await reportReady();
  await wait(() => insightState.report.sample.games === 2);
  assert.match(
    await page.textContent("#decision-cue"),
    /knight attacks your queen/i,
  );
  assert.equal(
    await page
      .locator("#decision-board span")
      .first()
      .getAttribute("data-cell"),
    "a8",
  );
  const white = await page.evaluate(() => insightState.selected);
  assert.equal(white.ply, 6);
  assert.equal(await page.locator("#decision-board .marked").count(), 2);
  await click("#decision-start");
  await solving();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => opponentChallenge.phase), "solving");
  assert.equal(await page.evaluate(() => boards.game.fen), white.before);
  assert(!(await page.locator(".move-panel").isVisible()));
  assert.deepEqual(
    await page
      .locator("#game-board .fact-square")
      .evaluateAll((els) => els.map((e) => e.dataset.square).sort()),
    ["f6", "h5"],
  );
  await click("#decision-hint");
  await wait(() => opponentChallenge?.item.hint && canInteract("game"));
  assert.equal(
    await page.getAttribute("#game-board .hinted", "data-square"),
    "h5",
  );
  assert.equal(
    await page.locator('#game-board [data-square="f7"].fact-square').count(),
    0,
  );
  assert.equal(await page.evaluate(() => boards.game.fen), white.before);
  const sq = (s) => '#game-board [data-square="' + s + '"]';
  await click(sq("h5"));
  await click(sq("f7"));
  await wait(() => opponentChallenge?.phase === "complete");
  await click("#perspective-continue");
  await wait(() =>
    insightState.report?.phases[0].examples.some((x) => x.due_in === 1),
  );
  assert.equal(progress().decisions[white.id].outcome, "helped");
  assert.equal(progress().xp, xp);
  assert.equal(
    (
      await post("insights/recall", {
        game: white.game,
        ply: white.ply,
        id: white.id,
        clean: true,
      })
    ).status,
    200,
  );
  assert.equal(progress().decisions[white.id].attempts, 1);
  assert.equal(progress().decisions[white.id].clean, 0);
  console.log(
    "PASS threat diagram, hint without destination, real mate, daily idempotency and assisted recall",
  );
  await page.selectOption("#insight-side", "black");
  await reportReady();
  assert.equal(
    await page
      .locator("#decision-board span")
      .first()
      .getAttribute("data-cell"),
    "h1",
  );
  const black = await page.evaluate(() => insightState.selected);
  await click("#decision-board");
  await solving();
  assert.equal(await page.evaluate(() => boards.game.flip), true);
  assert.equal(await page.evaluate(() => boards.game.fen), black.before);
  await click("#perspective-reveal");
  await wait(() => opponentChallenge?.phase === "complete");
  await click("#decision-review");
  assert.deepEqual(
    await page.evaluate(() => [
      gameIndex,
      replayPly,
      boards.game.fen,
      boards.game.flip,
      !!opponentChallenge,
    ]),
    [black.game, black.ply, black.before, true, false],
  );
  assert.equal(await page.locator("#game-board .hinted").count(), 0);
  await click(".brand");
  await reportReady();
  await page.reload();
  await reportReady();
  await wait(
    () =>
      insightState.report.phases[0].examples.filter((x) => x.due_in === 1)
        .length === 2,
  );
  assert.deepEqual((await get("data")).games, games);
  console.log(
    "PASS Black orientation, reveal, review restoration, restart and unchanged game history",
  );
  // A previous click must never switch sections after the learner has left.
  let resume;
  const block = new Promise((resolve) => {
    resume = resolve;
  });
  await page.route("**/api/reviews/*", async (route) => {
    await block;
    await route.continue();
  });
  await click("#decision-start");
  await click('[data-page="settings"]');
  resume();
  await page.waitForTimeout(300);
  assert(await page.isVisible("#settings"));
  assert.equal(await page.evaluate(() => opponentChallenge), null);
  await page.unroute("**/api/reviews/*");
  await click(".brand");
  await reportReady();
  const previous = await page.evaluate(() => insightState.selected.id);
  await click("#decision-next");
  assert.notEqual(
    previous,
    await page.evaluate(() => insightState.selected.id),
  );
  await click("#decision-prev");
  assert.equal(previous, await page.evaluate(() => insightState.selected.id));
  for (const width of [1440, 1100, 1024, 910, 768, 540, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "page overflow at " + width,
    );
    assert(
      await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".today-grid button:not([hidden]),.phase-card",
          ),
        ].every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
      "button overflow at " + width,
    );
  }
  console.log(
    "PASS late responses, reversible carousel and nine viewport widths",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await click("#decision-start");
  await solving();
  const visible = await page.evaluate(() => {
    const bounds = (sel) => document.querySelector(sel).getBoundingClientRect();
    return (
      bounds("#game-board").top >= 0 &&
      bounds("#perspective-reveal").bottom < bounds("nav").top &&
      bounds("#decision-hint").height >= 42 &&
      bounds("#game-assist").height >= 40
    );
  });
  assert(visible, "The board and challenge controls must fit together");
  await page.keyboard.press("Escape");
  await wait(() => $("#overview").classList.contains("active"));
  assert.equal(await page.evaluate(() => !!opponentChallenge), false);
  console.log("PASS mobile actions beside the board and keyboard exit");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => useReviewQueue(true));
  await page.route("**/api/practice?*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.daily_unique = 4;
    await route.fulfill({ response, json: body });
  });
  await click("#start-daily");
  await wait(() => dailyMode && canInteract("puzzle"));
  assert.deepEqual(
    await page.evaluate(() => [
      trainingQueue.length,
      trainingReview,
      $("#training-focus").value,
    ]),
    [1, false, "all"],
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS daily session resets stale review mode and honours remaining positions",
  );
  // A shallow search once marked 15.Bxd7+ as a mistake. Check the same
  // position in the review, the live coach and the overview's recommendations.
  const opera = `[Event "Opera Game"]
[White "Study"]
[Black "Duke Karl and Count Isouard"]
[Date "1858.??.??"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;
  const result = await (await post("imports", { pgn: opera })).json();
  assert.equal(result.imported, 1);
  for (let n = 0; !(await get("data")).ready; n++) {
    assert(n < 300, "The Opera Game review did not finish");
    await delay(100);
  }
  const id = (await get("data")).games.findIndex(
    (g) => g.event === "Opera Game",
  );
  const reviewed = await get("reviews/" + id);
  const bishop = reviewed.moves[28];
  const coach = await (
    await post("coach", { fen: bishop.before, uci: bishop.uci })
  ).json();
  assert.equal(bishop.san, "Bxd7+");
  for (const m of [bishop, coach, reviewed.moves[30]]) {
    assert(
      m.loss <= 80,
      JSON.stringify([m.san, m.best_san, m.eval_before, m.eval_after, m.loss]),
    );
  }
  for (const [i, m] of reviewed.moves.entries()) {
    if (i > 0) assert.equal(m.eval_before, reviewed.moves[i - 1].eval_after);
  }
  const group = await (
    await post("insights", { indices: [id], limit: 5 })
  ).json();
  assert(!group.phases[1].examples.some((d) => d.ply === 28 && !d.recall));
  assert(group.phases[1].examples.some((d) => d.ply === 32 && d.recall));
  console.log(
    "PASS Opera Game bishop check and queen sacrifice, consistent adjacent scores and positive mate recall",
  );
  await page.reload();
  await wait(() => insightState.report?.sample.games === 4);
  const cards = page.locator("#phase-cards button");
  await cards.nth(0).click();
  await wait(() => insightState.phase === 0);
  await cards.nth(1).click();
  await cards.nth(1).click();
  assert.equal(await page.evaluate(() => insightState.selected.ply), 32);
  await wait(() => insightState.phase === 1);
  assert.equal(await page.evaluate(() => insightState.selected.game), id);
  await click("#decision-start");
  await solving();
  await click(sq("d1"));
  await click(sq("d8"));
  await wait(() => opponentChallenge?.phase === "complete");
  const saved = await page.evaluate(() => opponentChallenge.item.featured.id);
  await click("#perspective-continue");
  // Several fresh positions remain. Completed ones can rotate out of
  // the four previews, but their schedule must still be saved.
  await page.waitForFunction(
    (previous) =>
      insightState.selected?.id !== previous &&
      $("#game-insights").getAttribute("aria-busy") === "false",
    saved,
  );
  assert.equal(progress().decisions[saved].outcome, "clean");
  assert.deepEqual(errors, []);
  console.log(
    "PASS newly imported games, phase selection and an unaided solution",
  );
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    if (server.exitCode === null) {
      const exit = new Promise((resolve) => server.once("exit", resolve));
      server.kill();
      await exit;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
