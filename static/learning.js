// A single evidence model drives diagrams, explanations, and spoken coaching.
let puzzleLessonRecord = null, firstDecision = null, retryLesson = null;
let puzzleTest = null, practiceSelection = 0, drillReady = null;
let activeDrill = null,
  puzzlePreview = null,
  practiceData = null;
let trainingQueue = [],
  sessionCursor = 0,
  dailyMode = false,
  sessionClean = 0,
  sessionCompleted = 0;
let trainingReview = false;
const rejectedPuzzles = new Set();
const puzzleMetadata = new Map();
const practiceRequests = new Map();
let practicePoolTimer = null;
function syncPracticePoolRefresh() {
  clearTimeout(practicePoolTimer);
  practicePoolTimer = null;
  if (
    practiceData?.pool_ready !== false ||
    !$("#puzzles").classList.contains("active")
  )
    return;
  practicePoolTimer = setTimeout(() => {
    practicePoolTimer = null;
    if ($("#puzzles").classList.contains("active")) refreshPractice(true);
  }, 500);
}
let practiceFetchedAt = 0,
  practiceFetchedKey = "",
  gameOpponentRating = null;
function practiceQuery() {
  return `mode=${trainingReview ? "review" : "fresh"}&focus=${encodeURIComponent($("#training-focus").value || "all")}&compact=true`;
}
let drillTranscript = [],
  drillLoading = false;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function visualEvidence(fact) {
  const arrows = (fact.arrows || []).filter(
    (a) => /^[a-h][1-8]$/.test(a.from) && /^[a-h][1-8]$/.test(a.to),
  );
  return {
    ...fact,
    arrows,
    squares: [
      ...new Set([
        ...(fact.squares || []),
        ...arrows.flatMap((a) => [a.from, a.to]),
        ...(fact.text?.match(/\b[a-h][1-8]\b/g) || []),
      ]),
    ],
  };
}
// Keep move validation, retry and reply prompts visible next to the board.
// This shares the reserved board-note space with the guide and diagram key.
function updatePuzzleFeedback() {
  const feedback = $("#puzzle-board-feedback");
  if (!feedback) return;
  const caption = $("#puzzle-diagram-caption");
  const guide = feedback.parentElement.querySelector(".board-guide");
  const status = $("#puzzle-message");
  feedback.textContent = status.dataset.boardPrompt || status.textContent;
  feedback.className =
    "board-feedback " + status.className.replace(/^message\s*/, "");
  feedback.hidden = !status.textContent.trim() || !caption.hidden;
  if (guide) guide.hidden = !feedback.hidden || !caption.hidden;
}
function drawEvidenceOverlay(name) {
  const boardEl = $("#" + name + "-board");
  let caption = $("#" + name + "-diagram-caption");
  if (!caption) {
    caption = element("div", "diagram-caption");
    caption.id = name + "-diagram-caption";
    const title = element("span"),
      back = element("button", "text-button", "↩ Return");
    back.onclick = () => returnToBoard(name);
    caption.append(title, back);
    const column = boardEl.closest(".board-column");
    const footer = column?.querySelector(".board-footer");
    const guide = column?.querySelector(".board-guide");
    const note = element("div", "board-note");
    (footer || boardEl.closest(".board-with-eval") || boardEl).after(note);
    if (guide) note.append(guide);
    note.append(caption);
    if (name === "game") {
      const status = element("span", "explore-only");
      status.id = "explore-note";
      note.append(status);
      column.querySelector(".review-transport").after(note);
    }
    if (name === "puzzle") {
      const feedback = element("div", "board-feedback");
      feedback.id = "puzzle-board-feedback";
      feedback.setAttribute("role", "status");
      note.append(feedback);
    }
  }
  caption.hidden = !boards[name].evidence;
  const guide = caption.parentElement.querySelector(".board-guide");
  if (guide) guide.hidden = !caption.hidden;
  caption.lastChild.hidden = visualLesson?.name === name || Boolean(boards[name].evidence?.inline);
  if (name === "puzzle") updatePuzzleFeedback();
  const fact = boards[name].evidence;
  caption.firstChild.textContent =
    (fact?.title || "") +
    (fact?.arrows?.length
      ? fact.arrows.some((a) => a.kind === "control")
        ? " · Teal: controlled squares"
        : fact.arrows.some((a) => a.kind === "support")
          ? fact.arrows.some((a) => a.kind === "pressure")
            ? " · Gold attacks · Blue defends"
            : " · Blue: defending pieces"
          : fact.arrows.some((a) => a.kind === "move")
            ? " · Arrow: move in this continuation"
            : fact.arrows.some((a) => a.kind === "capture")
              ? " · Gold: recapture"
              : " · Gold: pressure · Dashed: pin"
      : "");
  const s = boards[name],
    arrows = s.evidence?.arrows || [];
  if (!arrows.length) return;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 800 800");
  svg.setAttribute("class", "evidence-overlay");
  svg.setAttribute("aria-hidden", "true");
  for (const a of arrows) {
    if (!/^[a-h][1-8]$/.test(a.from) || !/^[a-h][1-8]$/.test(a.to)) continue;
    const [x1, y1] = coordinates(a.from, s.flip),
      [x2, y2] = coordinates(a.to, s.flip);
    const angle = Math.atan2(y2 - y1, x2 - x1),
      tx = x2 * 100 + 50,
      ty = y2 * 100 + 50;
    const bx = tx - 32 * Math.cos(angle),
      by = ty - 32 * Math.sin(angle);
    const g = document.createElementNS(svg.namespaceURI, "g");
    g.setAttribute(
      "class",
      a.kind === "pin"
        ? "pin-arrow"
        : a.kind === "support"
          ? "support-arrow"
          : a.kind === "move"
            ? "move-arrow"
            : a.kind === "capture"
              ? "capture-arrow"
              : a.kind === "pressure"
                ? "pressure-arrow"
                : a.kind === "check"
                  ? "check-arrow"
                  : a.kind === "control"
                    ? "control-arrow"
                    : "threat-arrow",
    );
    g.dataset.from = a.from;
    g.dataset.to = a.to;
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", `M${x1 * 100 + 50},${y1 * 100 + 50} L${bx},${by}`);
    const tip = document.createElementNS(svg.namespaceURI, "polygon");
    tip.setAttribute(
      "points",
      `${tx},${ty} ${bx - 18 * Math.sin(angle)},${by + 18 * Math.cos(angle)} ${bx + 18 * Math.sin(angle)},${by - 18 * Math.cos(angle)}`,
    );
    g.append(path, tip);
    svg.append(g);
  }
  $("#" + name + "-board").append(svg);
}
function evidenceCards(id, facts = [], name) {
  const root = $("#" + id);
  if (!root) return;
  root.replaceChildren();
  for (const raw of facts.slice(0, 3)) {
    const fact = visualEvidence(raw);
    const card = element("button", "evidence-card");
    card.type = "button";
    card.append(
      element("span", "evidence-kind", fact.title),
      element(
        "span",
        "evidence-copy",
        [fact.introduction, fact.text].filter(Boolean).join(" "),
      ),
      element("span", "evidence-action", "Show on board ↗"),
    );
    card.onclick = () => {
      if (boards[name].busy || (name === "play" && botBusy)) return;
      stopSpeech();
      if (name === "play" || name === "puzzle") {
        root
          .querySelectorAll("button")
          .forEach((b) => b.classList.toggle("active", b === card));
        startVisualLesson(name, { evidence: [fact] }, voiceEnabled);
        return;
      }
      if (name === "game") $("#review-restore").hidden = false;
      Object.assign(boards[name], {
        fen: fact.fen,
        evidence: fact,
        selected: null,
        arrow: null,
        hint: null,
        lastMove: null,
        badge: null,
        check: false,
      });
      renderBoard(name);
      if (innerWidth < 900) boardElIntoView(name);
      root
        .querySelectorAll("button")
        .forEach((b) => b.classList.toggle("active", b === card));
      if (voiceEnabled) startVisualLesson(name, { evidence: [fact] }, true);
    };
    root.append(card);
  }
}
function boardElIntoView(name) {
  $("#" + name + "-board").scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth",
    block: "center",
  });
}
$("#review-restore").onclick = () => renderReview();
$("#puzzle-return").onclick = () => {
  if (!puzzlePreview) return;
  Object.assign(boards.puzzle, puzzlePreview);
  puzzlePreview = null;
  $("#puzzle-return").hidden = true;
  renderBoard("puzzle");
  updateDrillTurn();
};
async function refreshPractice(force = false) {
  if (!data) return;
  const key = practiceQuery();
  if (
    !force &&
    key === practiceFetchedKey &&
    Date.now() - practiceFetchedAt < 5000
  ) {
    syncPracticePoolRefresh();
    return;
  }
  if (!practiceRequests.has(key)) {
    const request = (async () => {
      try {
        const response = await fetch(`/api/practice?${key}`);
        if (!response.ok) throw Error("Practice summary unavailable");
        const practice = await response.json();
        if (key !== practiceQuery()) return;
        practiceData = practice;
        // Hold the current session across queue refreshes without retaining
        // every bank candidate that has ever appeared in a long session.
        if (puzzleMetadata.size > 240) {
          const keep = new Set(trainingQueue);
          for (const id of puzzleMetadata.keys()) if (!keep.has(id)) puzzleMetadata.delete(id);
        }
        for (const p of [...data.puzzles, ...(practiceData.candidates || []), ...(practiceData.missed || [])])
          puzzleMetadata.set(p.id, p);
        if (practiceData.candidates) {
          const metadata = new Map(
            [
              ...data.puzzles.filter(
                (p) => p.game !== null || p.id === currentPuzzle?.id,
              ),
              ...practiceData.candidates,
            ].map((p) => [p.id, p]),
          );
          data.puzzles = [...metadata.values()];
        }
        practiceFetchedAt = Date.now();
        practiceFetchedKey = key;
        renderPractice();
        syncPracticePoolRefresh();
      } catch (error) {
        console.warn(error.message);
      } finally {
        practiceRequests.delete(key);
      }
    })();
    practiceRequests.set(key, request);
  }
  await practiceRequests.get(key);
  // A focus/mode switch owns the visible queue; earlier callers await that query too.
  if (key !== practiceQuery()) await refreshPractice();
}
function renderPractice() {
  const p = practiceData;
  if (!p) return;
  if (typeof renderJourney === "function") renderJourney();
  const misses = p.missed_count || 0;
  $("#overview-missed").hidden = $("#training-missed").hidden = !misses;
  $("#training-missed").textContent = "Retry misses · " + misses;
  $("#missed-caption").textContent = misses > 5
    ? `Start with 5 of your ${misses} missed positions.`
    : `Solve ${misses === 1 ? "one position" : misses + " positions"} again without help.`;
  $("#due-title").textContent = p.review_due
    ? `${p.review_due} ready for review` : "Spaced review";
  $("#due-caption").textContent = p.review_due
    ? "Test what you remember from earlier sessions."
    : p.total ? "All caught up. See your practice history." : "Solve a puzzle to schedule your first review.";
  const filter = $("#training-focus"),
    selected = filter.value;
  filter.replaceChildren(element("option", "", "All weaknesses"));
  filter.firstChild.value = "all";
  for (const t of p.themes) {
    const o = element("option", "", `${t.name} · ${t.total}`);
    o.value = t.name;
    filter.append(o);
  }
  if ([...filter.options].some((o) => o.value === selected))
    filter.value = selected;
  $("#theme-library").replaceChildren();
  for (const t of p.themes) {
    const b = element("button", "theme-tile"),
      label = element("span", "", t.name);
    const progress = element("span", "theme-progress"),
      fill = element("i");
    const accuracy = t.attempts ? Math.round(100 * t.clean / t.attempts) : 0;
    fill.style.width = accuracy + "%";
    b.title = t.attempts
      ? `${t.clean} of ${t.attempts} attempts solved unaided · ${t.mastered} in long-term review`
      : "Start practising this pattern";
    progress.append(fill);
    b.append(
      label,
      element("small", "", t.attempts ? `${accuracy}% unaided · ${t.attempts} ${t.attempts === 1 ? "attempt" : "attempts"}` : `${t.due.toLocaleString()} available`),
      progress,
    );
    b.onclick = () => {
      filter.value = t.name;
      beginFocus();
    };
    $("#theme-library").append(b);
  }
  const week = $("#practice-week");
  week.replaceChildren();
  const max = Math.max(5, ...p.week.map((d) => d.total));
  p.week.forEach((d, i) => {
    const col = element("div", "week-column" + (i === 6 ? " today" : ""));
    const bar = element("div", "week-bar");
    bar.style.height = Math.max(4, (d.total / max) * 68) + "px";
    const clean = element("span");
    clean.style.height = (d.total ? (d.clean / d.total) * 100 : 0) + "%";
    bar.append(clean);
    col.title = `${d.total} reviewed, ${d.clean} unaided`;
    col.append(
      element("strong", "", String(d.total)),
      bar,
      element(
        "small",
        "",
        new Date(d.day * 86400000).toLocaleDateString(undefined, {
          weekday: "short",
          timeZone: "UTC",
        }),
      ),
    );
    week.append(col);
  });
  $("#practice-streak").textContent =
    `${p.streak} day streak · ${p.total} positions reviewed · ${p.clean} without hints or retries`;
}
function filteredIds() {
  const focus = $("#training-focus").value;
  return (practiceData?.candidates || data.puzzles)
    .filter(
      (p) =>
        (focus === "all" || p.theme === focus) && !rejectedPuzzles.has(p.id),
    )
    .map((p) => p.id);
}
function updateSession() {
  const total = trainingQueue.length;
  $("#training-daily").textContent = dailyInProgress() ? "Exit session" : "Daily session";
  $("#training-test").textContent = puzzleTest ? "Exit test" : "Puzzle test";
  $("#puzzles").toggleAttribute("data-test", Boolean(puzzleTest));
  if (puzzleTest) {
    const score = puzzleTest.results.filter(item => item.clean).length;
    $("#session-heading").textContent = `${puzzleTest.retry ? "Retry" : "Puzzle test"} · ${Math.min(total,sessionCursor+1)} of ${total}`;
    $("#session-caption").textContent = `${score} first try · ${puzzleTest.results.length - score} to revisit`;
    $("#session-fill").style.width = `${100*puzzleTest.results.length/total}%`;
    return;
  }
  $("#session-heading").textContent = dailyMode
    ? `Daily session · ${Math.min(sessionCursor + 1, total)} of ${total}`
    : $("#training-focus").value === "all"
      ? trainingReview
        ? "Review learned patterns"
        : "Fresh puzzles for your weaknesses"
      : $("#training-focus").value;
  $("#session-caption").textContent = dailyMode
    ? `${sessionCompleted} completed · ${sessionClean} unaided`
    : "Practice the idea, then meet the strongest reply.";
  $("#session-fill").style.width = dailyMode
    ? `${(sessionCursor / Math.max(1, total)) * 100}%`
    : "0%";
}
function useReviewQueue(review) {
  trainingReview = review;
  $("#training-review").textContent = review ? "Back to fresh puzzles" : "Review learned positions";
}

// The latest training action owns the next position. Requests can overlap
// while the offline bank is warming up or while switching between pages.
async function selectPracticeQueue() {
  const request = ++practiceSelection;
  // A drill may already be preparing in the background on Overview.
  // Let that request finish, then honor only the latest training action.
  if (drillLoading) {
    await drillReady;
    if (request !== practiceSelection) return false;
  }
  await refreshPractice(true);
  if (request !== practiceSelection || boards.puzzle.busy || drillLoading) return false;
  if (!practiceData || practiceFetchedKey !== practiceQuery()) {
    toast("Couldn’t load practice. Try again.");
    return false;
  }
  return true;
}

async function beginTest(retryIds = null, fromHistory = false) {
  if (boards.puzzle.busy && !drillLoading) return;
  stopSpeech();
  $("#training-focus").value = "all";
  useReviewQueue(false);
  if (!await selectPracticeQueue()) return;
  if (fromHistory) retryIds = (practiceData.missed || []).map(p => p.id);
  const ids = retryIds || filteredIds().slice(0, 5);
  if (!ids.length) {
    toast(fromHistory ? "You’ve cleared your missed positions." : "No fresh puzzles available. Try spaced review.");
    return;
  }
  dailyMode = false;
  trainingQueue = ids;
  sessionCursor = 0;
  puzzleTest = { retry: Boolean(retryIds), results: [] };
  $("#session-complete").hidden = true;
  navigate("puzzles");
  updateSession();
  await startPosition(ids[0], 0, puzzleTest.retry);
}
$("#training-test").onclick = event => runButtonAction(event.currentTarget, () => puzzleTest ? beginFocus() : beginTest());
$("#overview-test").onclick = event => runButtonAction(event.currentTarget, () => beginTest());
$("#overview-missed").onclick = $("#training-missed").onclick = () => beginTest(null, true);
$("#retry-set").onclick = () => beginTest(puzzleTest.results.filter(r => !r.clean).map(r => r.id));
$("#overview-due").onclick = async () => {
  if (boards.puzzle.busy && !drillLoading) return;
  navigate("puzzles");
  if (practiceData?.review_due) {
    $("#training-focus").value = "all";
    useReviewQueue(true);
    await beginFocus();
  } else if (practiceData?.total) {
    $("#practice-week").scrollIntoView({ block: "center" });
  }
};

function recordTestResult(clean, skipped = false) {
  if (!puzzleTest || puzzleTest.results.length !== sessionCursor) return;
  puzzleTest.results.push({
    id: currentPuzzle.id, theme: currentPuzzle.theme, clean, skipped,
  });
  updateSession();
}
function finishSession() {
  stopSpeech();
  puzzleVersion++;
  activeDrill = null;
  $("#hint").disabled = $("#solution").disabled = $("#next-puzzle").disabled = true;
  $("#session-fill").style.width = "100%";
  $("#session-complete").hidden = false;
  $("#session-title").textContent = puzzleTest ? "Puzzle test complete" : "Daily session complete";
  $("#session-heading").textContent = $("#session-title").textContent;
  $("#test-results").replaceChildren();
  $("#retry-set").hidden = true;
  if (puzzleTest) {
    const rows = puzzleTest.results;
    const score = rows.filter(r => r.clean).length;
    const missed = rows.length - score;
    $("#session-result").textContent = `${score} of ${rows.length} solved on the first try.` +
      (missed ? " Retry the marked positions while the ideas are fresh." : " You spotted every pattern without a hint.");
    $("#retry-set").hidden = !missed;
    rows.forEach((r,i) => {
      const row = element("div", r.clean ? "test-clean" : "test-missed");
      row.append(element("span","",`${i+1}. ${r.theme}`),element("strong","",r.clean ? "✓ First try" : r.skipped ? "Skipped" : "Retry"));
      $("#test-results").append(row);
    });
  } else {
    $("#session-result").textContent =
      `${sessionCompleted} of ${trainingQueue.length} completed · ${sessionClean} unaided · ${trainingQueue.length-sessionCompleted} skipped`;
  }
  $("#session-complete").scrollIntoView({block:"center"});
}
async function beginDaily(fromOverview = false) {
  if (boards.puzzle.busy && !drillLoading) return;
  if (fromOverview) {
    $("#training-focus").value = "all";
    useReviewQueue(false);
  }
  if (!await selectPracticeQueue()) return;
  navigate("puzzles");
  const remaining = preferences.goal - (practiceData.daily_unique || 0);
  const size = fromOverview && remaining > 0 ? remaining : preferences.goal;
  const ids = (practiceData.queue?.length ? practiceData.queue : filteredIds()).slice(0, size);
  if (!ids.length) {
    toast(trainingReview ? "No reviews due today." : "No fresh positions here. Try another focus.");
    return;
  }
  trainingQueue = ids;
  puzzleTest = null;
  dailyMode = true;
  sessionCursor = 0;
  sessionClean = 0;
  sessionCompleted = 0;
  $("#session-complete").hidden = true;
  updateSession();
  await startPosition(trainingQueue[0]);
}
async function beginFocus() {
  if (boards.puzzle.busy && !drillLoading) return;
  if (!await selectPracticeQueue()) return;
  const ids = filteredIds();
  if (!ids.length) {
    toast(trainingReview ? "No learned positions are due yet." :
      "No fresh puzzles in this focus. Try another weakness.");
    return;
  }
  puzzleTest = null;
  dailyMode = false;
  sessionCursor = 0;
  trainingQueue = ids;
  $("#session-complete").hidden = true;
  updateSession();
  await startPosition(ids[0]);
}
$("#training-review").onclick = () => {
  if (boards.puzzle.busy && !drillLoading) return;
  useReviewQueue(!trainingReview);
  beginFocus();
};
$("#start-daily").onclick = event => runButtonAction(event.currentTarget, () => dailyInProgress() ? navigate("puzzles") : beginDaily(true));
$("#training-daily").onclick = event => runButtonAction(event.currentTarget, () => dailyInProgress() ? beginFocus() : beginDaily());
$("#training-focus").onchange = beginFocus;
$("#practice-again").onclick = () => {
  useReviewQueue(false);
  $("#training-focus").value = "all";
  beginFocus();
};
function updateDrillTurn() {
  $("#puzzle-board-title").textContent = puzzleSolved
    ? "Idea explored"
    : "Your move";
  const side = boards.puzzle.fen.split(" ")[1] === "w" ? "White" : "Black";
  const count = dailyMode || puzzleTest ? ` · ${sessionCursor + 1}/${trainingQueue.length}` : "";
  $("#puzzle-turn").textContent = puzzleSolved
    ? "Practice complete" + count : side + " to move" + (count || " · You");
}
function renderDrillSteps() {
  const root = $("#drill-steps");
  root.replaceChildren();
  const count = activeDrill?.complete ? activeDrill.turns : activeDrill?.target_turns || 3;
  for (let i = 0; i < count; i++) {
    const done = i < (activeDrill?.turns || 0);
    const span = element(
      "span",
      "drill-step" +
        (done ? " done" : "") +
        (i === (activeDrill?.turns || 0) ? " current" : ""),
      done ? "✓" : String(i + 1),
    );
    span.title = `Your move ${i + 1}`;
    root.append(span);
    if (i < count - 1) root.append(element("i", "step-connector"));
  }
}
function thinkingPrompt(drill, theme) {
  if (drill.board.check) return "Can you answer the check and create a threat of your own?";
  if (drill.objective === "Find checkmate") return "Which escape squares are still open to the king?";
  if (drill.objective === "Keep the mating attack") return "Which defender is keeping the king safe?";
  return {
    "Forks & double attacks": "Which two targets could you attack with one move?",
    "Pins": "What sits behind the defending piece?",
    "Material & captures": "After the last recapture, which pieces have both sides lost?",
    "King safety": "Which checks does your opponent have if you give them time?",
    "Endgame technique": "Where would your king be most useful in a few moves?",
    "Checkmate patterns": "Which piece would protect the one giving check?",
  }[theme] || "What is the strongest reply to the move you have in mind?";
}
async function startPosition(id, replacements = 0, replay = false) {
  if (boards.puzzle.busy || drillLoading) return;
  const p = data?.puzzles.find((p) => p.id === id) || puzzleMetadata.get(id);
  if (!p) return;
  if (
    visualLesson?.name === "puzzle" ||
    $("#puzzles").classList.contains("active")
  )
    stopSpeech();
  cancelPrediction();
  puzzleLessonRecord = firstDecision = retryLesson = null;
  $("#puzzle-listen").textContent = "♬ Listen";
  $("#retry-reply").hidden = true;
  $("#reflection-card").hidden = true;
  $("#puzzle-assessment").replaceChildren();
  $("#reward-banner").hidden = true;
  $("#next-puzzle").textContent = "Skip →";
  $("#next-puzzle").className = "secondary";
  $("#next-puzzle").disabled = true;
  $("#puzzles").classList.add("preparing");
  $("#puzzles").classList.remove("solved");
  const version = ++puzzleVersion;
  let resolveDrill;
  drillReady = new Promise(resolve => { resolveDrill = resolve; });
  drillLoading = true;
  boards.puzzle.busy = true;
  activeDrill = null;
  currentPuzzle = { ...p };
  puzzlePreview = null;
  puzzleSolved = false;
  resetPuzzleAssist();
  hintStep = 0;
  drillTranscript = [];
  $("#puzzle-return").hidden = true;
  $("#training-receipt").hidden = true;
  $("#puzzle-evidence").replaceChildren();
  $("#hint").disabled = $("#solution").disabled = true;
  $("#hint").textContent = "Get a hint";
  $("#solution").textContent = "Show move";
  $("#puzzle-turn").textContent = "Preparing position…";
  $("#puzzle-board-title").textContent = "Setting up";
  const g = data.games[p.game];
  $("#puzzle-source").textContent = puzzleTest ? $("#session-heading").textContent :
    trainingReview ? "SPACED REVIEW" : g ? "FROM YOUR GAME" : "TACTICS";
  $("#puzzle-theme").textContent = puzzleTest ? "Find the best move" : p.theme;
  $("#puzzle-detail").textContent = g
    ? `${g.white} vs ${g.black} · move ${Math.floor(p.ply / 2) + 1} · ${displayGameDate(g.date)}`
    : `Lichess public puzzle · ${p.rating.toLocaleString()} rating · ${trainingReview ? "review" : "practice"}`;
  $("#puzzle-counter").textContent = (dailyMode || puzzleTest)
    ? `POSITION ${sessionCursor + 1} / ${trainingQueue.length}`
    : "PERSONAL POSITION";
  message("puzzle", "Preparing your continuation…");
  let replace = false;
  try {
    const fresh = !trainingReview && !replay;
    const drill = await api("drills", { id, fresh });
    if (version !== puzzleVersion) return;
    activeDrill = drill;
    currentPuzzle.best = drill.best;
    Object.assign(boards.puzzle, drill.board, {
      selected: null,
      lastMove: null,
      hint: null,
      arrow: null,
      evidence: null,
      badge: null,
      flip: drill.board.turn === "black",
    });
    const objective = puzzleTest ? "Find the best move" : drill.objective;
    $("#drill-objective").textContent = objective;
    $("#puzzle-board-objective").textContent = objective;
    const prompt = puzzleTest
      ? "Only first-try solves without a hint count towards your score."
      : thinkingPrompt(drill, p.theme);
    const instruction = puzzleTest
      ? `Position ${sessionCursor + 1} of ${trainingQueue.length} · Find the best move.`
      : drill.target_turns === 1 ? "Choose your move on the board." : "Find the first move, then follow the idea through.";
    message("puzzle", prompt, "", instruction);
    $("#hint").disabled = $("#solution").disabled = false;
    $("#next-puzzle").className = "secondary";
    updateDrillTurn();
    renderDrillSteps();
    renderBoard("puzzle");
    showWarmup();
  } catch (e) {
    if (e.status === 422 || e.status === 409) {
      if (e.status === 422) rejectedPuzzles.add(id);
      replace = true;
      message("puzzle", "Finding a clearer puzzle for you…");
    } else message("puzzle", e.message, "error");
  } finally {
    resolveDrill();
    if (version === puzzleVersion) {
      drillReady = null;
      drillLoading = false;
      $("#next-puzzle").disabled = false;
      $("#puzzles").classList.remove("preparing");
      boards.puzzle.busy = false;
      renderBoard("puzzle");
      if (!replace && typeof announcePuzzle === "function") announcePuzzle();
    }
  }
  if (replace && replacements < 8 && version === puzzleVersion) {
    await refreshPractice(true);
    if (version !== puzzleVersion) return;
    const ids = filteredIds();
    const next =
      (dailyMode || puzzleTest) ? ids.find((id) => !trainingQueue.includes(id)) : ids[0];
    if (next) {
      if (dailyMode || puzzleTest) trainingQueue[sessionCursor] = next;
      await startPosition(next, replacements + 1);
      return;
    }
  }
  if (replace && version === puzzleVersion) {
    message("puzzle", "No clear replacement found. Skip this position or change the focus.");
  }
}
async function playDrill(move) {
  if (!activeDrill) return;
  const s = boards.puzzle,
    old = { ...s },
    version = puzzleVersion;
  $("#puzzle-turn").textContent = "Checking your move…";
  $("#puzzle-board-title").textContent = "Checking your move";
  message("puzzle", "Checking your idea…");
  const r = await api(`drills/${activeDrill.session}/moves`, {
    uci: move,
    revision: activeDrill.revision,
    request_id: crypto.randomUUID(),
  });
  if (version !== puzzleVersion) return;
  activeDrill = { ...activeDrill, ...r };
  retryLesson = null;
  $("#retry-reply").hidden = true;
  puzzleLessonRecord = {
    san: r.player_step.san,
    before: old.fen,
    after: r.player_step.fen,
    uci: move,
    grade: r.assessment.grade,
    loss: r.assessment.loss,
    eval_before: r.assessment.before,
    eval_after: r.assessment.after,
    evidence: r.feedback_evidence,
  };
  assessment("puzzle-assessment", r.assessment);
  if (!r.accepted) {
    if (!activeDrill.missed) {
      activeDrill.missed = true;
      refreshPractice(true);
    }
    Object.assign(s, {
      fen: r.player_step.fen,
      lastMove: [move.slice(0, 2), move.slice(2, 4)],
      selected: null,
      wrong: move.slice(2, 4),
      evidence: null,
    });
    renderBoard("puzzle");
    playSound("wrong");
    message(
      "puzzle",
      "Try again. " + (r.retry?.text || "Look for your opponent’s strongest reply."),
      "try-again",
    );
    await delay(550);
    Object.assign(s, old, { wrong: null, selected: null });
    if (assistAfterMistake())
      message(
        "puzzle",
        "Try again. Assist is on: teal shows your control, coral shows your opponent’s.",
        "try-again",
      );
    renderBoard("puzzle");
    // Do not reveal the engine alternative on a failed attempt. Let the
    // player replay just their move and the refutation, then try again.
    $("#puzzle-evidence").replaceChildren();
    if (r.retry?.reply) {
      retryLesson = { ...puzzleLessonRecord, evidence: [{
        ...r.retry.reply, title: "Opponent’s reply", context: "retry",
        introduction: "", spoken_text: r.retry.text, text: r.retry.text,
      }] };
      $("#retry-reply").hidden = false;
    }
    return;
  }
  firstDecision ||= puzzleLessonRecord;
  drillTranscript.push({ ...r.player_step, before: old.fen });
  if (r.complete) {
    if (drillTranscript.length > 1) {
      // The user may have found an equally strong alternative. Replay their
      // exact line, including the replies they saw, instead of a different PV.
      puzzleLessonRecord.practiceLine = { firstDecision, moves: drillTranscript.slice() };
      $("#puzzle-listen").textContent = "↻ Replay tactic";
    }
    prefetchLesson(puzzleLessonRecord, () => version === puzzleVersion);
  }
  puzzleWrongStreak = 0;
  Object.assign(s, {
    fen: r.player_step.fen,
    lastMove: [move.slice(0, 2), move.slice(2, 4)],
    selected: null,
    hint: null,
    arrow: null,
    evidence: null,
  });
  renderBoard("puzzle");
  playSound("move");
  if (r.reply_step) {
    drillTranscript.push({ ...r.reply_step, before: r.player_step.fen });
    await predictReply(r);
    if (version !== puzzleVersion) return;
    $("#puzzle-turn").textContent = "Your opponent’s reply…";
    $("#puzzle-board-title").textContent = "Opponent’s reply";
    message("puzzle", `Good idea. The strongest reply is ${r.reply_step.san}…`);
    await delay(650);
    const u = r.reply_step.uci;
    Object.assign(s, {
      fen: r.reply_step.fen,
      lastMove: [u.slice(0, 2), u.slice(2, 4)],
    });
    renderBoard("puzzle");
    playSound("move");
  }
  Object.assign(s, r.board, { evidence: null });
  currentPuzzle.best = r.best;
  hintStep = 0;
  $("#hint").textContent = "Get a hint";
  $("#solution").textContent = "Show move";
  renderDrillSteps();
  renderBoard("puzzle");
  updateDrillTurn();
  if (r.complete) {
    puzzleSolved = true;
    $("#puzzles").classList.add("solved");
    if (puzzleTest) {
      $("#puzzle-theme").textContent = currentPuzzle.theme;
      recordTestResult(r.clean);
    }
    sessionCompleted++;
    if (r.clean) sessionClean++;
    message(
      "puzzle",
      r.clean
        ? "✓ Well played! You followed the idea through unaided."
        : "✓ Well played! A useful pattern to revisit tomorrow.",
      "success",
    );
    $("#hint").disabled = $("#solution").disabled = true;
    $("#next-puzzle").className = "primary";
    $("#next-puzzle").textContent = (puzzleTest || dailyMode) && sessionCursor+1 === trainingQueue.length ? "Results →" : "Continue →";
    celebratePosition(r);
    evidenceCards("puzzle-evidence", r.feedback_evidence, "puzzle");
    $("#training-receipt").hidden = false;
    $("#training-receipt").textContent = r.clean
      ? "Pattern strengthened · your next review is scheduled"
      : "Learning in progress · scheduled for another look";
    playSound("success");
    updateDrillTurn();
    updateSession();
    await refreshPractice(true);
    if (version !== puzzleVersion) return;
    showReflection(r.reflection);
    if (voiceEnabled)
      setTimeout(async () => {
        while (
          version === puzzleVersion &&
          (boardIsMoving("puzzle") || boards.puzzle.busy)
        )
          await delay(40);
        if (version === puzzleVersion && puzzleSolved && puzzleLessonRecord)
          autoNarrate("puzzle", puzzleLessonRecord);
      }, 0);
  } else {
    $("#puzzle-evidence").replaceChildren();
    message(
      "puzzle",
      puzzleTest ? "Your move. Follow the idea through." :
        `Your opponent has replied. Find your next move (${r.turns}/${activeDrill.target_turns || 3}).`,
      "success",
    );
    const objective = puzzleTest ? "Find the next move" : r.objective;
    $("#drill-objective").textContent = objective;
    $("#puzzle-board-objective").textContent = objective;
    $("#hint").disabled = $("#solution").disabled = false;
  }
}
async function drillHelp(reveal) {
  if (!activeDrill || puzzleSolved || boards.puzzle.busy || puzzlePreview)
    return;
  const version = puzzleVersion;
  boards.puzzle.busy = true;
  try {
    const r = await api(`drills/${activeDrill.session}/help`, {
      kind: reveal ? "reveal" : "hint",
    });
    if (version !== puzzleVersion) return;
    activeDrill.helped = true;
    currentPuzzle.best = r.best;
    hintStep++;
    boards.puzzle.hint = r.best.slice(0, 2);
    boards.puzzle.clueSquares = [];
    if (reveal || hintStep > 1) {
      boards.puzzle.arrow = r.best;
      message(
        "puzzle",
        reveal
          ? "Follow the arrow, then play the continuation. This counts as guided practice."
          : "Follow the arrow. Then consider what your opponent can do.",
      );
      evidenceCards("puzzle-evidence", r.evidence, "puzzle");
      $("#hint").disabled = $("#solution").disabled = true;
      $("#hint").textContent = "Hint used";
      $("#solution").textContent = "Move shown";
    } else {
      activeDrill.clue = r.clue?.text || "What can the highlighted piece do?";
      boards.puzzle.clueSquares = r.clue?.squares || [];
      message("puzzle", activeDrill.clue);
      if (voiceEnabled) speakText(activeDrill.clue);
      $("#hint").textContent = "Show move";
      $("#solution").textContent = "Repeat hint";
    }
    renderBoard("puzzle");
    if (voiceEnabled && (reveal || hintStep > 1))
      speakText(
        "Follow the arrow. Before you play it, consider your opponent’s strongest reply.",
      );
    if (reveal || hintStep === 1) await refreshPractice(true);
  } catch (e) {
    toast(e.message);
  } finally {
    boards.puzzle.busy = false;
    renderBoard("puzzle");
  }
}
$("#retry-reply").onclick = () => {
  if (!retryLesson || boards.puzzle.busy) return;
  $("#puzzle-board").scrollIntoView({ block: "nearest" });
  startVisualLesson("puzzle", retryLesson, voiceEnabled);
};
async function nextTrainingPosition() {
  // Prediction waits for a choice, not an engine request. Skip can safely end
  // that wait; invalidate its continuation before loading a different puzzle.
  if (pendingPrediction && !drillLoading) {
    puzzleVersion++;
    cancelPrediction();
    activeDrill = null;
    boards.puzzle.busy = false;
  }
  if (boards.puzzle.busy || drillLoading || !data) return;
  stopSpeech();
  puzzlePreview = null;
  if (dailyMode || puzzleTest) {
    if (sessionCursor >= trainingQueue.length) return;
    if (!puzzleSolved) recordTestResult(false, true);
    sessionCursor++;
    updateSession();
    if (sessionCursor >= trainingQueue.length) {
      finishSession();
      return;
    }
  } else {
    if (!await selectPracticeQueue()) return;
    trainingQueue = filteredIds();
    sessionCursor = 0;
    if (!trainingQueue.length) {
      toast(
        "No new positions in this focus. Choose another weakness or review learned positions.",
      );
      return;
    }
  }
  await startPosition(trainingQueue[sessionCursor], 0, Boolean(puzzleTest?.retry));
}
let storyReview = null,
  storyMoves = null;
function renderStory() {
  const root = $("#review-story");
  if (!currentReview) {
    root.replaceChildren();
    storyReview = storyMoves = null;
    return;
  }
  if (storyReview !== currentReview || storyMoves !== currentReview.moves) {
    storyReview = currentReview;
    storyMoves = currentReview.moves;
    root.replaceChildren();
    const mine = currentReview.moves.filter((m) => m.player);
    const choices = mine
      .filter((m) => m.loss > 80)
      .sort((a, b) => b.loss - a.loss)
      .slice(0, 3)
      .sort((a, b) => a.ply - b.ply);
    if (!choices.length)
      choices.push(...mine.filter((m) => m.grade === "best").slice(0, 3));
    choices.forEach((m, i) => {
      const card = element("button", "story-card");
      card.dataset.ply = m.ply + 1;
      card.append(
        element(
          "span",
          "eyebrow",
          `0${i + 1} · MOVE ${Math.floor(m.ply / 2) + 1}`,
        ),
        element("strong", "", m.theme),
        element("span", "", `${m.san} · ${gradeLabels[m.grade]}`),
        element("small", "", "Explore this turning point ↗"),
      );
      card.onclick = () => seekReview(m.ply + 1);
      root.append(card);
    });
  }
  for (const card of root.children)
    card.classList.toggle("active", Number(card.dataset.ply) === replayPly);
}
$("#practice-moment").onclick = async () => {
  const m = currentReview?.moves[replayPly - 1];
  if (!m) return;
  const p = data.puzzles.find((p) => p.game === gameIndex && p.ply === m.ply);
  if (p) {
    puzzleTest = null;
    dailyMode = false;
    useReviewQueue(false);
    $("#session-complete").hidden = true;
    trainingQueue = [p.id];
    sessionCursor = 0;
    updateSession();
    navigate("puzzles");
    await startPosition(p.id, 0, true);
  }
};
$("#bot-rating").value = preferences.botRating;
function updateRatingControl() {
  const manual = $("#difficulty").value === "manual";
  const r = manual
    ? Number($("#bot-rating").value)
    : profileData?.adaptive_rating || 1100;
  $("#bot-rating-value").textContent = r.toLocaleString();
  $("#match-settings-label").textContent =
    `${manual ? "Manual" : "Adaptive"} · ${r.toLocaleString()} rating · ${$("#coach-enabled").checked ? "coach on" : "coach off"}`;
  $("#bot-rating").disabled = !manual;
  if (!manual) $("#bot-rating").value = r;
  $("#rating-mode-note").textContent = playedMoves.length
    ? "New settings apply to your next game. This game's opponent rating is fixed."
    : manual
      ? "Choose your challenge. This is an estimated practice rating."
      : "Adaptive adjusts to your recent results and aims for a challenging opponent.";
  $("#bot-level").textContent =
    (manual ? "MANUAL" : "ADAPTIVE") +
    " · " +
    (gameOpponentRating || r).toLocaleString();
}
$("#bot-rating").oninput = () => {
  $("#difficulty").value = "manual";
  preferences.botMode = "manual";
  preferences.botRating = Number($("#bot-rating").value);
  savePreferences();
  updateRatingControl();
};
function renderRating() {
  if (!profileData) return;
  $("#practice-rating").textContent =
    profileData.practice_rating.toLocaleString();
  $("#rating-confidence").textContent =
    `${profileData.rating_samples} DATED GAMES · 14-DAY HALF-LIFE`;
  const ratings = [
    profileData.initial_rating || 1000,
    ...profileData.rating_history.map((p) => p.rating),
  ];
  const low = Math.min(...ratings) - 30,
    high = Math.max(...ratings) + 30;
  const points = ratings
    .map(
      (r, i) =>
        `${(i / Math.max(1, ratings.length - 1)) * 300},${65 - ((r - low) / (high - low)) * 55}`,
    )
    .join(" ");
  $("#rating-history").innerHTML =
    `<svg viewBox="0 0 300 75" role="img" aria-label="Practice rating trend"><path d="M0,70 H300" stroke="var(--line)"/><polyline points="${points}" stroke="var(--accent)" stroke-width="2" fill="none"/></svg>`;
  updateRatingControl();
}
function persistBoard() {
  // Pagehide can also run while a saved game is still loading. Clear the
  // session explicitly on reset, final takeback or completion only.
  if (!playedMoves.length || gameFinished) return;
  const live = visualLesson?.name === "play" ? visualLesson.saved : coachPreview || boards.play;
  localStorage.setItem(
    "chess-active-game",
    JSON.stringify({
      fen: live.fen,
      playerSide: boards.play.playerSide || "white",
      moves: playedMoves,
      session: sessionId,
      rating: gameOpponentRating,
      undoFen,
      undoMoves,
      startedAt: practiceStartedAt,
      turnTimeMs: typeof thinkingTimeMs === "function" ? thinkingTimeMs() : 0,
    }),
  );
}
async function restoreGame() {
  try {
    const saved = JSON.parse(
      localStorage.getItem("chess-active-game") || "null",
    );
    if (!saved || !Array.isArray(saved.moves) || saved.moves.length > 600)
      return;
    const position = await api("board", { fen: saved.fen, moves: saved.moves });
    const side = saved.playerSide === "black" ? "black" : "white";
    playedMoves = saved.moves;
    boards.play.playerSide = side;
    boards.play.flip = side === "black";
    sessionId = saved.session;
    applyBoard("play", position);
    const last = playedMoves.at(-1);
    if (last) boards.play.lastMove = [last.slice(0, 2), last.slice(2, 4)];
    restoreThinkingTime(saved.turnTimeMs);
    gameOpponentRating = saved.rating;
    practiceStartedAt = saved.startedAt || new Date().toISOString();
    undoFen = saved.undoFen;
    undoMoves = saved.undoMoves;
    $("#take-back").disabled = !undoFen;
    updateRatingControl();
    updateOpening();
    $("#play-turn").textContent = playerTurnLabel();
    message("play", "Game resumed. You’re playing " + (side === "black" ? "Black." : "White."));
    persistBoard();
    if (boards.play.turn !== side) botTurn();
    else renderBoard("play");
  } catch (e) {
    if (e.status === 400 || e instanceof SyntaxError) localStorage.removeItem("chess-active-game");
    toast("Couldn’t resume your game. " + e.message);
  }
}
$("#resign-game").onclick = () => {
  if (
    (boards.play.busy && !botBusy) ||
    newGameBusy ||
    gameFinished ||
    !playedMoves.length
  )
    return;
  stopSpeech();
  if (coachPreview) {
    Object.assign(boards.play, coachPreview);
    coachPreview = null;
  }
  boards.play.outcome = (boards.play.playerSide === "black" ? "White" : "Black") + " wins by resignation";
  finish(boards.play);
};
updateRatingControl();
