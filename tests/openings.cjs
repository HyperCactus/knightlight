const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { chromium } = require("playwright");
const { allocatePort } = require("./support.cjs");
const root = path.resolve(__dirname, ".."),
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "knightlight-opening-"));
for (const name of ["static", "scripts", "vendor"])
  fs.symlinkSync(path.join(root, name), path.join(dir, name));
fs.mkdirSync(path.join(dir, "data"));
fs.symlinkSync(
  path.join(root, "data/openings"),
  path.join(dir, "data/openings"),
);
fs.writeFileSync(
  path.join(dir, "example.pgn"),
  `[White "Ada"]
[Black "Tester"]
[Date "2026.11.05"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 1-0

[White "Bea"]
[Black "Tester"]
[Date "2026.11.06"]
[Result "1-0"]

1. e4 c5 2. Nc3 Nc6 3. g3 1-0

[White "Tester"]
[Black "Visitor"]
[Date "2026.11.07"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 a6 1-0

[White "Tester"]
[Black "Charlie"]
[Date "2026.11.04"]
[Result "1/2-1/2"]

1. c4 e5 2. g3 Nf6 3. Bg2 1/2-1/2
`,
);
const port = allocatePort(),
  base = `http://127.0.0.1:${port}`;
const startServer = () =>
  spawn(path.join(root, "target/release/chess-study"), [], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), CHESS_PLAYER: "Tester" },
  });
let logs = "",
  browser;
let server = startServer();
server.stdout.on("data", (b) => (logs += b));
server.stderr.on("data", (b) => (logs += b));
async function ready() {
  for (let n = 0; ; n++) {
    try {
      if ((await (await fetch(base + "/api/data")).json()).ready) break;
    } catch {}
    if (n > 300 || server.exitCode !== null) throw Error(logs);
    await new Promise((r) => setTimeout(r, 100));
  }
}
async function stopServer() {
  if (server.exitCode === null) {
    const exit = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exit;
  }
}
(async () => {
  await ready();
  if (process.argv.includes("--audit")) {
    const entries = await (await fetch(base + "/api/openings")).json();
    const lessons = {};
    for (const { id } of entries) {
      if (!lessons[id]) {
        const response = await fetch(base + "/api/openings/" + id);
        assert(response.ok, id);
        lessons[id] = await response.json();
      }
    }
    const check = spawnSync(
      "vendor/maia-env/bin/python",
      ["tests/opening-audit.py"],
      {
        cwd: root,
        input: JSON.stringify(lessons),
        stdio: ["pipe", "inherit", "inherit"],
        timeout: 180000,
      },
    );
    if (check.error) throw check.error;
    assert.equal(check.status, 0);
    return;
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
  page.setDefaultTimeout(9000);
  const click = (sel) => page.locator(sel).click();
  const wait = (f) => page.waitForFunction(f);
  const at = (n) =>
    page.waitForFunction(
      (ply) => openingSession?.ply === ply && canInteract("opening"),
      n,
    );
  const move = async (uci) => {
    for (const sq of [uci.slice(0, 2), uci.slice(2)])
      await click('#opening-board [data-square="' + sq + '"]');
  };
  const errorsInSaves = [];
  page.on("request", (r) => {
    if (
      r.method() === "POST" &&
      /\/api\/(games|attempts|drills\/|imports)/.test(r.url())
    )
      errorsInSaves.push(r.url());
    if (r.url().endsWith("/api/coach") && r.postDataJSON().learn !== false)
      errorsInSaves.push("learn");
  });
  await page.goto(base);
  await wait(() => data?.ready);
  const games = await page.evaluate(() => data.games);
  const readPractice = async () =>
    (await fetch(base + "/api/practice?compact=true")).json();
  const before = await readPractice();
  await click("#overview-openings");
  await at(1);
  assert.deepEqual(
    await page.evaluate(() => [
      openingSession.line.id,
      boards.opening.flip,
      openingChoices.length,
    ]),
    ["sicilian", true, 24],
  );
  assert.match(await page.textContent("#opening-stats"), /2 losses/);
  const board = () => page.locator("#opening-board").boundingBox();
  const origin = await board();
  await click("#opening-flip");
  assert(
    await page.evaluate(
      () => !boards.opening.flip && boards.opening.playerSide === "black",
    ),
  );
  await move("e7e5");
  await wait(() => boards.opening.badge);
  assert.match(await page.textContent("#opening-feedback"), /works too/);
  await at(1);
  await move("c7c5");
  await at(3);
  assert.match(await page.textContent("#opening-habit"), /c5 in 2 of 2/);
  assert.deepEqual(await board(), origin);
  await click("#opening-hint");
  assert.deepEqual(
    await page.evaluate(() => [boards.opening.hint, boards.opening.arrow]),
    ["d7", null],
  );
  await click("#opening-show");
  assert.equal(await page.evaluate(() => boards.opening.arrow), "d7d6");
  await click("#opening-show");
  await at(5);
  await click("#opening-white");
  await at(0);
  await page.selectOption("#opening-select", "italian");
  await wait(
    () => openingSession?.line.id === "italian" && canInteract("opening"),
  );
  await move("e2e4");
  await at(2);
  await move("g1f3");
  await at(4);
  assert.equal(
    await page.locator('#opening-board .fact-square[data-square="f7"]').count(),
    1,
  );
  assert.equal(
    await page.locator("#opening-board .evidence-overlay").count(),
    0,
  );
  console.log(
    "PASS history-based suggestion, Black moves, a sound deviation, help stages and a flip independent of side",
  );
  await click("#opening-test");
  await at(0);
  assert.equal(await page.locator("#opening-listen").isDisabled(), true);
  assert.equal(await page.locator("#opening-board .fact-square").count(), 0);
  assert.doesNotMatch(await page.textContent("#opening-log"), /e4/);
  assert.doesNotMatch(await page.textContent("#opening-sample"), /e4/);
  const complete = async (help) => {
    for (const [i, uci] of ["e2e4", "g1f3", "f1c4", "c2c3", "d2d3"].entries()) {
      await at(i * 2);
      if (help && (i === 1 || i === 3)) await click("#opening-hint");
      await move(uci);
    }
    await wait(() => openingSession?.phase === "done");
  };
  await page.route(
    "**/api/openings/italian",
    (r) => (r.request().method() === "POST" ? r.abort() : r.continue()),
    { times: 1 },
  );
  await complete(true);
  await page.waitForSelector("#opening-save");
  assert.match(await page.textContent("#opening-heading"), /3 of 5/);
  await click("#opening-replay");
  assert.equal(await page.isDisabled("#opening-prev"), true);
  await click('#opening-log [data-ply="4"]');
  const relation = (from, to) =>
    page
      .locator(
        '#opening-board .pressure-arrow[data-from="' +
          from +
          '"][data-to="' +
          to +
          '"]',
      )
      .count();
  assert.equal(await relation("c4", "f7"), 1);
  assert.match(await page.textContent("#opening-cue"), /protected only/);
  await click("#opening-forward");
  assert.equal(await relation("c5", "f2"), 1);
  assert.match(await page.textContent("#opening-turn"), /Black/);
  assert.equal(await page.evaluate(() => canInteract("opening")), false);
  await click("#opening-prev");
  assert.equal(await relation("c4", "f7"), 1);
  await page.keyboard.press("ArrowRight");
  assert.equal(await relation("c5", "f2"), 1);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await relation("c4", "f7"), 1);
  await click("#opening-save");
  await wait(() => openingSession.line.progress?.tests === 1);
  assert.match(await page.textContent("#opening-cue"), /protected only/);
  await click("#opening-result");
  assert.match(await page.textContent("#opening-heading"), /3 of 5/);
  assert.match(await page.textContent("#opening-feedback"), /Saved/);
  assert.equal(await page.locator("#opening-board .fact-square").count(), 0);
  console.log(
    "PASS guided goal diagrams and two-sided replay without re-scoring",
  );
  assert.deepEqual(
    await page.evaluate(() => openingSession.line.progress.missed),
    [2, 6],
  );
  assert.deepEqual(await page.evaluate(() => data.games), games);
  assert.deepEqual(errorsInSaves, []);
  const after = await readPractice();
  assert.deepEqual(
    [after.xp, after.daily_unique],
    [before.xp, before.daily_unique],
  );
  console.log(
    "PASS spoiler-free memory test, first-try scoring, storage retry and unchanged game history",
  );
  await page.goto("about:blank");
  await stopServer();
  server = startServer();
  await ready();
  await page.goto(base);
  await wait(() => data?.ready);
  await click('[data-page="puzzles"]');
  await click("#training-openings");
  await at(1);
  await click("#opening-white");
  await page.selectOption("#opening-select", "italian");
  await page.waitForSelector("#opening-retry");
  await click("#opening-retry");
  await at(2);
  assert.deepEqual(await page.evaluate(() => openingSession.turns), [2, 6]);
  await move("g1f3");
  await at(6);
  await move("c2c3");
  await wait(() => openingSession.phase === "done");
  assert.equal(
    await page.evaluate(() => openingSession.line.progress.tests),
    1,
  );
  await click("#opening-again");
  await complete(false);
  await wait(() => openingSession.line.progress.tests === 2);
  assert.deepEqual(await page.evaluate(() => openingSession.line.progress), {
    due_in: 1,
    tests: 2,
    perfect: 1,
    missed: [],
  });
  console.log(
    "PASS retry only missed decisions after a Rust service restart and clear misses with a clean test",
  );
  await click("#opening-learn");
  await at(0);
  const request = page.waitForRequest("**/api/coach");
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  await page.route(
    "**/api/coach",
    async (r) => {
      await gate;
      await r.fulfill({ json: { grade: "blunder", san: "stale", loss: 900 } });
    },
    { times: 1 },
  );
  await move("d2d4");
  await request;
  await move("e2e4");
  await at(2);
  release();
  await page.waitForTimeout(250);
  assert.doesNotMatch(await page.textContent("#opening-heading"), /stale/);
  await click("#opening-black");
  await click('[data-page="settings"]');
  await page.waitForTimeout(950);
  assert(
    await page.evaluate(
      () =>
        openingSession === null &&
        document.documentElement.dataset.view === "settings",
    ),
  );
  console.log(
    "PASS ignore a stale move assessment and cancel an opponent reply on navigation",
  );
  await click('[data-page="games"]');
  const chooseGame = async (opponent) => {
    const index = await page.evaluate(
      (name) => data.games.findIndex((g) => [g.black, g.white].includes(name)),
      opponent,
    );
    await page.selectOption("#review-select", String(index));
    await page.waitForFunction(
      (i) => currentReview && currentReviewGame === i,
      index,
      { timeout: 30000 },
    );
  };
  await chooseGame("Visitor");
  await page.evaluate(() => seekReview(4, { explain: false }));
  const reviewPosition = await page.evaluate(() => boards.game.fen);
  await click("#review-practice-opening");
  await at(6);
  assert.match(
    await page.textContent("#opening-game"),
    /opponent played 3… a6.*3… Bc5/,
  );
  assert.deepEqual(await page.evaluate(() => openingSession.turns), [6, 8]);
  await click("#opening-test");
  await at(0);
  assert(await page.isHidden("#opening-game"));
  assert.equal(await page.evaluate(() => openingSession.turns.length), 5);
  await click("#opening-back");
  await wait(
    () => document.documentElement.dataset.view === "games" && replayPly === 4,
  );
  assert.equal(await page.evaluate(() => boards.game.fen), reviewPosition);
  await chooseGame("Bea");
  await click("#review-practice-opening");
  await at(3);
  assert.match(
    await page.textContent("#opening-game"),
    /opponent played 2. Nc3.*2. Nf3/,
  );
  assert.equal(await page.evaluate(() => boards.opening.playerSide), "black");
  await click("#opening-back");
  await chooseGame("Charlie");
  await click("#review-practice-opening");
  await at(2);
  assert.match(await page.textContent("#opening-game"), /You played 2. g3/);
  assert.deepEqual(
    await page.evaluate(() => openingSession.turns),
    [2, 4, 6, 8],
  );
  await move("b1c3");
  await at(4);
  console.log(
    "PASS practise the first difference in a reviewed game from either side and return to the same review move",
  );
  await click('[data-page="overview"]');
  await click("#overview-openings");
  await at(1);
  for (const [width, height] of [
    [1366, 768],
    [1024, 768],
    [390, 844],
    [360, 740],
    [320, 680],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, 0));
    const geometry = await page.evaluate(() => {
      const board = document
        .querySelector("#opening-board")
        .getBoundingClientRect();
      const squares = [
        ...document.querySelectorAll("#opening-board .square"),
      ].map((el) => el.getBoundingClientRect());
      const bottom =
        innerWidth <= 760
          ? document.querySelector("nav").getBoundingClientRect().top
          : innerHeight;
      return {
        fits: squares.every(
          (r) =>
            r.left >= board.left - 1 &&
            r.right <= board.right + 1 &&
            r.bottom <= board.bottom + 1,
        ),
        count: squares.length,
        scroll: document.documentElement.scrollWidth,
        controls: document
          .querySelector("#opening-show")
          .getBoundingClientRect().bottom,
        bottom,
      };
    });
    assert.equal(geometry.count, 64);
    assert(
      geometry.fits &&
        geometry.scroll <= width &&
        geometry.controls <= geometry.bottom + 1,
      JSON.stringify({ width, geometry }),
    );
  }
  console.log("PASS board and controls at five desktop and phone sizes");
  assert.deepEqual(errors, []);
  assert.deepEqual(errorsInSaves, []);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    await stopServer();
    fs.rmSync(dir, { recursive: true, force: true });
  });
