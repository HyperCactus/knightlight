const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { allocatePort } = require("./support.cjs");
const root = path.resolve(__dirname, ".."),
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "knightlight-side-"));
for (const name of ["static", "scripts", "vendor"])
  fs.symlinkSync(path.join(root, name), path.join(dir, name));
fs.mkdirSync(path.join(dir, "data"));
fs.symlinkSync(
  path.join(root, "data/openings"),
  path.join(dir, "data/openings"),
);
const port = allocatePort(),
  base = `http://127.0.0.1:${port}`;
const server = spawn(path.join(root, "target/release/chess-study"), [], {
  cwd: dir,
  env: { ...process.env, PORT: String(port), CHESS_PLAYER: "Side tester" },
});
let logs = "",
  browser;
server.stdout.on("data", (b) => (logs += b));
server.stderr.on("data", (b) => (logs += b));
(async () => {
  for (let n = 0; ; n++) {
    try {
      if ((await (await fetch(base + "/api/data")).json()).ready) break;
    } catch {}
    if (n > 300 || server.exitCode !== null) throw Error(logs);
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({
    headless: true,
    args: ["--mute-audio", "--enable-automation"],
    ...(process.env.CHESS_TEST_BROWSER
      ? { executablePath: process.env.CHESS_TEST_BROWSER }
      : {}),
  });
  const session = await browser.newBrowserCDPSession();
  assert(
    (await session.send("Browser.getBrowserCommandLine")).arguments.includes(
      "--mute-audio",
    ),
  );
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
  });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("Browser error:", e.message);
  });
  const click = (selector) => page.locator(selector).click();
  const play = async (uci) => {
    for (const square of [uci.slice(0, 2), uci.slice(2, 4)]) {
      await click('#play-board [data-square="' + square + '"]');
    }
  };
  const ready = async (n) => {
    await page
      .waitForFunction(
        (count) =>
          playedMoves.length === count && !botBusy && canInteract("play"),
        n,
        { timeout: 9000 },
      )
      .catch(async (error) => {
        console.error(
          await page.evaluate(() => ({
            turn: boards.play.turn,
            side: boards.play.playerSide,
            busy: boards.play.busy,
            botBusy,
            playedMoves,
            gameFinished,
            newGameBusy,
            lesson: !!visualLesson,
            message: $("#play-message").textContent,
            retry: !$("#retry-bot").hidden,
          })),
        );
        throw error;
      });
  };
  const open = async () => {
    await page.goto(base);
    await page.waitForFunction(() => data?.ready && boards.play.turn);
    await click('[data-page="play"]');
  };
  const get = async (name) => (await fetch(base + "/api/" + name)).json();
  let failOnce = true;
  await page.route("**/api/bot", async (route) => {
    const body = route.request().postDataJSON();
    if (failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    }
    const move = body.moves.length ? "g2g4" : "f2f3";
    return route.fulfill({
      json: {
        move,
        style: "balanced",
        rating: 1300,
        inference_ms: 1,
        source: "Test opening",
      },
    });
  });
  await open();
  await click('[data-side="black"]');
  await page.waitForSelector("#retry-bot");
  assert.equal(await page.evaluate(() => canInteract("play")), false);
  await click("#retry-bot");
  await ready(1);
  assert.deepEqual(
    await page.evaluate(() => [
      boards.play.flip,
      boards.play.playerSide,
      assistSide("play"),
      playedMoves,
    ]),
    [true, "black", "black", ["f2f3"]],
  );
  assert.match(await page.textContent("#play-turn"), /Black to move/);
  assert.equal(
    await page
      .locator("#play-captured-black")
      .evaluate(
        (node) =>
          node.closest(".capture-line").previousElementSibling.textContent,
      ),
    "You captured",
  );
  await click("#play-flip");
  assert.deepEqual(
    await page.evaluate(() => [boards.play.flip, assistSide("play")]),
    [false, "black"],
  );
  await play("e7e5");
  await ready(3);
  await click("#take-back");
  await ready(1);
  await play("e7e5");
  await ready(3);
  console.log(
    "PASS opening failure, retry, Black input, manual flip, captures and takeback",
  );
  // Interrupt a genuine coaching variation. Also simulate an older corrupted
  // FEN and verify that restoration replays committed history, not the example.
  const live = await page.evaluate(async () => {
    const current = boards.play.fen;
    const demo = await api("coach", { fen: startFen, uci: "d2d4" });
    startVisualLesson("play", demo, false);
    return current;
  });
  await page.waitForFunction(
    (fen) => visualLesson && boards.play.fen !== fen,
    live,
  );
  const saved = await page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
    const saved = JSON.parse(localStorage.getItem("chess-active-game"));
    return [saved.fen, saved.playerSide];
  });
  assert.deepEqual(saved, [live, "black"]);
  await open();
  await ready(3);
  assert.deepEqual(
    await page.evaluate(() => [boards.play.fen, boards.play.flip]),
    [live, true],
  );
  await page.evaluate(() => {
    const set = localStorage.setItem.bind(localStorage);
    localStorage.__proto__.setItem = function (key, value) {
      if (key === "chess-active-game")
        value = JSON.stringify({ ...JSON.parse(value), fen: startFen });
      return set(key, value);
    };
    persistBoard();
  });
  await open();
  await ready(3);
  assert.equal(await page.evaluate(() => boards.play.fen), live);
  console.log(
    "PASS interruption saves the live board and recovery repairs an older divergent position",
  );
  await play("d8h4");
  await page.waitForFunction(() => completedGame?.summary);
  assert.equal(await page.getAttribute("#game-result", "data-verdict"), "win");
  assert.match(await page.textContent("#game-result-title"), /won/i);
  const game = (await get("data")).games.at(-1);
  assert.equal(game.black, "Side tester");
  assert.equal(game.result, "0-1");
  assert.equal(game.white_elo, 1300);
  assert(game.rating_sample > game.black_elo);
  assert.equal((await get("profile")).rating_history.at(-1).score, 1);
  assert.equal(
    JSON.parse(
      fs.readFileSync(path.join(dir, "data/learning.json")),
    ).rating_history.at(-1).score,
    1,
  );
  const pgn = await (await fetch(base + "/api/games/pgn")).text();
  assert.match(pgn, /\[Black "Side tester"\]/);
  assert.match(pgn, /Qh4#\s+0-1/);
  const changed = await fetch(base + "/api/games", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...game, player_side: "white" }),
  });
  assert.equal(changed.status, 409);
  await click("#review-finished");
  await page.waitForFunction(() => currentReview && boards.game.flip);
  assert.deepEqual(
    await page.evaluate(() => currentReview.moves.map((m) => m.player)),
    [false, true, false, true],
  );
  console.log(
    "PASS Black checkmate, learner and profile scoring, side lock, PGN and oriented review",
  );
  await click('[data-page="play"]');
  await click("#new-game");
  await ready(0);
  assert.equal(await page.evaluate(() => boards.play.flip), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(300);
  const chooser = await page.locator('[data-side="black"]').boundingBox();
  assert(
    chooser.y >= 0 && chooser.y + chooser.height < 780,
    "Choose Black should be visible without scrolling",
  );
  const topBeforeOpening = await page
    .locator("#play-board")
    .evaluate((el) => el.getBoundingClientRect().top + scrollY);
  const randomSide = async (roll) =>
    page.evaluate((roll) => {
      const rand = Math.random;
      try {
        Math.random = () => roll;
        document.querySelector('[data-side="random"]').click();
      } finally {
        Math.random = rand;
      }
    }, roll);
  await randomSide(0.1);
  assert.equal(await page.evaluate(() => boards.play.playerSide), "white");
  await randomSide(0.9);
  await ready(1);
  assert.equal(await page.evaluate(() => boards.play.playerSide), "black");
  assert.equal(
    await page
      .locator("#play-board")
      .evaluate((el) => el.getBoundingClientRect().top + scrollY),
    topBeforeOpening,
  );
  await click("#game-options summary");
  await click("#resign-game");
  await page.waitForFunction(() => completedGame?.index !== undefined);
  assert.equal(await page.getAttribute("#game-result", "data-verdict"), "loss");
  assert.equal((await get("data")).games.at(-1).result, "1-0");
  assert.equal((await get("profile")).rating_history.at(-1).score, 0);
  await click("#play-again");
  await ready(0);
  await page.unroute("**/api/bot");
  await click('[data-side="black"]');
  await ready(1);
  assert.equal((await page.evaluate(() => playedMoves)).length, 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS mobile side choice, resignation and live model opening as White",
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
