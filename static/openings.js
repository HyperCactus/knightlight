// Each card is a five-decision rehearsal. The complete, legal positions come
// from Rust in one request, so no search or disk write holds up a move.
let openingSession = null;
let openingChoices = [];
let openingLoad = null;
let openingReview = null;

function closeOpening() {
  openingLoad?.abort();
  openingLoad = null;
  if (!openingSession) return;
  clearTimeout(openingSession.timer);
  openingSession = null;
  stopSpeech();
}

async function openingData(path, signal) {
  const response = await fetch("/api/openings" + path, { signal });
  if (!response.ok) throw Error("Couldn’t load opening practice.");
  return response.json();
}

function openingError() {
  $("#opening-load").hidden = false;
  $("#opening-workspace").hidden = true;
  $("#opening-load-status").textContent = "Opening practice couldn’t load.";
  $("#opening-reload").hidden = false;
}

async function openOpening(source = null) {
  closeOpening();
  openingReview = source;
  $("#opening-back").textContent = source ? "← Review" : "← Training";
  const request = (openingLoad = new AbortController());
  $("#opening-load").hidden = false;
  $("#opening-load-status").textContent = "Preparing your board…";
  $("#opening-reload").hidden = $("#opening-workspace").hidden = true;
  $("#opening-select").disabled = true;
  openingChoices = [];
  try {
    const choices = await openingData("", request.signal);
    if (openingLoad !== request) return;
    openingChoices = choices;
    const pick = source || choices[0];
    startOpening(
      pick.id,
      pick.side,
      !source && pick.progress?.due_in === 0 ? "test" : "learn",
    );
  } catch {
    if (openingLoad === request) openingError();
  }
}

function openingControls(s) {
  const choices = openingChoices.filter((l) => l.side === s.line.side);
  const select = $("#opening-select");
  select.replaceChildren(
    ...choices.map((line, i) => {
      const option = element(
        "option",
        "",
        line.name +
          (line.progress?.due_in === 0
            ? " · Due"
            : i === 0
              ? " · Suggested"
              : ""),
      );
      option.value = line.id;
      return option;
    }),
  );
  select.value = s.line.id;
  select.disabled = false;
  for (const key of ["white", "black", "learn", "test"]) {
    const b = $("#opening-" + key);
    b.setAttribute(
      "aria-pressed",
      String(s.line.side === key || s.mode === key),
    );
  }
}

async function startOpening(id, side, mode = "learn", retry = null) {
  const line = openingChoices.find((l) => l.id === id && l.side === side);
  if (!line) return;
  const cached = openingSession?.line.id === id ? openingSession.lesson : null;
  closeOpening();
  const request = (openingLoad = new AbortController());
  const s = (openingSession = {
    line,
    mode,
    phase: "loading",
    index: 0,
    missed: new Set(),
    attempt: crypto.randomUUID(),
    ticket: 0,
    ply: 0,
    completed: 0,
    hint: 0,
  });
  boards.opening.busy = true;
  openingControls(s);
  $("#opening-workspace").inert = true;
  try {
    const lesson = cached || (await openingData("/" + id, request.signal));
    if (openingSession !== s) return;
    s.lesson = lesson;
    s.turns =
      retry ||
      lesson.steps
        .map((_, i) => i)
        .filter((i) => i % 2 === Number(side === "black"));
    const origin = openingReview;
    const context = $("#opening-game");
    context.hidden = true;
    if (
      mode === "learn" &&
      origin?.id === id &&
      side === origin.side &&
      origin.departure != null
    ) {
      const pivot = origin.departure;
      const later = s.turns.filter((i) => i >= pivot);
      // If the opponent departed on the very last move, include our last
      // decision so we can still watch the different reply.
      s.turns = later.length ? later : s.turns.slice(-1);
      const mine = pivot % 2 === Number(side === "black");
      context.textContent =
        (mine ? "You played " : "Your opponent played ") +
        openingNotation(pivot, origin.played) +
        " in this game. " +
        (mine
          ? "Try another plan from the same position."
          : "Here the reply is " +
            openingNotation(pivot, lesson.steps[pivot].san) +
            ".");
      context.hidden = false;
    }
    $("#opening-workspace").inert = false;
    $("#opening-workspace").hidden = false;
    $("#opening-load").hidden = true;
    $("#opening-finish").hidden = true;
    $("#opening-preview").hidden = true;
    $("#opening-controls").hidden = false;
    $("#opening-save").hidden = true;
    $("#opening-habit").textContent = "";
    $("#opening-side").textContent =
      side === "white" ? "Playing White" : "Playing Black";
    boards.opening.flip = side === "black";
    boards.opening.playerSide = side;
    renderOpeningHistory(s);
    openingDecision(s);
  } catch (e) {
    if (openingSession === s) openingError();
  }
}

function openingNotation(ply, san) {
  return 1 + Math.floor(ply / 2) + (ply % 2 ? "… " : ". ") + san;
}

function renderOpeningHistory(s) {
  const { record, progress, plan, anchor } = s.line;
  const { wins, draws, losses } = record;
  const total = wins + draws + losses;
  const testing = s.mode !== "learn" && s.phase !== "done";
  $("#opening-plan").textContent = testing
    ? "Recall the moves of this line. You can try again after a different move."
    : plan;
  $("#opening-stats").textContent = total
    ? [
        [wins, "win", "wins"],
        [draws, "draw", "draws"],
        [losses, "loss", "losses"],
      ]
        .map(([n, one, many]) => n + " " + (n === 1 ? one : many))
        .join(" · ")
    : "New territory";
  const bar = $("#opening-results");
  bar.hidden = !total;
  bar.replaceChildren();
  for (const [kind, n] of Object.entries(record)) {
    const segment = element("span", kind);
    segment.style.flex = String(n);
    bar.append(segment);
  }
  const played = s.lesson.steps
    .slice(0, anchor)
    .map((m, i) => (i % 2 ? m.san : openingNotation(i, m.san)))
    .join(" ");
  $("#opening-sample").textContent = total
    ? (total === 1 ? "1 completed game" : total + " completed games") +
      " as " +
      s.line.side +
      (testing ? "." : " starting with " + played + ".")
    : "No completed games with this move order as " + s.line.side + ".";
  const due = progress?.due_in;
  $("#opening-recall").textContent = progress
    ? progress.perfect +
      " perfect / " +
      progress.tests +
      " tested · " +
      (due === 0
        ? "Due today"
        : due === 1
          ? "Review tomorrow"
          : "Review in " + due + " days")
    : "Take a memory test to schedule a review.";
  $("#opening-retry").hidden = !progress?.missed.length || s.mode !== "learn";
}

function openingProgress(s) {
  $("#opening-meter").replaceChildren(
    ...s.turns.map((ply, i) => {
      const mark = element("span");
      mark.className = s.missed.has(ply)
        ? "helped"
        : i < s.completed
          ? "clean"
          : i === s.index
            ? "current"
            : "";
      return mark;
    }),
  );
  const log = $("#opening-log");
  const finished = s.phase === "done";
  const focused = log.contains(document.activeElement)
    ? document.activeElement.dataset.ply
    : null;
  const rows = [];
  for (let i = 0; i < s.lesson.steps.length; i += 2) {
    const pair = element("div");
    pair.append(element("small", "", String(1 + i / 2)));
    for (const ply of [i, i + 1]) {
      const shown = finished || ply < s.ply;
      const step = s.lesson.steps[ply];
      const cell = element(
        finished ? "button" : "span",
        shown && s.missed.has(ply)
          ? "helped"
          : shown && s.turns.includes(ply)
            ? "clean"
            : "",
        shown ? step.san : "·",
      );
      if (finished) {
        cell.dataset.ply = ply;
        cell.setAttribute(
          "aria-label",
          "Explain " + openingNotation(ply, step.san),
        );
        cell.onclick = () => previewOpening(s, ply);
      }
      if (shown && ply === s.ply - 1) cell.setAttribute("aria-current", "step");
      pair.append(cell);
    }
    rows.push(pair);
  }
  log.replaceChildren(...rows);
  if (finished && focused != null)
    log
      .querySelector('[data-ply="' + focused + '"]')
      ?.focus({ preventScroll: true });
  const last = s.lesson.steps[s.ply - 1];
  $("#opening-last").textContent = last
    ? openingNotation(s.ply - 1, last.san)
    : "Start";
}

// Goals guide the search. Only draw the actual lines of attack or support
// once the piece has moved, and keep unassisted recall entirely unmarked.
function openingDiagram(step, played = false) {
  if (!step?.arrows?.length) return null;
  return {
    squares: step.arrows.map((a) => a.to),
    arrows: played ? step.arrows : [],
  };
}

function openingBoard(s, ply, animate) {
  const last = s.lesson.steps[ply - 1];
  const b = boards.opening;
  s.ply = ply;
  Object.assign(b, last?.after || s.lesson.start, {
    lastMove: last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : null,
    arrow: null,
    selected: null,
    wrong: null,
    hint: null,
    badge: null,
    evidence:
      s.reviewing || (s.phase === "reply" && s.mode === "learn")
        ? openingDiagram(last, true)
        : s.phase === "move" && s.mode === "learn"
          ? openingDiagram(s.lesson.steps[ply])
          : null,
    explicitMotion: !animate,
    busy: s.phase === "reply",
  });
  renderBoard("opening");
  b.explicitMotion = false;
  if (animate) playSound(last?.san.includes("x") ? "capture" : "move");
  openingProgress(s);
}

function openingPrompt(s) {
  $("#opening-prompt").classList.add("compact");
  const step = s.lesson.steps[s.ply];
  const learn = s.mode === "learn";
  s.hint = 0;
  $("#opening-heading").textContent = learn
    ? "Find the move"
    : s.mode === "retry"
      ? "Try this decision again"
      : "What comes next?";
  $("#opening-cue").textContent = learn
    ? step.cue
    : "Play the " + s.line.name + " from memory.";
  $("#opening-feedback").textContent = "";
  $("#opening-turn").textContent =
    s.line.side === "white" ? "White to move" : "Black to move";
  $("#opening-listen").disabled = !learn;
  $("#opening-hint").disabled = $("#opening-show").disabled = false;
  $("#opening-hint").className = "primary";
  $("#opening-show").className = "secondary";
  $("#opening-show").textContent = "Show move";
  if (learn && voiceEnabled && preferences.coach) speakText(step.cue);
}

function openingDecision(s) {
  const target = s.turns[s.index];
  const caption =
    s.mode === "learn"
      ? "GUIDED"
      : s.mode === "retry"
        ? "RETRY"
        : "MEMORY TEST";
  $("#opening-step").textContent =
    caption + " · " + (s.index + 1) + " OF " + s.turns.length;
  const ready = () => {
    if (openingSession !== s) return;
    s.phase = "move";
    openingBoard(s, target, target > 0);
    openingPrompt(s);
  };
  if (target === 0) {
    ready();
    return;
  }
  s.phase = "reply";
  if (!s.index || s.mode === "retry") {
    openingBoard(s, target - 1, false);
    $("#opening-heading").textContent = "Watch the reply";
    $("#opening-feedback").textContent = "";
    $("#opening-cue").textContent =
      s.mode === "learn" ? s.line.plan : "Watch what changes on the board.";
  }
  $("#opening-turn").textContent =
    s.line.side === "white" ? "Black replies…" : "White plays…";
  $("#opening-listen").disabled =
    $("#opening-hint").disabled =
    $("#opening-show").disabled =
      true;
  s.timer = setTimeout(ready, Math.min(950, botPause() * 0.68));
}

function openingMiss(s) {
  $("#opening-prompt").classList.remove("compact");
  s.missed.add(s.ply);
  s.ticket++;
  stopSpeech();
  openingProgress(s);
}

function openingHint(reveal) {
  const s = openingSession;
  if (s?.phase !== "move") return;
  const step = s.lesson.steps[s.ply];
  if (s.hint === 2 && reveal)
    return playOpening(step.uci.slice(0, 2), step.uci.slice(2, 4));
  openingMiss(s);
  s.hint = reveal ? 2 : 1;
  const from = step.uci.slice(0, 2);
  Object.assign(boards.opening, {
    selected: null,
    hint: from,
    badge: null,
    evidence: openingDiagram(step),
    arrow: reveal ? step.uci : null,
    wrong: null,
  });
  renderBoard("opening");
  $("#opening-heading").textContent = reveal
    ? "Play " + step.san
    : "Look at the highlighted piece";
  $("#opening-cue").textContent = step.cue;
  $("#opening-listen").disabled = false;
  $("#opening-feedback").textContent = reveal
    ? "Follow the arrow or choose Play it."
    : "Where would this piece help?";
  $("#opening-hint").disabled = true;
  $("#opening-hint").className = "secondary";
  $("#opening-show").className = "primary";
  $("#opening-show").textContent = reveal ? "Play it" : "Show move";
  if (voiceEnabled && preferences.coach) speakText(step.cue);
}

async function openingAlternative(s, uci) {
  const b = boards.opening,
    step = s.lesson.steps[s.ply];
  openingMiss(s);
  const ticket = s.ticket;
  Object.assign(b, {
    selected: null,
    badge: null,
    evidence: openingDiagram(step),
    arrow: s.hint === 2 ? step.uci : uci,
  });
  renderBoard("opening");
  $("#opening-heading").textContent = "A different line";
  $("#opening-cue").textContent = step.cue;
  $("#opening-listen").disabled = false;
  $("#opening-feedback").textContent =
    "Try another move while the coach checks that one.";
  try {
    const r = await api("coach", { fen: b.fen, uci, learn: false });
    if (openingSession !== s || s.ticket !== ticket) return;
    const sound = ["best", "excellent", "good"].includes(r.grade);
    $("#opening-heading").textContent = r.san + " · " + gradeLabels[r.grade];
    $("#opening-feedback").textContent = sound
      ? "That works too. Can you find the move in this particular line?"
      : "Try a different move. " +
        (r.reply_line?.[0]
          ? "The opponent can reply with " + r.reply_line[0].san + "."
          : "");
    b.badge = { grade: r.grade, square: uci.slice(2, 4) };
    b.arrow = s.hint === 2 ? step.uci : null;
    renderBoard("opening");
  } catch {
    if (openingSession !== s || s.ticket !== ticket) return;
    b.arrow = s.hint === 2 ? step.uci : null;
    renderBoard("opening");
    $("#opening-feedback").textContent =
      "The coach couldn’t check that move. You can still practise the line.";
  }
}

function playOpening(from, to) {
  const s = openingSession;
  if (!canInteract("opening")) return;
  const uci = from + to;
  if (!boards.opening.legal.includes(uci)) return;
  const step = s.lesson.steps[s.ply];
  if (step.uci !== uci) return openingAlternative(s, uci);
  stopSpeech();
  s.ticket++;
  s.phase = "reply";
  s.completed++;
  const common = step.common;
  if (common && common.total >= 2) {
    $("#opening-habit").textContent =
      "From this position you played " +
      common.san +
      " in " +
      common.count +
      " of " +
      common.total +
      " games.";
  } else $("#opening-habit").textContent = "";
  openingBoard(s, s.ply + 1, true);
  $("#opening-listen").disabled =
    $("#opening-hint").disabled =
    $("#opening-show").disabled =
      true;
  const last = s.index === s.turns.length - 1;
  const needReply = s.ply < s.lesson.steps.length && s.mode !== "retry";
  $("#opening-turn").textContent = !needReply
    ? "Move found"
    : s.line.side === "white"
      ? "Black replies…"
      : "White plays…";
  $("#opening-heading").textContent =
    step.san + " · " + (s.missed.has(s.ply - 1) ? "Found it" : "Correct");
  $("#opening-cue").textContent = step.cue;
  $("#opening-feedback").textContent = "";
  const advance = () => {
    if (openingSession !== s) return;
    if (last) {
      if (needReply) openingBoard(s, s.ply + 1, true);
      finishOpening(s);
    } else {
      s.index++;
      openingDecision(s);
    }
  };
  if (!last && s.mode !== "retry") advance();
  else
    s.timer = setTimeout(
      advance,
      needReply ? Math.min(950, botPause() * 0.68) : 420,
    );
}

function finishOpening(s) {
  s.phase = "done";
  s.finalPly = s.ply;
  openingResult(s);
  renderOpeningHistory(s);
  playSound("success");
  if (voiceEnabled && preferences.coach) speakText(s.line.plan);
  if (s.mode === "test") saveOpening(s);
}

function openingResult(s) {
  s.reviewing = false;
  openingBoard(s, s.finalPly, false);
  const clean = s.turns.length - s.missed.size;
  const test = s.mode === "test";
  $("#opening-step").textContent =
    s.mode === "retry"
      ? "RETRY COMPLETE"
      : test
        ? "TEST COMPLETE"
        : "LINE COMPLETE";
  $("#opening-heading").textContent = test
    ? clean + " of " + s.turns.length + " from memory"
    : s.mode === "learn"
      ? "Ready to try without clues?"
      : "Decisions revisited";
  $("#opening-cue").textContent = s.line.plan;
  $("#opening-turn").textContent = "Line complete";
  $("#opening-feedback").textContent = test
    ? s.saveText || "Saving your review…"
    : s.missed.size
      ? s.missed.size === 1
        ? "One decision to revisit."
        : s.missed.size + " decisions to revisit."
      : "";
  $("#opening-again").textContent = s.missed.size
    ? "Retry misses"
    : test
      ? "Test again"
      : "Test me";
  $("#opening-finish").hidden = false;
  $("#opening-preview").hidden = true;
  $("#opening-controls").hidden = true;
  $("#opening-prompt").classList.remove("compact");
  $("#opening-listen").disabled = false;
}

function previewOpening(s, ply) {
  if (s !== openingSession || s.phase !== "done") return;
  stopSpeech();
  const steps = s.lesson.steps;
  if (ply === steps.length) return openingResult(s);
  const step = steps[ply];
  if (!step) return;
  s.reviewing = true;
  openingBoard(s, ply + 1, false);
  const before = ply ? steps[ply - 1].after : s.lesson.start;
  animateBoardMove("opening", before.fen, step.after.fen, step.uci);
  playSound(step.san.includes("x") ? "capture" : "move");
  $("#opening-finish").hidden = true;
  $("#opening-preview").hidden = false;
  $("#opening-prev").disabled = ply === 0;
  $("#opening-forward").textContent =
    ply === steps.length - 1 ? "Done" : "Next →";
  $("#opening-turn").textContent = (ply % 2 ? "Black" : "White") + "’s idea";
  $("#opening-step").textContent =
    "REPLAY · " + (ply + 1) + " OF " + steps.length;
  $("#opening-heading").textContent = openingNotation(ply, step.san);
  $("#opening-cue").textContent = step.cue;
  $("#opening-feedback").textContent = s.missed.has(ply)
    ? "This was one to revisit."
    : "";
  if (voiceEnabled && preferences.coach) speakText(step.cue);
}

async function saveOpening(s) {
  $("#opening-save").hidden = true;
  try {
    const progress = await api("openings/" + s.line.id, {
      side: s.line.side,
      attempt_id: s.attempt,
      missed: [...s.missed],
    });
    s.line.progress = progress;
    if (openingSession !== s) return;
    renderOpeningHistory(s);
    s.saveText =
      "Saved. Review " +
      (progress.due_in === 1
        ? "tomorrow."
        : "in " + progress.due_in + " days.");
  } catch {
    if (openingSession !== s) return;
    s.saveText = "Couldn’t save this test.";
    $("#opening-save").hidden = false;
  }
  if (!s.reviewing) $("#opening-feedback").textContent = s.saveText;
}

$("#overview-openings").onclick = $("#training-openings").onclick = () =>
  navigate("openings");
$("#review-practice-opening").onclick = () => {
  const origin = currentReview?.opening_practice;
  if (!origin || currentReviewGame !== gameIndex) return;
  navigate("openings", {
    ...origin,
    played: currentReview.moves[origin.departure]?.san,
  });
};
$("#opening-back").onclick = () =>
  navigate(openingReview ? "games" : "puzzles");
$("#opening-reload").onclick = () => openOpening(openingReview);
$("#opening-select").onchange = (e) =>
  startOpening(e.target.value, openingSession.line.side);
for (const side of ["white", "black"])
  $("#opening-" + side).onclick = () => {
    const s = openingSession;
    if (s && s.line.side !== side)
      startOpening(s.line.id, side, s.mode === "retry" ? "learn" : s.mode);
  };
for (const mode of ["learn", "test"])
  $("#opening-" + mode).onclick = () => {
    const s = openingSession;
    if (s && (s.mode !== mode || s.phase === "done"))
      startOpening(s.line.id, s.line.side, mode);
  };
$("#opening-reset").onclick = () => {
  const s = openingSession;
  startOpening(
    s.line.id,
    s.line.side,
    s.mode,
    s.mode === "retry" ? s.turns : null,
  );
};
$("#opening-hint").onclick = () => openingHint(false);
$("#opening-show").onclick = () => openingHint(true);
$("#opening-listen").onclick = () => speakText($("#opening-cue").textContent);
$("#opening-save").onclick = () => saveOpening(openingSession);
$("#opening-replay").onclick = () => previewOpening(openingSession, 0);
$("#opening-prev").onclick = () =>
  previewOpening(openingSession, openingSession.ply - 2);
$("#opening-forward").onclick = () =>
  previewOpening(openingSession, openingSession.ply);
$("#opening-result").onclick = () =>
  previewOpening(openingSession, openingSession.lesson.steps.length);
$("#opening-retry").onclick = () => {
  const line = openingSession.line;
  startOpening(line.id, line.side, "retry", line.progress.missed);
};
$("#opening-again").onclick = () => {
  const s = openingSession;
  if (s.missed.size)
    startOpening(s.line.id, s.line.side, "retry", [...s.missed]);
  else startOpening(s.line.id, s.line.side, "test");
};
$("#opening-next").onclick = () => {
  const s = openingSession;
  const lines = openingChoices.filter((l) => l.side === s.line.side);
  const next = lines[(lines.indexOf(s.line) + 1) % lines.length];
  startOpening(next.id, next.side);
};
document.addEventListener("keydown", (event) => {
  const s = openingSession;
  if (
    !s?.reviewing ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.target.closest("select, input, textarea, [contenteditable], dialog")
  )
    return;
  const target = {
    ArrowLeft: s.ply - 2,
    ArrowRight: s.ply,
    Escape: s.lesson.steps.length,
  }[event.key];
  if (Number.isInteger(target)) {
    event.preventDefault();
    previewOpening(s, target);
  }
});
