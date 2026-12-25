#!/usr/bin/env node
// Run on a disposable example library in verified-muted headless Chromium.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "knightlight-flow-"));

for (const name of ["static", "scripts", "vendor"])
  fs.symlinkSync(path.join(root, name), path.join(directory, name));
fs.mkdirSync(path.join(directory, "data"));
for (const name of [
  "openings",
  "puzzle-bank.json",
  "public-puzzles.json",
  "bot-openings.json",
]) {
  if (fs.existsSync(path.join(root, "data", name)))
    fs.symlinkSync(
      path.join(root, "data", name),
      path.join(directory, "data", name),
    );
}
fs.writeFileSync(
  path.join(directory, "example.pgn"),
  `[Event "Club final"]
[White "Tester"]
[Black "José"]
[Date "2026.03.05"]
[Result "0-1"]

1. f3 e5 2. g4 Qh4# 0-1

[Event "First match"]
[White "Tester"]
[Black "Novice"]
[Date "2026.02.04"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0
`,
);
const port = require("./support.cjs").allocatePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(path.join(root, "target/release/chess-study"), [], {
  cwd: directory,
  env: { ...process.env, PORT: String(port), CHESS_PLAYER: "Tester" },
});
let logs = "",
  browser;
server.stdout.on("data", (b) => (logs += b));
server.stderr.on("data", (b) => (logs += b));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  try {
    let ready = false;
    for (let i = 0; i < 600; i++) {
      try {
        ready = (await (await fetch(base + "/api/data")).json()).ready;
      } catch {}
      if (ready) break;
      if (server.exitCode !== null) throw Error(logs);
      await wait(200);
    }
    assert(ready, logs);
    browser = await chromium.launch({
      headless: true,
      args: ["--mute-audio", "--enable-automation"],
      ...(process.env.CHESS_TEST_BROWSER
        ? { executablePath: process.env.CHESS_TEST_BROWSER }
        : {}),
    });
    const command = await (
      await browser.newBrowserCDPSession()
    ).send("Browser.getBrowserCommandLine");
    assert(
      command.arguments.includes("--mute-audio"),
      "Verify browser is muted before opening the app",
    );
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1240 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base);
    await page.waitForFunction(() => typeof data !== "undefined" && data.ready);
    await page.evaluate(() => document.fonts.ready);
    const waitFor = (f) => page.waitForFunction(f, null, { timeout: 20000 });
    const click = (selector) => page.locator(selector).click();
    const shot = async (tag) => {
      if (process.env.CHESS_TEST_SHOTS)
        await page.screenshot({
          path: path.join(process.env.CHESS_TEST_SHOTS, tag + ".png"),
        });
    };
    await waitFor(
      () =>
        data?.ready && data.games.length === 2 && practiceData && activeDrill,
    );
    await page.keyboard.press("/");
    assert(await page.isVisible("#game-finder"));
    assert(
      await page.evaluate(() => document.activeElement.id === "finder-query"),
    );
    await page.selectOption("#finder-result", "Loss");
    await page.selectOption("#finder-source", "pgn");
    await page.fill("#finder-query", "Jose 2026-03");
    assert.equal(await page.locator(".finder-row").count(), 1);
    await page.fill("#finder-query", "missing");
    assert(await page.isVisible(".finder-empty"));
    await click("#finder-reset");
    await shot("finder");
    assert.match(
      await page.locator(".finder-row").first().textContent(),
      /José/,
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await waitFor(
      () =>
        currentReview?.blunders > 0 &&
        currentReviewGame === gameIndex &&
        !document.querySelector(".review-workspace").inert,
    );
    assert(await page.isVisible("#games"));
    await click('[data-jump-grade="blunder"]');
    await waitFor(() => replayPly > 0 && !reviewPlayback.seeking);
    assert(
      await page.evaluate(
        () =>
          currentReview.moves[replayPly - 1].grade === "blunder" &&
          currentReview.moves[replayPly - 1].player,
      ),
    );
    const position = await page.evaluate(() => [
      gameIndex,
      replayPly,
      boards.game.fen,
    ]);
    await click("#find-game");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    assert(!(await page.isVisible("#game-finder")));
    await click('[data-page="overview"]');
    assert.match(await page.textContent("#home-review-label"), /Resume/);
    await click("#home-review");
    await click('[data-page="settings"]');
    await click("#settings-back");
    assert.deepEqual(
      await page.evaluate(() => [gameIndex, replayPly, boards.game.fen]),
      position,
    );
    console.log(
      "PASS searchable games, name accents and dates, keyboard controls, grade jumps and exact review return",
    );
    await page.route("**/api/reviews/*", (route) =>
      route.fulfill({ status: 202, body: "" }),
    );
    await click("#find-game");
    await page.fill("#finder-query", "Novice");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#review-wait");
    assert(!(await page.isVisible("#review-mistakes")));
    await page.unroute("**/api/reviews/*");
    await page.waitForSelector("#review-wait", { state: "hidden" });
    assert.match(await page.textContent("#review-title"), /Novice/);
    console.log(
      "PASS no stale review controls while the selected game is still being analysed",
    );
    await click('[data-page="overview"]');
    await click("#start-daily");
    await waitFor(() => dailyMode && activeDrill && !boards.puzzle.busy);
    const drill = await page.evaluate(() => activeDrill.session);
    await click("#hint");
    await waitFor(() => hintStep === 1 && !boards.puzzle.busy);
    assert.equal(await page.textContent("#solution"), "Repeat hint");
    await click("#solution");
    assert(await page.evaluate(() => !boards.puzzle.arrow && hintStep === 1));
    await click('[data-page="overview"]');
    assert.match(await page.textContent("#start-daily"), /Resume/);
    await click("#start-daily");
    assert.equal(await page.evaluate(() => activeDrill.session), drill);
    await click("#hint");
    await waitFor(() => !!boards.puzzle.arrow);
    console.log(
      "PASS daily session resumes in place with its hint, repeat clue and full arrow",
    );
    for (const [width, height] of [
      [1366, 768],
      [1024, 768],
      [768, 1024],
      [390, 844],
      [320, 680],
    ]) {
      await page.setViewportSize({ width, height });
      await click('[data-page="puzzles"]');
      await page.waitForTimeout(180);
      const metrics = await page.evaluate(() => {
        const box = (id) => document.querySelector(id).getBoundingClientRect();
        return {
          top: box("#training-test").top - box("#training-daily").top,
          actions: box("#hint").bottom,
          limit: innerWidth <= 760 ? box("aside>nav").top : innerHeight,
        };
      });
      assert(Math.abs(metrics.top) < 5);
      assert(
        metrics.actions <= metrics.limit,
        JSON.stringify({ width, ...metrics }),
      );
      await click('[data-page="play"]');
      assert(await page.isDisabled("#review-current"));
      assert(
        await page.evaluate(() => {
          const b = document
            .querySelector("#coach-hint")
            .getBoundingClientRect();
          return (
            b.bottom <=
            (innerWidth <= 760
              ? document.querySelector("aside>nav").getBoundingClientRect().top
              : innerHeight)
          );
        }),
        "Coach hint visibility at " + width,
      );
      await click('[data-page="overview"]');
      assert(
        await page.evaluate(
          () =>
            document.querySelector(".brand").getBoundingClientRect().right <=
            document.querySelector("#voice-toggle").getBoundingClientRect()
              .left,
        ),
      );
      await click("#home-find");
      assert(
        await page.evaluate(
          () =>
            document.querySelector("#game-finder").scrollWidth <=
            document.querySelector("#game-finder").clientWidth,
        ),
      );
      await page.keyboard.press("Escape");
    }
    console.log(
      "PASS one-row training controls and reachable hints on laptops and phones",
    );
    await page.setViewportSize({ width: 1366, height: 768 });
    await click("#hero-play");
    await click('#play-board [data-square="e2"]');
    await click('#play-board [data-square="e4"]');
    await waitFor(
      () => playedMoves.length >= 2 && !botBusy && !boards.play.busy,
    );
    await click('[data-page="overview"]');
    assert.match(await page.textContent("#hero-play"), /Resume/);
    const liveFen = await page.evaluate(() => boards.play.fen);
    await click("#hero-play");
    assert.equal(await page.evaluate(() => boards.play.fen), liveFen);
    console.log("PASS resume live game without resetting the board");
    await waitFor(() => lastCoach && !document.querySelector("#coach-best").disabled);
    await click("#coach-best");
    assert.notEqual(await page.evaluate(() => boards.play.fen), liveFen);
    await click('[data-page="overview"]');
    await click("#hero-play");
    assert.equal(await page.evaluate(() => boards.play.fen), liveFen);
    assert(await page.evaluate(() => canInteract("play")));
    await click("#coach-best");
    assert.equal(await page.textContent("#play-flip"), "Back to game");
    await click("#play-flip");
    assert(await page.evaluate(() => !coachPreview && canInteract("play")));
    console.log("PASS leave a move comparison by navigating or using the board control");
    const beforeHint = await page.textContent("#coach-explanation");
    let releaseHint;
    const delayed = new Promise((resolve) => { releaseHint = resolve; });
    await page.route("**/api/coach", async (route) => {
      await delayed;
      await route.fulfill({ json: { best: "g1f3", best_san: "Nf3" } });
    });
    const requested = page.waitForRequest("**/api/coach");
    await click("#coach-hint");
    await requested;
    await click('[data-page="settings"]');
    releaseHint();
    await waitFor(() => !document.querySelector("#coach-hint").hasAttribute("aria-busy"));
    await click("#settings-back");
    assert.equal(await page.textContent("#coach-explanation"), beforeHint);
    assert(await page.evaluate(() => !boards.play.arrow && canInteract("play")));
    assert(await page.isEnabled("#coach-hint"));
    console.log("PASS leaving Play cancels a pending hint before it can interrupt another section");
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
    if (server.exitCode === null)
      await new Promise((resolve) => server.once("exit", resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
