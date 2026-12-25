// Shortcuts reflect the user's actual board. Background review preloading
// alone must never turn "Review latest" into "Continue review".
let settingsOrigin = "overview";
// Keep the target's width and focus while a queue or an analysis is loading.
async function runButtonAction(button, action) {
  if (button.getAttribute("aria-busy") === "true") return;
  button.setAttribute("aria-busy", "true");
  try {
    await action();
  } finally {
    button.removeAttribute("aria-busy");
  }
}
function rememberSection(page) {
  const previous = document.documentElement.dataset.view;
  if (page === "settings" && previous !== "settings") {
    settingsOrigin = ["openings", "endgames"].includes(previous)
      ? "puzzles"
      : previous;
    const label = {
      overview: "overview",
      puzzles: "training",
      play: "game",
      games: "review",
    };
    $("#settings-back").textContent = "← Back to " + label[settingsOrigin];
  }
  if (page === "overview") {
    $("#welcome-date").textContent = new Date().toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    syncQuickAccess();
  }
}
$("#settings-back").onclick = () => navigate(settingsOrigin);

function dailyInProgress() {
  return (
    dailyMode &&
    !puzzleTest &&
    $("#session-complete").hidden &&
    sessionCursor < trainingQueue.length
  );
}
function updateDailyShortcut() {
  const done = practiceData?.daily_unique || 0;
  $("#start-daily").textContent = dailyInProgress()
    ? "Resume session →"
    : done >= preferences.goal
      ? "Extra practice →"
      : done
        ? "Keep practising →"
        : "Start session →";
}
function syncLiveGameShortcut() {
  const playing = playedMoves.length > 0 && !gameFinished;
  const nav = $('.nav[data-page="play"]');
  if (nav.hasAttribute("data-live") !== playing)
    nav.toggleAttribute("data-live", playing);
  const button = $("#hero-play");
  const label = playing
    ? "Resume game"
    : gameFinished
      ? "New game"
      : "Play a game";
  if (button.textContent !== label) button.textContent = label;
}
function quickReviewTarget() {
  if (
    replayPly > 0 &&
    data?.games[gameIndex] &&
    replayPly < data.games[gameIndex].moves.length
  )
    return { index: gameIndex, ply: replayPly };
  const index =
    reviewOrder.find((i) => data.games[i]?.result !== "*") ?? reviewOrder[0];
  return { index, ply: 0 };
}
function syncQuickAccess() {
  updateDailyShortcut();
  syncLiveGameShortcut();
  if (!data) return;
  const { index, ply } = quickReviewTarget();
  const game = data.games[index];
  $("#home-find").hidden = !game;
  $("#home-review-label").textContent = !game
    ? "Add your games"
    : ply
      ? "Resume review"
      : "Review latest game";
  $("#home-review-detail").textContent = game
    ? [
        game.white + " vs " + game.black,
        ply ? "Move " + Math.ceil(ply / 2) : displayGameDate(game.date),
      ].join(" · ")
    : "Connect Chess.com or import a PGN";
}
function openLibraryGame(index, ply = 0) {
  if (!data?.games[index]) return;
  stopReviewPlayback();
  if (gameIndex !== index) currentReview = null;
  gameIndex = index;
  replayPly = ply;
  navigate("games");
}
$("#home-review").onclick = () => {
  const { index, ply } = quickReviewTarget();
  if (index === undefined) navigate("games");
  else openLibraryGame(index, ply);
};

// The picker stays native. The searchable library builds its index lazily,
// and renders one small page at a time, even with years of imported games.
const finder = $("#game-finder");
// Keep review shortcuts (including Escape and the arrow keys) behind the dialog.
finder.addEventListener("keydown", (event) => event.stopPropagation());
let finderIndex = null,
  finderMatches = [],
  finderShown = 0;
function gameResult(game) {
  if (game.result === "*") return "Unfinished";
  if (game.result === "1/2-1/2") return "Draw";
  const player = playerInGame(game, data.player);
  const white = game.white.toLowerCase() === player;
  if (!white && game.black.toLowerCase() !== player) return game.result;
  return white === (game.result === "1-0") ? "Win" : "Loss";
}
function searchWords(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[./_-]/g, " ");
}
function gameSearchEntries() {
  return reviewOrder.map((index) => {
    const g = data.games[index];
    const source = ["chesscom", "practice"].includes(g.source)
      ? g.source
      : "pgn";
    const label = { chesscom: "Chess.com", practice: "Bot", pgn: "PGN" }[
      source
    ];
    const title = g.white + " vs " + g.black;
    const date = displayGameDate(g.date);
    const result = gameResult(g);
    return {
      index,
      source,
      title,
      result,
      description: [date, label, g.event].filter(Boolean).join(" · "),
      text: searchWords(
        [
          title,
          date,
          g.event,
          label,
          g.tags?.Opening,
          g.tags?.ECO,
          result,
        ].join(" "),
      ),
    };
  });
}
function appendGameResults() {
  const fragment = document.createDocumentFragment();
  const end = Math.min(finderMatches.length, finderShown + 40);
  for (; finderShown < end; finderShown++) {
    const entry = finderMatches[finderShown];
    const row = element("button", "finder-row");
    row.dataset.index = entry.index;
    const label = element("span", "review-line");
    label.append(
      element("strong", "", entry.title),
      element("small", "", entry.description),
    );
    const tag = element("span", "finder-tag", entry.result);
    tag.dataset.result = entry.result;
    row.append(label, tag);
    fragment.append(row);
  }
  if (finderShown < finderMatches.length)
    fragment.append(
      element("button", "secondary finder-more", "Show more games"),
    );
  $("#finder-list").append(fragment);
}
function filterGameResults() {
  if (!finderIndex) finderIndex = gameSearchEntries();
  const tokens = searchWords($("#finder-query").value)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const source = $("#finder-source").value,
    result = $("#finder-result").value;
  finderMatches = finderIndex.filter(
    (e) =>
      (!source || e.source === source) &&
      (!result || e.result === result) &&
      tokens.every((t) => e.text.includes(t)),
  );
  finderShown = 0;
  $("#finder-reset").disabled = !(source || result || $("#finder-query").value);
  $("#finder-count").textContent =
    finderMatches.length.toLocaleString() +
    (finderMatches.length === 1 ? " game" : " games") +
    " · Newest first";
  const list = $("#finder-list");
  list.replaceChildren();
  list.scrollTop = 0;
  if (!finderMatches.length)
    list.append(
      element(
        "p",
        "finder-empty",
        "No matches. Try another name or clear the filters.",
      ),
    );
  else appendGameResults();
}
function clearGameFilters() {
  for (const input of finder.querySelectorAll("select,input")) input.value = "";
  filterGameResults();
  $("#finder-query").focus({ preventScroll: true });
}
function openGameFinder() {
  if (!data?.games.length || finder.open) return;
  if ($("#games").classList.contains("active")) pauseReviewPlayback();
  $("#finder-list").style.setProperty(
    "--list-size",
    Math.min(420, 74 * data.games.length) + "px",
  );
  finder.showModal();
  clearGameFilters();
}
function selectFoundGame(index) {
  finder.close();
  openLibraryGame(index, gameIndex === index ? replayPly : 0);
  $("#review-select").focus({ preventScroll: true });
}
$("#home-find").onclick = $("#find-game").onclick = openGameFinder;
$("#finder-reset").onclick = clearGameFilters;
$("#finder-source").onchange =
  $("#finder-result").onchange =
  $("#finder-query").oninput =
    filterGameResults;
$("#finder-query").onkeydown = (event) => {
  if (event.isComposing || !finderMatches.length) return;
  if (event.key === "Enter") {
    event.preventDefault();
    selectFoundGame(finderMatches[0].index);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    $("#finder-list .finder-row").focus();
  }
};
$("#finder-list").onclick = (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.matches(".finder-more")) {
    const index = finderShown;
    button.remove();
    appendGameResults();
    $("#finder-list").children[index]?.focus();
  } else selectFoundGame(Number(button.dataset.index));
};
$("#finder-list").onkeydown = (event) => {
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const button = event.target;
  if (event.key === "ArrowUp")
    (button.previousElementSibling || $("#finder-query")).focus();
  else button.nextElementSibling?.focus();
};
document.addEventListener("keydown", (event) => {
  if (
    event.key !== "/" ||
    event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    event.target.closest("input,select,textarea,[contenteditable]") ||
    $("dialog[open]") ||
    !["games", "overview"].includes(document.documentElement.dataset.view) ||
    !data?.games.length
  )
    return;
  event.preventDefault();
  openGameFinder();
});
rememberSection("overview");

// Keep one set of controls (and its event handlers) when rotating a phone.
// The hint and continue buttons come straight after the board on narrow screens.
function placeTrainingControls() {
  const actions = $("#puzzles .puzzle-actions");
  if (stackedPlay.matches) $("#puzzles .board-footer").after(actions);
  else $("#puzzle-coach-stage").after(actions);
}
stackedPlay.addEventListener("change", placeTrainingControls);
placeTrainingControls();

$("#retry-review").onclick = () => {
  $("#retry-review").disabled = true;
  replay();
};
$("#waiting-training").onclick = () => navigate("puzzles");
const gradeJumps = document.querySelectorAll("[data-jump-grade]");
function updateGradeJumps(review) {
  for (const button of gradeJumps) {
    const grade = button.dataset.jumpGrade;
    const count = review[grade + "s"];
    const plural = grade + (count === 1 ? "" : "s");
    const title = count
      ? "Jump to your " + (count > 1 ? "next " : "") + grade
      : "No " + plural;
    button.disabled = !count;
    button.title = title;
    button.setAttribute(
      "aria-label",
      count ? count + " " + plural + ". " + title : title,
    );
  }
}
for (const button of gradeJumps) {
  button.onclick = () => {
    if (!currentReview || currentReviewGame !== gameIndex) return;
    const matches = currentReview.moves.filter(
      (m) => m.player && m.grade === button.dataset.jumpGrade,
    );
    const move = matches.find((m) => m.ply + 1 > replayPly) || matches[0];
    if (!move) return;
    $("#game-board").scrollIntoView({ block: "nearest", behavior: "instant" });
    seekReview(move.ply + 1);
  };
}

// Observe the section near the top of the reading area without a scroll handler.
const settingsLinks = [...document.querySelectorAll(".settings-nav a")];
const settingsObserver = new IntersectionObserver(
  (entries) => {
    const visible = entries.find((entry) => entry.isIntersecting);
    if (!visible) return;
    for (const link of settingsLinks) {
      if (link.hash === "#" + visible.target.id)
        link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  },
  { rootMargin: "0px 0px -55% 0px" },
);
for (const link of settingsLinks) settingsObserver.observe($(link.hash));

document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest("#game-options")) $("#game-options").open = false;
});
$("#game-options").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    $("#game-options").open = false;
    $("#game-options summary").focus();
  }
});
