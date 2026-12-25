const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { allocatePort } = require("./support.cjs");
const root = path.resolve(__dirname, ".."),
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "knightlight-line-"));
for (const name of ["static", "scripts", "vendor"])
  fs.symlinkSync(path.join(root, name), path.join(dir, name));
fs.mkdirSync(path.join(dir, "data"));
fs.symlinkSync(
  path.join(root, "data/openings"),
  path.join(dir, "data/openings"),
);
fs.writeFileSync(
  path.join(dir, "example.pgn"),
  `[White "Tester"]
[Black "Visitor"]
[Date "2026.11.06"]
[Result "0-1"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. a3 Nxh5 0-1
`,
);
const port = allocatePort(),
  base = `http://127.0.0.1:${port}`;
const server = spawn(path.join(root, "target/release/chess-study"), [], {
  cwd: dir,
  env: { ...process.env, PORT: String(port), CHESS_PLAYER: "Tester" },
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
  page.setDefaultTimeout(9000);
  const click = (sel) => page.locator(sel).click();
  const wait = (f) => page.waitForFunction(f);
  const fen = () => page.evaluate(() => boards.game.fen);
  const at = async (n) =>
    page.waitForFunction(
      (index) => exploration?.index === index && !boards.game.busy,
      n,
    );
  const move = async (uci) => {
    const next = await page.evaluate(() => exploration.index + 1);
    for (const sq of [uci.slice(0, 2), uci.slice(2)])
      await click('#game-board [data-square="' + sq + '"]');
    await at(next);
  };
  const enter = async () => {
    await click("#review-explore");
    await at(0);
  };
  const jump = (n) =>
    page.evaluate((p) => seekReview(p, { context: false, explain: false }), n);
  const saves = [],
    analysis = [];
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const route = new URL(r.url()).pathname;
    if (route === "/api/coach") analysis.push(r.postDataJSON());
    if (/practice|progress|imports|answer|result|attempts|games/.test(route))
      saves.push(route);
  });
  await page.goto(base);
  await wait(() => data?.ready);
  await click('[data-page="games"]');
  await wait(() => currentReview?.moves.length === 8);
  const originalGames = await page.evaluate(() => data.games);
  await jump(7);
  const saved = await fen();
  const rect = () => page.locator("#game-board").boundingBox();
  const origin = await rect();
  await enter();
  assert.deepEqual(await rect(), origin);
  await click("#explore-replace");
  await wait(() => exploration.prefix.length === 6 && canInteract("game"));
  assert.match(await page.textContent("#explore-compare"), /a3.*Blunder/);
  await move("h5f7");
  await wait(() => !document.querySelector("#explore-explain").disabled);
  assert.match(
    await page.textContent("#explore-turn"),
    /White wins by checkmate/,
  );
  assert.match(await page.textContent("#explore-copy"), /bishop/i);
  assert.equal(
    await page
      .locator('#game-board .support-arrow[data-from="c4"][data-to="f7"]')
      .count(),
    1,
  );
  assert.doesNotMatch(
    await page.textContent("#explore-copy"),
    /Best move|Qxf7/,
  );
  assert.match(await page.textContent("#explore-title"), /Qxf7# instead of a3/);
  assert.match(
    await page.textContent("#explore-compare"),
    /Your line.*White wins/,
  );
  assert.equal(await page.evaluate(() => canInteract("game")), false);
  const mate = await fen();
  await click("#explore-explain");
  await wait(() => visualLesson?.name === "game");
  await click("#game-lesson-player .lesson-return");
  assert.equal(await fen(), mate);
  await click("#explore-flip");
  await page.keyboard.press("ArrowLeft");
  await at(0);
  assert.equal(await page.locator("#game-board .support-arrow").count(), 0);
  assert.equal(await page.evaluate(() => boards.game.flip), true);
  await page.keyboard.press("ArrowRight");
  await at(1);
  assert.equal(await fen(), mate);
  await page.keyboard.press("Escape");
  assert.equal(await fen(), saved);
  assert.deepEqual(
    await page.evaluate(() => [exploration, replayPly, boards.game.flip]),
    [null, 7, false],
  );
  console.log(
    "PASS try a missed checkmate, explain it, undo, redo and restore the original game",
  );
  await jump(0);
  await enter();
  await move("e2e4");
  await move("e7e5");
  await click("#explore-undo");
  await at(1);
  await move("c7c5");
  assert(await page.isDisabled("#explore-redo"));
  assert.match(await page.textContent("#explore-line"), /e4.*c5/);
  assert.doesNotMatch(await page.textContent("#explore-line"), /e5/);
  await click("#explore-hint");
  await wait(() => boards.game.hint);
  assert.equal(await page.evaluate(() => boards.game.arrow), null);
  assert.equal(await page.locator("#game-board .hinted").count(), 1);
  await click("#explore-hint");
  await wait(() => boards.game.arrow);
  const reply = await page.evaluate(() => boards.game.arrow);
  await click("#explore-best");
  await at(3);
  assert.equal(await page.evaluate(() => exploration.frames[3].uci), reply);
  await click("#explore-line button:nth-child(2)");
  await at(1);
  await click("#explore-reset");
  await at(0);
  assert.equal(await page.locator("#explore-line button").count(), 1);
  for (let i = 0; i < 2; i++)
    for (const u of ["g1f3", "g8f6", "f3g1", "f6g8"]) await move(u);
  assert.match(await page.textContent("#explore-turn"), /threefold/i);
  assert(await page.isDisabled("#explore-best"));
  await click("#review-explore");
  console.log(
    "PASS play either color, replace a branch, use a hint and engine reply, and recognize a draw",
  );
  await jump(2);
  await click("#review-best");
  await click("#variation-moves button:first-child");
  await wait(() => boards.game.fen === currentReview.moves[1].best_line[0].fen);
  const pv = await fen();
  await enter();
  assert.equal(await fen(), pv);
  await click("#explore-best");
  await at(1);
  await click("#review-explore");
  assert.equal(
    await fen(),
    await page.evaluate(() => currentReview.moves[1].after),
  );
  console.log("PASS explore the displayed engine continuation");
  await jump(0);
  await enter();
  await click("#explore-auto");
  await move("e2e4");
  await at(2);
  await wait(() => exploration.frames[2]?.record);
  assert.deepEqual(
    await page.evaluate(() => {
      const f = exploration.frames[2];
      return [
        f.source,
        f.record.player,
        f.record.ply,
        f.board.turn,
        canInteract("game"),
      ];
    }),
    ["bot", false, 1, "white", true],
  );
  assert.match(
    await page.evaluate(() => lessonPlan(exploration.frames[2].record)[0].text),
    /^The bot played/,
  );
  await click("#explore-reset");
  const botRequest = page.waitForRequest("**/api/bot");
  await move("d2d4");
  await botRequest;
  await click("#explore-auto");
  await move("d7d5");
  await page.waitForTimeout(1200);
  assert.deepEqual(
    await page.evaluate(() => exploration.frames.slice(1).map((f) => f.uci)),
    ["d2d4", "d7d5"],
  );
  console.log(
    "PASS adaptive reply, Black's move explanation and switching back to manual play mid-request",
  );
  await click("#explore-reset");
  for (const u of [
    "a2a4",
    "h7h5",
    "a4a5",
    "h5h4",
    "a5a6",
    "h4h3",
    "a6b7",
    "h3g2",
  ])
    await move(u);
  const promote = async () => {
    await click('#game-board [data-square="b7"]');
    await click('#game-board [data-square="a8"]');
    await page.waitForSelector("#promotion[open]");
  };
  await promote();
  await page.keyboard.press("Escape");
  await at(8);
  if (await page.evaluate(() => boards.game.selected))
    await click('#game-board [data-square="b7"]');
  await promote();
  await click('#promotion-options [aria-label="Promote to knight"]');
  await at(9);
  assert.match(await page.textContent("#explore-line"), /bxa8=N/);
  for (const width of [360, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    const board = await rect();
    assert(board.width > 270 && board.y + board.height <= 800);
  }
  console.log(
    "PASS promotion cancellation, underpromotion, long-line overflow and four screen sizes",
  );
  await click("#explore-reset");
  // The Opera Game with 9...b6. The queen can capture on b6 but the
  // engine continuation is a different line, with a different material result.
  await page.evaluate(async () => {
    const moves =
      "e2e4 e7e5 g1f3 d7d6 d2d4 c8g4 d4e5 g4f3 d1f3 d6e5 f1c4 g8f6 f3b3 d8e7 b1c3 c7c6 c1g5 b7b6";
    for (const move of moves.split(" "))
      await playExploreMove(move.slice(0, 2), move.slice(2));
  });
  await at(18);
  await page.waitForSelector("#explore-watch");
  assert.equal(
    await page
      .locator('#game-board .support-arrow[data-from="a7"][data-to="b6"]')
      .count(),
    1,
  );
  assert.equal(
    await page
      .locator('#game-board .pressure-arrow[data-from="b3"][data-to="b6"]')
      .count(),
    1,
  );
  const guarded = await fen();
  const plan = await page.evaluate(
    () => exploration.frames[18].record.evidence[0].outlook,
  );
  assert(!(await page.textContent("#explore-copy")).includes(plan.text));
  await click("#explore-watch");
  await page.waitForFunction(
    (end) => boards.game.fen === end,
    plan.steps.at(-1).fen,
  );
  await click("#game-lesson-player .lesson-return");
  assert.equal(await fen(), guarded);
  assert(await page.evaluate(() => canInteract("game")));
  console.log(
    "PASS attacked pawn, defender and a separate playable engine continuation with exact restoration",
  );
  await click("#explore-reset");
  await page.route("**/api/coach", (r) => r.abort(), { times: 1 });
  await move("d2d4");
  await page.waitForSelector("#explore-retry");
  await click("#explore-retry");
  await wait(() => !document.querySelector("#explore-explain").disabled);
  assert(await page.isHidden("#explore-retry"));
  await click("#explore-reset");
  let release, started;
  const gate = new Promise((r) => {
    release = r;
  });
  const caught = new Promise((r) => {
    started = r;
  });
  await page.route(
    "**/api/coach",
    async (route) => {
      const response = await route.fetch();
      started();
      await gate;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await click("#explore-best");
  await caught;
  await move("b2b3");
  await click('[data-page="settings"]');
  release();
  await click('[data-page="games"]');
  await wait(() => !exploration && !boards.game.busy);
  await page.waitForTimeout(450);
  assert.equal(await fen(), await page.evaluate(() => startFen));
  assert.deepEqual(await page.evaluate(() => data.games), originalGames);
  assert(
    analysis.length >= 5 && analysis.every((body) => body.learn === false),
  );
  assert.deepEqual(saves, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS retry analysis, ignore late engine input and preserve all saved games and learning data",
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
