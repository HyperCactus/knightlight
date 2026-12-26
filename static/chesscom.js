// The local service owns the connection and enforces when the next automatic
// check is due. Browser timers only wake it while Knightlight is open.
let syncConnection = null,
  syncBusy = false,
  syncTimer = null,
  historyImport = null;
function syncLatestGame() {
  const name = syncConnection?.username;
  const latest =
    name && data
      ? reviewOrder.find((i) => {
          const g = data.games[i];
          return (
            g.source !== "practice" &&
            g.result !== "*" &&
            (g.white.toLowerCase() === name || g.black.toLowerCase() === name)
          );
        })
      : undefined;
  $("#sync-view").hidden = latest === undefined;
  return latest;
}
function displaySync(message = "", failed = false) {
  const c = syncConnection;
  const linked = !!c?.username;
  $("#sync-form").hidden = linked;
  $("#sync-actions").hidden = $("#sync-account").hidden = !linked;
  $("#sync-badge").textContent = !linked
    ? "Public games"
    : c.automatic
      ? "Auto-sync on"
      : "Manual sync";
  $("#chess-sync").classList.toggle("connected", linked);
  $("#chess-sync").setAttribute("aria-busy", String(syncBusy));
  for (const input of $("#chess-sync").querySelectorAll("input, button")) {
    input.disabled = syncBusy;
  }
  const history = c?.history;
  const importButton = $("#sync-history");
  const historySummary = $("#sync-history-summary");
  importButton.hidden = !linked || (!!history && !history.remaining && !historyImport);
  importButton.disabled = syncBusy && (!historyImport || historyImport.paused);
  importButton.textContent = historyImport
    ? historyImport.paused ? "Pausing…" : "Pause import"
    : history ? "Resume history import" : "Import full history";
  historySummary.hidden = !linked || !history;
  if (history) {
    const months = history.checked + history.remaining;
    const games = history.imported === 1 ? "1 game added" : history.imported + " games added";
    historySummary.textContent = history.checked + " of " + months + " archive months checked · " + games +
      (history.skipped ? " · " + history.skipped + " unsupported or invalid" : "");
  }
  if (linked) {
    if (!syncBusy) $("#sync-auto").checked = c.automatic;
    $("#sync-username").textContent = "@" + c.username;
    const last = new Date(c.checked * 1000).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const count = c.imported
      ? c.imported + (c.imported === 1 ? " new game" : " new games")
      : "No new games";
    $("#sync-summary").textContent =
      count +
      " · Last checked " +
      last +
      (c.skipped ? " · " + c.skipped + " unsupported or invalid" : "");
  }
  const notice = $("#sync-message");
  notice.textContent = message || c?.problem || "";
  notice.classList.toggle("failed", failed || (!message && !!c?.problem));
  syncLatestGame();
}
function planSync(minDelay = 0) {
  clearTimeout(syncTimer);
  if (!syncConnection?.automatic) return;
  const delay = Math.max(
    minDelay,
    syncConnection.next_check * 1000 - Date.now(),
  );
  syncTimer = setTimeout(() => runSync("check"), Math.min(delay, 2147483647));
}
async function readSync() {
  const response = await fetch("/api/chesscom", { cache: "no-store" });
  if (!response.ok)
    throw Error("Couldn’t read the saved Chess.com connection.");
  syncConnection = await response.json();
}
async function runSync(action, changes = {}) {
  if (syncBusy) return;
  syncBusy = true;
  clearTimeout(syncTimer);
  const background = action === "check";
  const archive = action === "history" ? { paused: false } : null;
  historyImport = archive;
  const request = { action, ...changes };
  const progress = {
    history: "Importing your public game archives…",
    connect: "Checking the username and importing recent games…",
    disconnect: "Disconnecting…",
    automatic: "Saving…",
  }[action] || "Checking for new games…";
  displaySync(progress);
  let problem = false, message = "", added = 0, linked = 0;
  try {
    do {
      syncConnection = await api("chesscom", request);
      added += syncConnection.indices.length;
      linked += syncConnection.linked?.length || 0;
      if (archive && syncConnection.history.remaining && !archive.paused) displaySync(progress);
    } while (archive && syncConnection.history.remaining && !archive.paused);
    const c = syncConnection;
    if (action === "disconnect") {
      $("#sync-name").value = "";
      $("#sync-auto").checked = true;
      message = "Disconnected. Your imported games are still in Game review.";
    } else if (action === "automatic") {
      message = c.automatic
        ? "Automatic checks enabled."
        : "Automatic checks paused. You can still sync now.";
    } else if (archive) {
      message = c.history.remaining
        ? "History import paused. You can resume from here."
        : "Full public archive checked. Your games are in Game review.";
    } else if (added || linked) {
      const changes = [];
      if (added) changes.push(added + (added === 1 ? " new game" : " new games"));
      if (linked) changes.push(linked + (linked === 1 ? " existing game linked" : " existing games linked"));
      message = changes.join(", ") + ". Analysis runs in the background.";
      if (background) toast("Chess.com · " + message);
    } else if (action === "connect") {
      message = "Connected. No new standard games to import yet.";
    } else if (action === "now")
      message = "Up to date with the public archive.";
  } catch (e) {
    problem = true;
    message = e.message || "Couldn’t check for new games. Try again later.";
    try {
      await readSync();
    } catch {
      /* Keep the last known connection visible. */
    }
  } finally {
    if (added || linked) {
      // Refresh after the last committed batch, including after an error.
      // A sync never selects a review or replaces a live board.
      profileAt = 0;
      libraryDataVersion++;
      await poll();
    }
    syncBusy = false;
    historyImport = null;
    displaySync(message, problem);
    planSync(problem ? 60000 : 0);
  }
}
$("#sync-form").onsubmit = (event) => {
  event.preventDefault();
  const name = $("#sync-name").value.trim();
  if (!/^[a-z0-9_-]{2,50}$/i.test(name)) {
    displaySync(
      "Enter a username, without an email address or profile link.",
      true,
    );
    $("#sync-name").focus();
    return;
  }
  runSync("connect", { username: name, automatic: $("#sync-auto").checked });
};
$("#sync-auto").onchange = () => {
  if (syncConnection?.username)
    runSync("automatic", { enabled: $("#sync-auto").checked });
};
$("#sync-now").onclick = () => runSync("now");
$("#sync-history").onclick = () => {
  if (historyImport) {
    historyImport.paused = true;
    displaySync("Finishing the current archive month…");
  } else runSync("history");
};
$("#sync-disconnect").onclick = () => runSync("disconnect");
$("#library-chesscom").onclick = () => {
  navigate("settings");
  $("#chess-sync").scrollIntoView({ block: "center" });
  $(syncConnection?.username ? "#sync-now" : "#sync-name").focus({
    preventScroll: true,
  });
};
$("#sync-view").onclick = () => {
  const index = syncLatestGame();
  if (index === undefined) return;
  gameIndex = index;
  replayPly = 0;
  currentReview = null;
  navigate("games");
};
document.addEventListener(
  "DOMContentLoaded",
  async () => {
    syncBusy = true;
    displaySync();
    let failure = "";
    try {
      await readSync();
    } catch (e) {
      failure = e.message;
    }
    syncBusy = false;
    displaySync(failure, !!failure);
    planSync();
  },
  { once: true },
);
