// Offline public API fixtures. This starts the Rust test executable with an
// isolated working directory. No login or external service is involved.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync, spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { allocatePort } = require("./support.cjs");
const root = path.resolve(__dirname, "..");
const binary = execFileSync(
  "cargo",
  ["test", "--lib", "--no-run", "--locked", "--message-format=json"],
  { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
)
  .trim()
  .split("\n")
  .map(JSON.parse)
  .find(
    (r) => r.executable && r.profile.test && r.target.kind.includes("lib"),
  ).executable;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kl-chesscom-"));
const mock = path.join(dir, "mock-archives"),
  account = path.join(mock, "speedy");
const saved = path.join(dir, "data", "chesscom.json");
for (const folder of ["static", "scripts", "vendor"])
  fs.symlinkSync(path.join(root, folder), path.join(dir, folder));
fs.mkdirSync(path.join(dir, "data"));
fs.symlinkSync(
  path.join(root, "data/openings"),
  path.join(dir, "data/openings"),
);
fs.mkdirSync(path.join(account, "2026"), { recursive: true });
const put = (filename, data) =>
  fs.writeFileSync(path.join(account, filename), JSON.stringify(data));
const monthPath = (month) => month.includes("/") ? month : "2026/" + month;
const games = (month, rows) => {
  const name = monthPath(month);
  fs.mkdirSync(path.dirname(path.join(account, name)), { recursive: true });
  put(name, { games: rows });
};
const archives = (months) =>
  put("archives", {
    archives: months.map(
      (month) => "https://api.chess.com/pub/player/speedy/games/" + monthPath(month),
    ),
  });
const requests = () =>
  fs.existsSync(path.join(mock, "requests"))
    ? fs.readFileSync(path.join(mock, "requests"), "utf8").trim().split("\n")
    : [];
function entry(white, black, day, moves, result) {
  return {
    rules: "chess",
    end_time: Date.parse(day + "T15:30:00Z") / 1000,
    pgn: `[Event "Live Chess"]\n[White "${white}"]\n[Black "${black}"]\n[Date "${day.replaceAll("-", ".")}"]\n[WhiteElo "1200"]\n[BlackElo "1400"]\n[Result "${result}"]\n\n${moves} ${result}\n`,
  };
}
const first = entry(
  "Speedy",
  "Early",
  "2026-01-30",
  "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#",
  "1-0",
);
const second = entry(
  "Other",
  "Speedy",
  "2026-01-31",
  "1. f3 e5 2. g4 Qh4#",
  "0-1",
);
const third = entry(
  "Speedy",
  "Last",
  "2026-02-01",
  "1. d4 d5 2. c4 e6",
  "1/2-1/2",
);
const fourth = entry(
  "Next",
  "Speedy",
  "2026-02-02",
  "1. g4 e5 2. f3 Qh4#",
  "0-1",
);
archives(["01"]);
games("01", [
  first,
  second,
  { ...first, rules: "chess960" },
  { ...first, pgn: "invalid" },
]);
const port = allocatePort(),
  base = "http://127.0.0.1:" + port;
let server,
  browser,
  logs = "";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (name) => (await fetch(base + "/api/" + name)).json();
const action = async (body) =>
  fetch(base + "/api/chesscom", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
async function start(withProfile = true) {
  const env = { ...process.env, PORT: String(port) };
  if (withProfile) env.CHESS_PLAYER = "LocalProfile";
  else delete env.CHESS_PLAYER;
  server = spawn(
    binary,
    ["--ignored", "--exact", "chesscom::tests::browser_fixture"],
    { cwd: dir, env },
  );
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (b) => (logs += b));
  for (let n = 0; n < 300; n++) {
    try {
      if ((await get("data")).ready) return;
    } catch {}
    if (server.exitCode !== null) break;
    await delay(100);
  }
  throw Error(logs);
}
async function stop() {
  if (server?.exitCode === null) {
    const done = new Promise((r) => server.once("exit", r));
    server.kill();
    await done;
  }
}
function due() {
  const state = JSON.parse(fs.readFileSync(saved));
  state.next_check = 1;
  fs.writeFileSync(saved, JSON.stringify(state));
}
(async () => {
  await start();
  const before = await get("data");
  assert.deepEqual(before.games, []);
  assert.equal(
    (await action({ action: "connect", username: "../other", automatic: true }))
      .status,
    400,
  );
  const importPgn = async (pgn) =>
    (
      await fetch(base + "/api/imports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pgn }),
      })
    ).json();
  assert.equal((await importPgn(first.pgn)).imported, 1);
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
  const page = await browser.newPage({
    viewport: { width: 1366, height: 850 },
  });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  page.setDefaultTimeout(12000);
  const wait = (f) => page.waitForFunction(f);
  const click = (s) => page.locator(s).click();
  const shot = async (name) => {
    if (process.env.CHESS_TEST_SHOTS)
      await page.screenshot({
        path: path.join(process.env.CHESS_TEST_SHOTS, "sync-" + name + ".png"),
      });
  };
  await page.goto(base);
  await wait(() => syncConnection && data?.ready);
  await click('[data-page="games"]');
  await click("#library-chesscom");
  await shot("desktop");
  assert.deepEqual(requests(), []);
  await page.fill("#sync-name", "me@example.com");
  await click("#sync-connect");
  assert.match(await page.textContent("#sync-message"), /username/);
  assert.deepEqual(requests(), []);
  await page.fill("#sync-name", "  SpEeDy  ");
  await click("#sync-connect");
  await wait(
    () =>
      !syncBusy &&
      syncConnection?.username === "speedy" &&
      data.games.length === 2,
  );
  assert.deepEqual(requests(), ["speedy/archives", "speedy/2026/01"]);
  assert.equal((await get("chesscom")).skipped, 2);
  assert.equal((await get("chesscom")).imported, 1);
  assert.equal((await get("data")).player, "LocalProfile");
  assert.equal(await page.textContent("#stat-record"), "2 / 0 / 0");
  assert.deepEqual(await page.evaluate(() => syncConnection.linked), [0]);
  assert.equal((await get("data")).games[0].source, "upload");
  await click("#sync-view");
  await wait(
    () => currentReviewGame === 1 && currentReview && !boards.game.busy,
  );
  assert(
    await page.evaluate(
      () =>
        boards.game.flip &&
        currentReview.moves[3].player &&
        !currentReview.moves[2].player,
    ),
  );
  assert.match(
    await page.locator("#review-select option").first().textContent(),
    /Other vs Speedy.*Chess.com/,
  );
  assert.equal((await importPgn(second.pgn)).duplicates, 1);
  assert.equal((await get("data")).games.length, 2);
  console.log(
    "PASS opt-in only, name validation, real PGN parser, both import orders, linked Black side and newest-first selection",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("games");
  await click("#library-chesscom");
  await shot("phone");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await click("#sync-now");
  await wait(() => !syncBusy && syncConnection.imported === 0);
  assert.equal((await get("data")).games.length, 2);
  await page.uncheck("#sync-auto");
  await wait(() => !syncBusy && !syncConnection.automatic);
  const checks = requests().length;
  due();
  await page.reload();
  await wait(() => syncConnection && data?.ready);
  assert(!(await page.isChecked("#sync-auto")));
  assert.equal(requests().length, checks);
  archives(["01", "02"]);
  games("02", [third]);
  fs.writeFileSync(path.join(mock, "slow"), "");
  await click('[data-page="games"]');
  await click("#library-chesscom");
  await page.check("#sync-auto");
  await wait(() => syncBusy && syncConnection.automatic);
  assert.equal((await action({ action: "now" })).status, 409);
  await click('[data-page="play"]');
  const board = await page.evaluate(() => boards.play.fen);
  await wait(() => !syncBusy && data.games.length === 3);
  assert(await page.isVisible("#play"));
  assert.equal(await page.evaluate(() => boards.play.fen), board);
  assert.deepEqual(requests().slice(-3), [
    "speedy/archives",
    "speedy/2026/02",
    "speedy/2026/01",
  ]);
  fs.unlinkSync(path.join(mock, "slow"));
  console.log(
    "PASS manual refresh, automatic pause and resume, simultaneous checks, month rollover and keeping the live board",
  );
  await page.goto("about:blank");
  await stop();
  due();
  games("02", [fourth, third]);
  await start();
  await page.goto(base);
  await wait(
    () =>
      syncConnection?.username === "speedy" &&
      !syncBusy &&
      data?.games.length === 4,
  );
  await click('[data-page="games"]');
  assert.match(
    await page.locator("#review-select option").first().textContent(),
    /Next vs Speedy/,
  );
  await click("#library-chesscom");
  const n = requests().length;
  await action({ action: "check" });
  assert.equal(requests().length, n);
  fs.writeFileSync(path.join(mock, "rate-limit"), "");
  await click("#sync-now");
  await wait(() => !syncBusy && syncConnection.problem);
  assert.match(await page.textContent("#sync-message"), /wait/);
  assert.equal((await action({ action: "now" })).status, 429);
  assert.equal(requests().length, n + 1);
  await click("#sync-disconnect");
  await wait(() => !syncBusy && !syncConnection.username);
  assert.equal((await get("data")).games.length, 4);
  assert(!fs.existsSync(saved));
  await page.reload();
  await wait(() => syncConnection && data?.games.length === 4);
  assert.equal(await page.textContent("#stat-record"), "3 / 1 / 0");
  assert.equal(requests().length, n + 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS restart, automatic catch-up, 12-hour gating, rate limit and persistent disconnect without lost history",
  );
  fs.unlinkSync(path.join(mock, "rate-limit"));
  const existing = entry("Prior", "Speedy", "2026-02-03", "1. f3 e5 2. g4 Qh4#", "0-1");
  const owned = entry("LocalProfile", "Speedy", "2026-02-04", "1. f3 e5 2. g4 Qh4#", "0-1");
  assert.equal((await importPgn(existing.pgn + "\n" + owned.pgn)).imported, 2);
  games("02", [owned, existing, fourth, third]);
  await page.reload();
  await wait(() => syncConnection && data?.ready && data.games.length === 6);
  await click('[data-page="games"]');
  await page.selectOption("#review-select", "4");
  await wait(() => currentReviewGame === 4 && currentReview && !boards.game.flip);
  await click("#library-chesscom");
  await page.fill("#sync-name", "speedy");
  await click("#sync-connect");
  await wait(() => !syncBusy && syncConnection.username === "speedy");
  assert.equal(await page.evaluate(() => syncConnection.imported), 0);
  assert.deepEqual(await page.evaluate(() => syncConnection.linked), [4]);
  await wait(() => document.querySelector("#stat-record").textContent === "4 / 1 / 1");
  assert.equal((await get("data")).games.length, 6);
  await click("#settings-back");
  await wait(() => currentReviewGame === 4 && currentReview && boards.game.flip);
  assert(await page.evaluate(() => currentReview.moves[3].player && !currentReview.moves[2].player));
  console.log("PASS duplicate-only sync refreshes the record and cached review without changing an owned game");
  await page.goto("about:blank");
  await stop();
  fs.renameSync(path.join(dir, "data"), path.join(dir, "old-profile"));
  fs.mkdirSync(path.join(dir, "data"));
  fs.symlinkSync(
    path.join(root, "data/openings"),
    path.join(dir, "data/openings"),
  );
  games("02", [fourth, third]);
  await start(false);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(base);
  await wait(() => syncConnection && data?.ready);
  await click('[data-page="games"]');
  assert(await page.isVisible("#review-empty"));
  await click("#library-chesscom");
  await page.fill("#sync-name", "speedy");
  await page.uncheck("#sync-auto");
  await click("#sync-connect");
  await wait(() => !syncBusy && data.games.length === 4);
  assert.equal((await get("data")).player, "speedy");
  assert(!(await get("chesscom")).automatic);
  await click("#sync-view");
  await wait(() => currentReview && boards.game.flip);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.goto("about:blank");
  await stop();
  await start(false);
  assert.equal((await get("data")).player, "speedy");
  assert.deepEqual(errors, []);
  console.log(
    "PASS fresh installation, manual-only connection, narrow review and profile selection across restart",
  );

  archives(["2019/02", "01", "2023/10", "02"]);
  const oldGames = Array.from({ length: 29 }, (_, n) =>
    entry("Speedy", "Archive" + n, "2023-10-17", "1. e4 e5", "1-0"),
  );
  games("2023/10", [...oldGames, oldGames[0], { ...oldGames[1], rules: "chess960" }]);
  games("2019/02", [entry("FirstOpponent", "Speedy", "2019-02-01", "1. e4 e5", "0-1")]);
  const beforeHistory = await get("chesscom");
  assert.equal(beforeHistory.history, null);
  const previousVersion = JSON.parse(fs.readFileSync(saved));
  delete previousVersion.history;
  fs.writeFileSync(saved, JSON.stringify(previousVersion));
  const historyRequests = requests().length;
  await page.goto(base);
  await wait(() => syncConnection?.username === "speedy" && data?.ready && !syncBusy);
  await click('[data-page="games"]');
  await click("#library-chesscom");
  let releaseMonth, historyCalls = 0;
  await page.route("**/api/chesscom", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON().action === "history" && ++historyCalls === 2)
      await new Promise(resolve => { releaseMonth = resolve; });
    await route.continue();
  });
  await click("#sync-history");
  await wait(() => syncBusy && syncConnection.history?.checked === 1);
  await click("#sync-history"); // Pause while the second archive month is in flight.
  for (let n = 0; n < 50 && !releaseMonth; n++) await delay(20);
  assert(releaseMonth, "Second archive request reached the browser route");
  releaseMonth();
  await wait(() => !syncBusy && syncConnection.history?.checked === 2);
  assert.match(await page.textContent("#sync-history"), /resume/i);
  assert.deepEqual(requests().slice(historyRequests), ["speedy/archives", "speedy/2026/02", "speedy/2026/01"]);
  assert.equal((await get("chesscom")).next_check, beforeHistory.next_check);
  assert.equal((await get("data")).games.length, 4);
  await page.unroute("**/api/chesscom");

  await page.goto("about:blank");
  await stop();
  await start(false);
  await page.goto(base);
  await wait(() => syncConnection?.history?.remaining === 2 && data?.ready);
  await click('[data-page="games"]');
  await click("#library-chesscom");
  fs.writeFileSync(path.join(mock, "rate-limit"), "");
  await click("#sync-history");
  await wait(() => !syncBusy && syncConnection.problem);
  assert.equal((await get("chesscom")).history.remaining, 2);
  assert.equal((await action({ action: "history" })).status, 429);
  const retry = JSON.parse(fs.readFileSync(saved));
  retry.retry_after = 0;
  fs.writeFileSync(saved, JSON.stringify(retry));
  fs.unlinkSync(path.join(mock, "rate-limit"));
  await click("#sync-history");
  await wait(() => !syncBusy && syncConnection.history?.remaining === 0 && data?.games.length === 34);
  assert.deepEqual((await get("chesscom")).history, { checked: 4, remaining: 0, imported: 30, skipped: 3 });
  assert.deepEqual(requests().slice(-3), ["speedy/2023/10", "speedy/2023/10", "speedy/2019/02"]);
  const complete = requests().length;
  assert.equal((await action({ action: "history" })).status, 200);
  assert.equal(requests().length, complete);
  await click('[data-page="games"]');
  assert.match(await page.locator("#review-select option").last().textContent(), /2019.02.01.*FirstOpponent vs Speedy/);
  assert.deepEqual(errors, []);
  console.log("PASS import every archive month beyond the recent cap, pause and resume across restart, retry rate limits, deduplicate and review oldest game");
})()
  .catch((e) => {
    console.error(e);
    console.error(logs.slice(-700));
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
