// Overview uses Game Review's sorted library indices. The board preview is
// read-only and never borrows the state of the live puzzle or coaching board.
const phaseNames = ["Opening", "Middlegame", "Endgame"];
const insightState = {
  key: null,
  request: 0,
  launch: 0,
  report: null,
  selected: null,
  phase: null,
  revision: 0,
};
function drawPreview(fen, marked = []) {
  const board = $("#decision-board");
  const key = marked.join(",");
  if (board.dataset.fen === fen && board.dataset.marked === key) return;
  board.dataset.marked = key;
  board.dataset.fen = fen;
  const pieces = placement(fen);
  const black = fen.split(" ")[1] === "b";
  const squares = document.createDocumentFragment();
  for (let i = 0; i < 64; ++i) {
    const n = black ? 63 - i : i;
    const square = "abcdefgh"[n % 8] + (8 - Math.floor(n / 8));
    const tile = element("span");
    tile.dataset.cell = square;
    if ((Math.floor(i / 8) + i) % 2) tile.classList.add("shade");
    if (marked.includes(square)) tile.classList.add("marked");
    const p = pieces[square];
    if (p) {
      const img = document.createElement("img");
      img.src =
        "/pieces/" +
        (p === p.toUpperCase() ? "w" : "b") +
        p.toUpperCase() +
        ".svg";
      img.alt = "";
      img.draggable = false;
      tile.append(img);
    }
    squares.append(tile);
  }
  board.replaceChildren(squares);
}
function previewItems() {
  const { phase, report } = insightState;
  return report?.phases[phase]?.examples || [];
}
function showDecision(index = 0) {
  const items = previewItems();
  const example = items[index];
  const { phase } = insightState;
  insightState.selected = example || null;
  insightState.launch++;
  $("#decision-start").hidden = !example;
  $("#decision-start").disabled = false;
  $("#decision-board").disabled = false;
  $("#decision-browse").hidden = items.length < 2;
  $("#hero-puzzles").hidden = !!example;
  if (!example) {
    const fen = activeDrill ? boards.puzzle.fen : startFen;
    drawPreview(fen);
    $("#decision-label").textContent = activeDrill
      ? "TRAINING ROOM"
      : "WARM UP";
    $("#decision-heading").textContent =
      activeDrill && !puzzleSolved
        ? (fen.split(" ")[1] === "w" ? "White" : "Black") + " to play."
        : "Your move.";
    $("#decision-source").textContent = "";
    $("#decision-cue").textContent =
      activeDrill && puzzleSolved
        ? "Keep going with a new puzzle or revisit your solution."
        : "Choose a move, play out the reply and see what makes the idea work.";
    $("#decision-board").setAttribute("aria-label", "Open training");
    return;
  }
  const game = data.games[example.game];
  const white = example.before.split(" ")[1] === "w";
  const side = white ? "White" : "Black";
  const move = Math.floor(example.ply / 2) + 1;
  const kind = example.recall ? "Play it again" : "Second chance";
  const due = example.due_in;
  const schedule =
    due == null
      ? ""
      : due <= 0
        ? " · Due now"
        : due === 1
          ? " · Due tomorrow"
          : " · Due in " + due + " days";
  drawPreview(example.before, example.prompt?.squares);
  $("#decision-start").textContent =
    due > 0 ? "Practise again →" : "Try this position →";
  $("#decision-label").textContent =
    kind.toUpperCase() + " · " + phaseNames[phase].toUpperCase();
  $("#decision-heading").textContent = side + " to play.";
  $("#decision-source").textContent =
    "Move " +
    move +
    " vs " +
    (white ? game.black : game.white) +
    " · " +
    displayGameDate(game.date) +
    schedule;
  $("#decision-cue").textContent =
    example.prompt?.text ||
    (example.recall
      ? "You found a strong move here. Can you spot the idea again?"
      : [
          "What can your opponent do if you play a routine move?",
          "Which of your moves would make their next turn hardest?",
          "What changes if you trade pieces here?",
        ][phase]);
  $("#decision-board").setAttribute(
    "aria-label",
    kind + ", move " + move + " as " + side,
  );
  $("#decision-count").textContent = index + 1 + " / " + items.length;
}
function showWarmup() {
  if (!insightState.selected && $("#overview").classList.contains("active"))
    showDecision();
}
function browseDecision(step) {
  const items = previewItems();
  showDecision(
    (items.indexOf(insightState.selected) + step + items.length) % items.length,
  );
}
function insightPhase(index) {
  if (!insightState.report?.phases[index].examples.length) return;
  if (index !== insightState.phase) {
    insightState.phase = index;
    showDecision();
  }
  for (const [i, node] of [...$("#phase-cards").children].entries()) {
    node.setAttribute("aria-pressed", String(i === index));
  }
  $("#decision-start").focus({ preventScroll: true });
  if ($("#decision-board").getBoundingClientRect().top < 0) {
    $(".decision-card").scrollIntoView({ block: "start" });
  }
}
function renderInsights(report) {
  const { sample, previous, phases, focus } = report;
  insightState.report = report;
  insightState.phase = focus;
  const cards = $("#phase-cards");
  cards.replaceChildren();
  const sampleText = $("#insight-sample");
  const note = $("#insight-note");
  if (!sample.games) {
    sampleText.textContent = !data.ready
      ? "Your games are being analysed locally."
      : $("#insight-side").value === "all"
        ? "Finish or import a game to see your personal report."
        : "No completed reviews for this side yet.";
    note.textContent = "";
    showDecision();
    return;
  }
  sampleText.textContent =
    Math.round(sample.accuracy) +
    "% overall · " +
    sample.games +
    (sample.games === 1 ? " game" : " games") +
    " · " +
    sample.moves +
    (sample.moves === 1 ? " move" : " moves");
  if (previous) {
    const delta = Math.round((sample.accuracy - previous.accuracy) * 10) / 10;
    const text =
      delta === 0 ? "Steady" : (delta > 0 ? "+" : "") + delta + " pts";
    const trend = element(
      "span",
      "insight-trend",
      text + " vs previous " + previous.games,
    );
    trend.title =
      previous.accuracy.toFixed(1) + "% → " + sample.accuracy.toFixed(1) + "%";
    sampleText.append(trend);
  }
  phases.forEach((part, i) => {
    const card = element("button", "phase-card");
    card.disabled = !part.examples.length;
    card.setAttribute("aria-pressed", String(focus === i));
    const percent = part.moves ? Math.round(part.accuracy) + "%" : "—";
    const head = element("span", "phase-head");
    head.append(
      element("strong", "", phaseNames[i]),
      element("b", "", percent),
    );
    const bar = element("span", "phase-track");
    const fill = element("span");
    fill.style.width = percent === "—" ? "0%" : percent;
    bar.append(fill);
    const count = part.mistakes;
    const body = part.moves
      ? count +
        (count === 1 ? " error in " : " errors in ") +
        part.moves +
        (part.moves === 1 ? " move" : " moves")
      : "No moves in this phase";
    const caption = element("span", "phase-foot");
    caption.append(element("span", "", body));
    if (!card.disabled) {
      caption.append(element("span", "phase-link", "Practise ↗"));
      card.onclick = () => insightPhase(i);
    }
    card.append(head, bar, caption);
    cards.append(card);
  });
  note.textContent =
    "Errors include mistakes and blunders. " +
    (focus == null
      ? "No clear turning points to replay in this sample."
      : "Select a phase to practise a position from your games.");
  showDecision();
}
async function refreshInsights() {
  if (!data || !$("#overview").classList.contains("active")) return;
  const limit = Number($("#insight-limit").value);
  const side = $("#insight-side").value;
  const player = data.player.toLowerCase();
  const indices = [];
  for (const i of reviewOrder) {
    const g = data.games[i];
    const owner = playerInGame(g, player);
    const white = g.white.toLowerCase() === owner;
    const black = g.black.toLowerCase() === owner;
    if (
      white === black ||
      (side === "white" && !white) ||
      (side === "black" && !black) ||
      !["1-0", "0-1", "1/2-1/2"].includes(g.result)
    )
      continue;
    indices.push(i);
    if (indices.length === 60) break;
  }
  // The practice day rolls over at midnight in Brisbane.
  const day = Math.floor((Date.now() + 36000000) / 86400000);
  const key = JSON.stringify([
    player,
    indices,
    side,
    limit,
    data.progress,
    data.ready,
    insightState.revision,
    day,
  ]);
  if (insightState.key === key) {
    showWarmup();
    return;
  }
  insightState.key = key;
  const request = ++insightState.request;
  const section = $("#game-insights");
  section.setAttribute("aria-busy", "true");
  try {
    const report = await api("insights", { indices, limit });
    if (request !== insightState.request) return;
    renderInsights(report);
  } catch {
    if (request !== insightState.request) return;
    insightState.key = null;
    insightState.phase = null;
    insightState.report = null;
    $("#phase-cards").replaceChildren();
    $("#insight-sample").textContent =
      "Couldn’t read your game review. Try again.";
    $("#insight-note").textContent = "";
    showDecision();
  } finally {
    if (request === insightState.request)
      section.setAttribute("aria-busy", "false");
  }
}
function overviewEntered(page) {
  insightState.launch++;
  $("#decision-start").disabled = false;
  $("#decision-board").disabled = false;
  if (page === "overview") refreshInsights();
}
async function launchDecision() {
  const item = insightState.selected;
  if (!item) {
    navigate("puzzles");
    return;
  }
  const token = ++insightState.launch;
  $("#decision-start").disabled = $("#decision-board").disabled = true;
  try {
    const response = await fetch("/api/reviews/" + item.game);
    if (!response.ok) throw Error();
    const review = await response.json();
    if (token !== insightState.launch) return;
    const m = review.moves?.[item.ply];
    if (!m?.player || m.before !== item.before) throw Error();
    stopReviewPlayback();
    clearTimeout(autoReviewTimer);
    currentReview = review;
    currentReviewGame = gameIndex = item.game;
    replayPly = item.ply;
    navigate("games", { decision: true });
    startSecondChance([m], 0, item);
  } catch {
    if (token !== insightState.launch) return;
    insightState.key = null;
    toast("This position isn’t ready. Refreshing your choices…");
    refreshInsights();
  } finally {
    if (token === insightState.launch)
      $("#decision-start").disabled = $("#decision-board").disabled = false;
  }
}
async function recordDecision(item, clean) {
  const { game, ply, id } = item;
  try {
    await api("insights/recall", { game, ply, id, clean });
    insightState.revision++;
    refreshInsights();
  } catch {
    toast("Couldn’t save your next review date.");
  }
}
$("#decision-board").onclick = $("#decision-start").onclick = launchDecision;
$("#decision-next").onclick = () => browseDecision(1);
$("#decision-prev").onclick = () => browseDecision(-1);
$("#insight-limit").onchange = $("#insight-side").onchange = () => {
  insightState.launch++;
  $("#decision-start").disabled = $("#decision-board").disabled = true;
  refreshInsights();
};
drawPreview(startFen);
