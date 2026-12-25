// Live-game statistics always follow committed moves, never coach variations.
const playClock = { session: null, elapsed: 0, since: null, lastSaved: 0, materialKey: null };
const materialValues = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function gameMaterialSummary(moves, initialFen = startFen) {
  const map = placement(initialFen), captured = { white: [], black: [] };
  for (const move of moves) {
    const from = move.slice(0, 2), to = move.slice(2, 4), piece = map[from];
    if (!piece) continue;
    const side = piece === piece.toUpperCase() ? "white" : "black";
    let victim = map[to];
    if (piece.toLowerCase() === "p" && from[0] !== to[0] && !victim) {
      // En passant removes the pawn behind the destination square.
      const square = to[0] + from[1];
      victim = map[square];
      delete map[square];
    }
    if (victim) captured[side].push(victim);
    delete map[from];
    map[to] = move[4] ? (side === "white" ? move[4].toUpperCase() : move[4]) : piece;
    if (piece.toLowerCase() === "k" && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2) {
      const rookFrom = (to[0] === "g" ? "h" : "a") + from[1];
      const rookTo = (to[0] === "g" ? "f" : "d") + from[1];
      map[rookTo] = map[rookFrom];
      delete map[rookFrom];
    }
  }
  let balance = 0;
  for (const piece of Object.values(map)) {
    if (!piece) continue;
    balance += (piece === piece.toUpperCase() ? 1 : -1) * materialValues[piece.toLowerCase()];
  }
  return { captured, balance };
}
function thinkingTimeMs() {
  return playClock.elapsed + (playClock.since === null ? 0 : Math.max(0, performance.now() - playClock.since));
}
function restoreThinkingTime(value) {
  playClock.session = sessionId;
  playClock.elapsed = Number.isFinite(value) && value >= 0 ? value : 0;
  playClock.since = null;
  syncPlayStats();
}
function formatThinkingTime(ms) {
  const seconds = Math.floor(ms / 1000), minutes = Math.floor(seconds / 60);
  return (minutes >= 60 ? Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0") : minutes) + ":" + String(seconds % 60).padStart(2, "0");
}
function syncPlayStats() {
  // Initial board requests may finish while the remaining scripts are loading.
  if (typeof visualLesson === "undefined") return;
  const now = performance.now();
  if (playClock.session !== sessionId) {
    Object.assign(playClock, { session: sessionId, elapsed: 0, since: null, materialKey: null });
  }
  if (playClock.since !== null) playClock.elapsed += Math.max(0, now - playClock.since);
  const running = document.documentElement.dataset.view === "play" && !document.hidden && canInteract("play");
  playClock.since = running ? now : null;
  const clock = $("#play-clock");
  clock.classList.toggle("running", running);
  const label = formatThinkingTime(playClock.elapsed);
  if ($("#play-clock-value").textContent !== label) $("#play-clock-value").textContent = label;
  const key = sessionId + ":" + playedMoves.join(" ");
  if (key !== playClock.materialKey) {
    playClock.materialKey = key;
    const { captured, balance } = gameMaterialSummary(playedMoves);
    for (const side of ["white", "black"]) {
      const row = $("#play-captured-" + side), counts = {};
      const own = side === (boards.play.playerSide || "white");
      const groupRow = row.parentElement.parentElement;
      groupRow.querySelector(".capture-label").textContent = own ? "You captured" : "Opponent captured";
      groupRow.style.order = own ? 0 : 1;
      for (const piece of captured[side]) counts[piece.toLowerCase()] = (counts[piece.toLowerCase()] || 0) + 1;
      row.replaceChildren();
      const descriptions = [];
      for (const type of ["q", "r", "b", "n", "p"]) {
        const count = counts[type];
        if (!count) continue;
        const group = document.createElement("span");
        const img = document.createElement("img");
        img.src = "/pieces/" + (side === "white" ? "b" : "w") + type.toUpperCase() + ".svg";
        img.alt = "";
        group.append(img);
        if (count > 1) { const number = document.createElement("small"); number.textContent = "×" + count; group.append(number); }
        row.append(group);
        descriptions.push(count + " " + pieceNames[type] + (count > 1 ? "s" : ""));
      }
      if (!descriptions.length) row.textContent = "—";
      row.setAttribute("aria-label", descriptions.length ? descriptions.join(", ") : "No captures yet");
      const advantage = Math.max(0, side === "white" ? balance : -balance);
      const score = $("#play-material-" + side);
      score.textContent = advantage ? "+" + advantage : "";
      score.setAttribute("aria-label", advantage ? advantage + " point material advantage" : "No material advantage");
      score.title = "Material only: pawn 1, knight/bishop 3, rook 5, queen 9";
    }
  }
  if (playedMoves.length && !gameFinished && now - playClock.lastSaved > 5000) {
    playClock.lastSaved = now;
    persistBoard();
  }
}
setInterval(syncPlayStats, 250);
for (const event of ["visibilitychange", "pagehide"]) {
  (event === "pagehide" ? window : document).addEventListener(event, () => {
    syncPlayStats();
    persistBoard();
  });
}
