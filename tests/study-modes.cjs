// Real Rust service, isolated profile, and verified-muted headless Chromium.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const root = path.resolve(__dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "knightlight-study-"));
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
  await page.addInitScript(() =>
    localStorage.setItem(
      "chess-preferences",
      JSON.stringify({ voice: false, motion: "reduced" }),
    ),
  );
  // Let the local service respond before the last board dependencies load.
  await page.route("**/lessons.js*", async (route) => {
    await delay(200);
    await route.continue();
  });
  await page.goto(base);
  const click = (s) => page.locator(s).click();
  const ready = () =>
    page.waitForFunction(() => activeDrill && !boards.puzzle.busy);
  const move = async (board, u) => {
    for (const sq of [u.slice(0, 2), u.slice(2, 4)])
      await click(`#${board}-board [data-square="${sq}"]`);
  };
  await ready();
  await click('[data-page="puzzles"]');
  await page.evaluate(() => startPosition("lichess-fork", 0, true));
  const original = await page.evaluate(() => boards.puzzle.fen);
  await move("puzzle", "e5d3");
  await page.waitForFunction(
    () => activeDrill.revision === 1 && !boards.puzzle.busy,
  );
  assert.match(await page.textContent("#puzzle-message"), /rook.*knight.*d3/i);
  assert.equal(await page.locator("#puzzle-evidence button").count(), 0);
  await click("#retry-reply");
  assert.deepEqual(
    await page.evaluate(() => visualLesson.steps.map((s) => s.uci)),
    ["e5d3", "d8d3"],
  );
  await click(
    '#puzzle-lesson-player button[aria-label="Next explanation step"]',
  );
  await page.waitForFunction(
    () =>
      visualLesson.index === 1 &&
      boards.puzzle.fen === visualLesson.steps[1].fen,
  );
  await click("#puzzle-flip");
  assert.equal(await page.evaluate(() => boards.puzzle.fen), original);
  await move("puzzle", "e5f7");
  await page.waitForFunction(
    () => !boards.puzzle.busy && activeDrill.turns === 1,
  );
  await move("puzzle", "f7d8");
  await page.waitForFunction(() => puzzleSolved && !boards.puzzle.busy);
  const finish = await page.evaluate(() => boards.puzzle.fen);
  await click("#puzzle-listen");
  const lesson = await page.evaluate(() => visualLesson.steps);
  assert.equal(lesson[0].uci, "e5f7");
  assert.match(lesson[0].text, /rook/);
  assert.deepEqual(
    lesson[1].sequence.map((m) => m.uci),
    ["h8g8", "f7d8"],
  );
  assert.equal(lesson[1].sequence.at(-1).fen, finish);
  await click("#puzzle-flip");
  assert.equal(await page.evaluate(() => boards.puzzle.fen), finish);
  assert.deepEqual(
    await page.evaluate(() => [activeDrill.best, activeDrill.evidence]),
    [null, []],
  );
  assert.match(
    await page.textContent("#reflection-card h4"),
    /checking the king/,
  );
  await page.getByRole("button", { name: "rook on d8", exact: true }).click();
  await page.waitForSelector(".reflection-option.correct");
  const practice = await get("practice");
  assert.equal(practice.cards["lichess-fork"].recall_correct, 1);
  const forks = practice.themes.find((t) => t.name.includes("Forks"));
  assert.equal(forks.attempts, 1);
  assert.equal(forks.clean, 0);
  console.log(
    "PASS refutation without the solution, automatic board recovery and fork recall on the first decision",
  );
  await click("#training-test");
  await page.waitForFunction(
    () => puzzleTest && activeDrill && !boards.puzzle.busy,
  );
  assert.equal(await page.evaluate(() => trainingQueue.length), 5);
  const seen = new Set();
  for (let n = 0; n < 5; n++) {
    await page.waitForFunction(
      (i) => sessionCursor === i && activeDrill && !boards.puzzle.busy,
      n,
    );
    const id = await page.evaluate(() => currentPuzzle.id);
    assert(!seen.has(id));
    seen.add(id);
    assert.equal(await page.textContent("#puzzle-theme"), "Find the best move");
    assert(!/mate/i.test(await page.textContent("#puzzle-board-objective")));
    if (n === 1) {
      await click("#hint");
      await ready();
    }
    if (n !== 2) {
      while (!(await page.evaluate(() => puzzleSolved))) {
        await move("puzzle", await page.evaluate(() => currentPuzzle.best));
        await ready();
        assert(await page.evaluate(() => activeDrill.accepted));
      }
    }
    await click("#next-puzzle");
  }
  await page.waitForSelector("#session-complete");
  assert.match(await page.textContent("#session-result"), /3 of 5/);
  assert.equal(await page.locator("#test-results .test-missed").count(), 2);
  const missed = await page.evaluate(() =>
    puzzleTest.results.filter((r) => !r.clean).map((r) => r.id),
  );
  const xp = (await get("practice")).xp;
  await click("#retry-set");
  await page.waitForFunction(
    () => puzzleTest.retry && activeDrill && !boards.puzzle.busy,
  );
  assert.deepEqual(await page.evaluate(() => trainingQueue), missed);
  await move("puzzle", await page.evaluate(() => currentPuzzle.best));
  await ready();
  assert.equal((await get("practice")).xp, xp);
  console.log(
    "PASS five distinct hidden-theme puzzles, hints and skips counted, targeted retry and no duplicate XP",
  );
  const games = (await get("data")).games;
  await click('[data-page="games"]');
  for (const [id, g] of games.entries()) {
    const black = g.black === "Study";
    await page.selectOption("#review-select", String(id));
    await page.waitForFunction(
      (i) => currentReviewGame === i && currentReview?.moves.length,
      id,
    );
    await page.evaluate(() =>
      seekReview(2, { context: false, explain: false }),
    );
    const prior = await page.evaluate(() => [
      boards.game.fen,
      boards.game.flip,
      replayPly,
    ]);
    await click("#second-chance");
    await page.waitForFunction(() => opponentChallenge?.phase === "solving");
    assert.equal(await page.evaluate(() => boards.game.flip), black);
    assert(!(await page.locator(".move-panel").isVisible()));
    assert(!(await page.locator("#review-story").isVisible()));
    assert.equal(await page.locator("#game-board .last-move").count(), 0);
    if (!black) {
      await move("game", "a2a3");
      await page.waitForFunction(
        () => !boards.game.busy && opponentChallenge?.attempts === 1,
      );
      assert(await page.evaluate(() => canInteract("game")));
      await move("game", "h5f7");
    } else await click("#perspective-reveal");
    await page.waitForFunction(() => opponentChallenge?.phase === "complete");
    assert.match(
      await page.textContent("#game-message"),
      /In the game you played/,
    );
    await click("#perspective-continue");
    assert.deepEqual(
      await page.evaluate(() => [boards.game.fen, boards.game.flip, replayPly]),
      prior,
    );
  }
  assert.deepEqual((await get("data")).games, games);
  console.log(
    "PASS Second Chance on both sides, retry, reveal, spoiler suppression and exact review restoration",
  );
  await page.route("**/api/practice?*", async (route) => {
    await delay(350);
    await route.continue();
  });
  await page.evaluate(async () => {
    const pending = beginDaily();
    navigate("settings");
    await pending;
  });
  assert(await page.locator("#settings").isVisible());
  await page.unroute("**/api/practice?*");
  console.log(
    "PASS a delayed practice request cannot reopen training over a different section",
  );
  for (const [width, height] of [
    [1366, 768],
    [1280, 720],
    [1024, 768],
    [390, 844],
    [360, 740],
  ]) {
    await page.setViewportSize({ width, height });
    for (const name of ["games", "play", "puzzles"]) {
      await page.evaluate((n) => navigate(n), name);
      await page.waitForTimeout(150);
      const bounds = await page.evaluate(() => {
        const board = document
          .querySelector(".active.page .board")
          .getBoundingClientRect();
        return {
          bottom: board.bottom,
          width: document.documentElement.scrollWidth,
          limit:
            innerWidth <= 760
              ? document.querySelector("aside>nav").getBoundingClientRect().top
              : innerHeight,
        };
      });
      if (name === "play") {
        const controls = await page.evaluate(() => {
          const box = (selector) =>
            document.querySelector(selector).getBoundingClientRect();
          const toolbar = box("#play .play-toolbar");
          const captures = box("#play .capture-summary");
          return {
            overlaps:
              toolbar.left < captures.right &&
              captures.left < toolbar.right &&
              toolbar.top < captures.bottom &&
              captures.top < toolbar.bottom,
            desktopVisible: innerWidth <= 1000 || toolbar.bottom <= innerHeight,
          };
        });
        assert.deepEqual(
          controls,
          { overlaps: false, desktopVisible: true },
          "Play controls at " + width,
        );
      }
      assert(
        bounds.width <= width && bounds.bottom <= bounds.limit,
        JSON.stringify({ width, name, bounds }),
      );
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS full boards fit on five laptop and phone sizes");
  await page.route("**/api/data", async (route) => {
    const result = await route.fetch();
    await route.fulfill({ json: { ...(await result.json()), games: [] } });
  });
  await page.evaluate(async () => {
    await poll();
    navigate("games");
  });
  await page.waitForSelector("#review-empty");
  assert(!(await page.locator("#export-game").isVisible()));
  assert(await page.locator("#import-pgn").isVisible());
  await click("#review-start-game");
  assert(await page.locator("#play-board").isVisible());
  assert.deepEqual(errors, []);
  console.log(
    "PASS empty review library offers import and play with no stale board",
  );
  await page.unroute("**/api/data");
  await page.evaluate(async () => {
    navigate("puzzles");
    puzzleTest = null;
    dailyMode = false;
    useReviewQueue(false);
    await startPosition("lichess-fork", 0, true);
  });
  await click("#hint");
  await page.waitForFunction(() => hintStep === 1 && !boards.puzzle.busy);
  assert.match(
    await page.textContent("#puzzle-board-feedback"),
    /knight.*check.*rook/,
  );
  assert.equal(await page.locator("#puzzle-board .board-arrow").count(), 0);
  assert.deepEqual(
    await page
      .locator("#puzzle-board .fact-square")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.square).sort()),
    ["d8", "h8"],
  );
  assert.equal(
    await page.getAttribute("#puzzle-board .hinted", "data-square"),
    "e5",
  );
  await click("#hint");
  await page.waitForFunction(() => hintStep === 2 && !boards.puzzle.busy);
  assert.equal(await page.locator("#puzzle-board .fact-square").count(), 0);
  assert.equal(await page.locator("#puzzle-board .board-arrow").count(), 1);
  console.log(
    "PASS fork clue highlights both targets and reserves the destination for hint two",
  );
  // The same-day repeat earns no extra XP. A later wrong attempt must
  // survive a reload, even if the app closes before the drill is finished.
  const solveFork = async () => {
    await move("puzzle", "e5f7");
    await page.waitForFunction(
      () => activeDrill.turns === 1 && !boards.puzzle.busy,
    );
    await move("puzzle", "f7d8");
    await page.waitForFunction(() => puzzleSolved && !boards.puzzle.busy);
  };
  await page.evaluate(() => startPosition("lichess-fork", 0, true));
  await solveFork();
  const beforeMiss = await get("practice");
  assert(!beforeMiss.missed.some((p) => p.id === "lichess-fork"));
  await page.evaluate(() => startPosition("lichess-fork", 0, true));
  await move("puzzle", "e5d3");
  await page.waitForFunction(
    () => activeDrill.revision === 1 && !boards.puzzle.busy,
  );
  const afterMiss = await get("practice");
  assert.equal(afterMiss.xp, beforeMiss.xp);
  assert.equal(afterMiss.total, beforeMiss.total);
  assert(afterMiss.missed.some((p) => p.id === "lichess-fork"));
  assert(
    JSON.parse(fs.readFileSync(path.join(dir, "data/practice.json")))
      .unfinished["lichess-fork"],
  );
  await page.reload();
  await page.waitForSelector("#overview-missed");
  await page.waitForFunction(() => !drillLoading && !boards.puzzle.busy);
  let release;
  const blocked = new Promise((resolve) => (release = resolve));
  await page.route(
    "**/api/drills",
    async (route) => {
      await blocked;
      await route.continue();
    },
    { times: 1 },
  );
  await page.evaluate(() => {
    void startPosition("lichess-fork", 0, true);
  });
  await page.waitForFunction(() => drillLoading);
  await click("#overview-missed");
  release();
  await page.waitForFunction(
    () => puzzleTest?.retry && activeDrill && !boards.puzzle.busy,
  );
  assert.deepEqual(
    await page.evaluate(() => trainingQueue),
    afterMiss.missed.map((p) => p.id),
  );
  for (const p of afterMiss.missed) {
    if (p.id === "lichess-fork") break;
    await click("#next-puzzle");
    await ready();
  }
  assert.equal(await page.evaluate(() => currentPuzzle.id), "lichess-fork");
  await solveFork();
  const cleared = await get("practice");
  assert(!cleared.missed.some((p) => p.id === "lichess-fork"));
  assert.equal(cleared.xp, beforeMiss.xp);
  assert.deepEqual(errors, []);
  console.log(
    "PASS a missed position survives reload, starts with one click during preparation and clears on a clean retry",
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
