const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { allocatePort } = require("./support.cjs");
const root = path.resolve(__dirname, ".."),
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "knightlight-endgames-"));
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
[Result "1/2-1/2"]

1. g3 e5 2. h4 Qxh4 3. gxh4 Ba3 4. Nxa3 g5 5. hxg5 Nh6 6. Rxh6 f6 7. Rxf6 h6 8. gxh6 Rxh6 9. Rxh6 d6 10. Rxd6 cxd6 11. Nh3 Bxh3 12. Bxh3 b5 13. Nxb5 Nd7 14. Bxd7+ Kxd7 15. Nxa7 Rxa7 16. d4 Rxa2 17. dxe5 Rxb2 18. exd6 Rxc2 19. Qxc2 Kxd6 20. Qc7+ Kxc7 21. Bb2 Kc6 22. e3 Kd7 23. Bc1 Ke7 24. f3 Kf7 25. Ra2 Ke7 26. Kf2 Kf6 27. Ra3 Ke7 28. Ra2 Kd6 29. e4 Ke6 30. e5 Kxe5 31. Bf4+ Kxf4 32. Kf1 Kxf3 33. Re2 Kf4 34. Re5 Kxe5 1/2-1/2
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
  const ready = () => wait(() => canInteract("endgame"));
  const phase = (state) =>
    page.waitForFunction((x) => endgameSession.phase === x, state);
  const fen = () => page.evaluate(() => boards.endgame.fen);
  const sq = (s) => '#endgame-board [data-square="' + s + '"]';
  const move = async (uci) => {
    await ready();
    await click(sq(uci.slice(0, 2)));
    await click(sq(uci.slice(2, 4)));
  };
  const fixture = async (kind, fen) => {
    await page.evaluate(
      ({ kind, fen }) => navigate("endgames", { kind, fen, san: "test" }),
      { kind, fen },
    );
    await ready();
  };
  const writes = [];
  page.on("request", (r) => {
    if (
      r.method() === "POST" &&
      /\/api\/(drills\/|attempts|games|imports|openings|coach|bot)/.test(
        r.url(),
      )
    )
      writes.push(r.url());
  });
  await page.goto(base);
  await wait(() => data?.ready);
  const games = await page.evaluate(() => data.games);
  await click("#overview-endgames");
  await ready();
  const initial = await fen();
  const startBox = await page.locator("#endgame-board").boundingBox();
  await click("#endgame-hint");
  const best = await page.evaluate(() => endgameSession.packet.best);
  assert.equal(
    await page.evaluate(() => boards.endgame.hint),
    best.slice(0, 2),
  );
  assert.equal(await page.evaluate(() => boards.endgame.arrow), null);
  await click("#endgame-hint");
  assert.equal(await page.evaluate(() => boards.endgame.arrow), best);
  await click("#endgame-hint");
  await phase("reply");
  await click("#endgame-undo");
  await ready();
  await page.waitForTimeout(1250);
  assert.equal(await fen(), initial);
  assert.deepEqual(
    await page.locator("#endgame-board").boundingBox(),
    startBox,
  );
  console.log(
    "PASS default exercise, staged guidance, undo during a reply and fixed board geometry",
  );

  const queen = "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1";
  await fixture("queen", queen);
  await click("#endgame-map");
  await click(sq("f1"));
  assert.match(
    await page.innerText("#endgame-cue"),
    /One move gives checkmate.*2 others cause stalemate/,
  );
  for (const [to, grade] of [
    ["f8", "fast"],
    ["f7", "slip"],
    ["a1", "win"],
  ]) {
    assert.equal(await page.getAttribute(sq(to), "data-map-grade"), grade);
  }
  await page.locator(sq("f7")).hover();
  assert.match(await page.innerText("#endgame-note"), /Stalemate/);
  assert.equal(await fen(), queen);
  await click(sq("f7"));
  await phase("retry");
  assert.match(await page.innerText("#endgame-heading"), /Stalemate/);
  assert.equal(await page.locator("#endgame-board .control-arrow").count(), 3);
  await click("#endgame-continue");
  assert.equal(await fen(), queen);
  await move("f1a1");
  await ready();
  assert.equal(await page.evaluate(() => endgameSession.log[0].status), "win");
  await click("#endgame-undo");
  await move("f1f8");
  await phase("done");
  assert.match(await page.innerText("#endgame-heading"), /Checkmate/);
  assert.equal(await page.locator("#endgame-board .control-arrow").count(), 3);
  await click("#endgame-continue");
  await ready();
  assert.notEqual(await fen(), queen);
  console.log(
    "PASS three move map outcomes, slower win accepted, retry from stalemate and mate in one",
  );

  for (const [fen, push] of [
    ["8/1P6/8/8/8/8/8/5K1k w - - 0 1", "b7b8"],
    ["5k1K/8/8/8/8/8/1p6/8 b - - 0 1", "b2b1"],
  ]) {
    await fixture("pawn", fen);
    await move(push);
    await page.keyboard.press("Escape");
    await wait(() => !document.querySelector("#promotion").open);
    await ready();
    await move(push);
    await click('[aria-label="Promote to queen"]');
    await phase("retry");
    assert.match(await page.innerText("#endgame-cue"), /Stalemate/);
    await click("#endgame-continue");
    await move(push);
    await click('[aria-label="Promote to rook"]');
    await phase("done");
    assert.match(await page.innerText("#endgame-cue"), /rook leaves/);
    const target = await page.evaluate(
      () => endgameSession.log.at(-1).conversion.reply.board.fen,
    );
    await click("#endgame-convert");
    await ready();
    assert.equal(await page.evaluate(() => endgameSession.kind), "rook");
    assert.equal(await page.evaluate(() => boards.endgame.fen), target);
    assert.equal(await page.evaluate(() => endgameSession.log.length), 0);
    await move(await page.evaluate(() => endgameSession.packet.best));
    await wait(() => ["done", "move"].includes(endgameSession.phase));
  }
  console.log(
    "PASS cancelled promotion, queen stalemate and rook underpromotion for White and Black",
  );

  await page.selectOption("#endgame-kind", "defend");
  await ready();
  const save = await page.evaluate(() => endgameSession.packet.best);
  const bad = await page.evaluate(() =>
    Object.keys(endgameSession.packet.choices).find(
      (u) => u !== endgameSession.packet.best,
    ),
  );
  await move(bad);
  await phase("retry");
  assert.match(await page.innerText("#endgame-cue"), /promot/);
  await click("#endgame-continue");
  await move(save);
  await phase("done");
  assert.match(await page.innerText("#endgame-heading"), /Draw secured/);
  console.log("PASS only defensive move, forced punishment and clean retry");

  await page.selectOption("#endgame-kind", "rook");
  await ready();
  await click("#endgame-white");
  await ready();
  await page.selectOption("#endgame-level", "deep");
  await ready();
  assert(await page.evaluate(() => endgameSession.start.distance >= 10));
  const first = await page.evaluate(() => endgameSession.packet.best);
  await page.route("**/api/endgames", (r) => r.abort(), { times: 1 });
  await move(first);
  await phase("error");
  const afterError = await fen();
  await click("#endgame-continue");
  await ready();
  assert.equal(await fen(), afterError);
  const next = await page.evaluate(() => endgameSession.packet.best);
  await move(next);
  await phase("reply");
  await click("#endgame-black");
  await ready();
  const switched = await fen();
  await page.waitForTimeout(1100);
  assert.equal(await fen(), switched);
  assert(
    await page.evaluate(
      () => boards.endgame.flip && boards.endgame.playerSide === "black",
    ),
  );
  await click("#endgame-flip");
  assert(
    await page.evaluate(
      () => !boards.endgame.flip && boards.endgame.playerSide === "black",
    ),
  );
  await move(await page.evaluate(() => endgameSession.packet.best));
  await click('[data-page="settings"]');
  await page.waitForTimeout(1100);
  assert(
    await page.evaluate(
      () =>
        !endgameSession && document.documentElement.dataset.view === "settings",
    ),
  );
  console.log(
    "PASS retry after a failed request, change side during reply, flip and cancel by navigation",
  );

  await click('[data-page="games"]');
  await page.waitForFunction(() => currentReview?.moves?.length === 68, null, {
    timeout: 60000,
  });
  const link = await page.evaluate(() => currentReview.endgame_practice);
  assert.deepEqual(link, { ply: 66, kind: "rook", missed: true });
  await page.evaluate(() => seekReview(12, { explain: false }));
  const before = await page.evaluate(() => boards.game.fen);
  await click("#review-practice-endgame");
  await ready();
  assert.equal(
    await fen(),
    await page.evaluate(() => currentReview.moves[66].before),
  );
  await move("e2e5");
  await phase("retry");
  assert.match(await page.innerText("#endgame-cue"), /take your rook/);
  assert.equal(
    await page.evaluate(() => endgameSession.log[0].reply.uci),
    "f4e5",
  );
  await click("#endgame-back");
  await wait(
    () => document.documentElement.dataset.view === "games" && replayPly === 12,
  );
  assert.equal(await page.evaluate(() => boards.game.fen), before);
  console.log(
    "PASS find a missed win from a real 68-ply game, demonstrate the capture, restore exact review",
  );
  await click('[data-page="puzzles"]');
  await click("#training-endgames");
  await ready();
  await click("#endgame-map");
  for (const [width, height] of [
    [1366, 768],
    [1024, 768],
    [390, 844],
    [360, 740],
    [320, 680],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    const geometry = await page.evaluate(() => {
      const rect = (selector) =>
        document.querySelector(selector).getBoundingClientRect();
      const board = rect("#endgame-board");
      const bottom = innerWidth <= 760 ? rect("nav").top : innerHeight;
      const tiles = [...document.querySelectorAll("#endgame-board .square")];
      return {
        fit:
          tiles.length === 64 &&
          tiles.every(
            (el) => el.getBoundingClientRect().bottom <= board.bottom + 1,
          ),
        overflow: document.documentElement.scrollWidth - innerWidth,
        controls: rect("#endgame-hint").bottom,
        bottom,
        map: rect("#endgame-key").bottom,
      };
    });
    assert(
      geometry.fit &&
        geometry.overflow <= 0 &&
        geometry.controls <= geometry.bottom + 1,
      JSON.stringify({ width, geometry }),
    );
  }
  assert.deepEqual(await page.evaluate(() => data.games), games);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log(
    "PASS desktop and phone layouts, untouched library, learning data and bot history",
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
