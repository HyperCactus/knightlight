// A turn arrives with every legal choice and the reply that tests it.
// Keep the positions in the exercise so Undo is local, even during a reply.
let endgameSession = null;
let endgameOrigin = null;
let endgameSide = "white";
const endgameNames = {
  queen: "Queen checkmate",
  rook: "Rook checkmate",
  pawn: "Winning promotion",
  defend: "Find the draw",
};
const endgameGoals = {
  queen:
    "Trap the king at the edge, then bring your king close enough to help. Watch out for stalemate.",
  rook: "Cut off a rank or file with your rook. Bring your king across to force the other king back.",
  pawn: "Find a safe promotion. A pawn reaching the last rank only wins if the new piece can force mate.",
  defend:
    "Just one king move holds the draw. Can you stop the pawn from promoting safely?",
};

function closeEndgame() {
  if (!endgameSession) return;
  clearTimeout(endgameSession.timer);
  endgameSession.controller.abort();
  endgameSession = null;
  stopSpeech();
}

function openEndgame(source) {
  endgameOrigin = source;
  $("#endgame-back").textContent = source ? "← Review" : "← Training";
  if (source) {
    $("#endgame-kind").value = source.kind;
    endgameSide = source.fen.split(" ")[1] === "w" ? "white" : "black";
  }
  startEndgame(source);
}

async function endgameRequest(s, fen) {
  const r = await fetch("/api/endgames", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: s.controller.signal,
    body: JSON.stringify({ kind: s.kind, level: s.level, side: s.side, fen }),
  });
  if (!r.ok) throw Error("Position unavailable");
  return r.json();
}

async function startEndgame(source = null, conversion = null) {
  const previous = endgameSession?.start?.board.fen;
  closeEndgame();
  const s = (endgameSession = {
    kind: $("#endgame-kind").value,
    level: $("#endgame-level").value,
    side: endgameSide,
    source,
    conversion,
    log: [],
    phase: "loading",
    controller: new AbortController(),
    map: false,
    helped: false,
    revision: 0,
  });
  $("#endgame-level").disabled = s.kind === "defend";
  for (const option of $("#endgame-level").options) {
    option.dataset.title ||= option.textContent;
    option.textContent =
      s.kind === "defend" ? "Only move" : option.dataset.title;
  }
  $("#endgame-level").title =
    s.kind === "defend" ? "One decision to save the game" : "Starting distance";
  for (const side of ["white", "black"])
    $("#endgame-" + side).setAttribute("aria-pressed", String(side === s.side));
  $("#endgame-workspace").inert = true;
  $("#endgame-load").hidden = !$("#endgame-workspace").hidden;
  if (conversion) $("#endgame-turn").textContent = "Opponent’s turn";
  $("#endgame-loading").textContent = "Finding a position…";
  $("#endgame-reload").hidden = true;
  try {
    let packet = await endgameRequest(s, conversion?.board.fen ?? source?.fen);
    if (!source && !conversion && packet.board.fen === previous)
      packet = await endgameRequest(s);
    if (conversion)
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(950, botPause() * 0.7)),
      );
    if (s !== endgameSession) return;
    $("#endgame-load").hidden = true;
    $("#endgame-workspace").hidden = false;
    $("#endgame-workspace").inert = false;
    s.start = packet;
    if (!conversion) boards.endgame.flip = s.side === "black";
    boards.endgame.playerSide = s.side;
    $("#endgame-label").textContent = source
      ? "FROM YOUR GAME"
      : endgameNames[s.kind].toUpperCase();
    $("#endgame-distance-label").textContent =
      s.kind === "pawn"
        ? "To promote"
        : s.kind === "defend"
          ? "To solve"
          : "To mate";
    $("#key-fast").textContent = s.kind === "defend" ? "Saves" : "Fastest";
    $("#key-win").hidden = s.kind === "defend";
    $("#key-slip").textContent = s.kind === "defend" ? "Loses" : "Draws";
    endgameReady(s, packet, Boolean(conversion));
    endgameIntroduction(s);
  } catch {
    if (s !== endgameSession) return;
    $("#endgame-load").hidden = false;
    $("#endgame-workspace").hidden = true;
    $("#endgame-loading").textContent =
      "Couldn’t prepare this ending. Retry or choose another exercise.";
    $("#endgame-reload").hidden = false;
  }
}

function endgameIntroduction(s) {
  const title =
    s.kind === "defend"
      ? "Only one move saves it"
      : (s.kind === "pawn" ? "Promote" : "Mate") + " in " + s.start.distance;
  endgameCaption(title, endgameGoals[s.kind], true);
}

function endgameCaption(title, text, speak = false) {
  $("#endgame-heading").textContent = title;
  $("#endgame-cue").textContent = text;
  if (speak && voiceEnabled && preferences.coach) speakText(text);
}

function endgamePosition(frame, animate = false, evidence = null) {
  const move = frame.uci;
  const b = boards.endgame;
  Object.assign(b, frame.board, {
    selected: null,
    hint: null,
    arrow: null,
    evidence,
    badge: null,
    wrong: null,
    lastMove: move ? [move.slice(0, 2), move.slice(2, 4)] : null,
    explicitMotion: !animate,
    busy: false,
  });
  renderBoard("endgame");
  b.explicitMotion = false;
  if (animate) playSound(frame.san.includes("x") ? "capture" : "move");
}

function endgameReady(s, packet, animate = false) {
  s.phase = "move";
  s.packet = packet;
  s.hint = 0;
  const prev = s.log.at(-1);
  const frame = prev?.reply ?? s.conversion;
  endgamePosition(
    { board: packet.board, uci: frame?.uci, san: frame?.san },
    animate,
  );
  endgamePanel(s);
}

function endgamePanel(s) {
  const moving = s.phase === "move",
    pending = s.phase === "reply";
  const last = s.log.at(-1);
  const done = s.phase === "done",
    retry = s.phase === "retry";
  const count = s.log.length;
  const num = s.start.distance ?? 1;
  $("#endgame-turn").textContent = done
    ? "Complete"
    : retry
      ? "Try again"
      : pending
        ? "Opponent’s turn"
        : s.phase === "error"
          ? "Reply played"
          : s.side === "white"
            ? "White to move"
            : "Black to move";
  $("#endgame-last").textContent = last
    ? [last.played.san, last.reply?.san].join(" ")
    : (s.conversion?.san ?? "");
  $("#endgame-actions").hidden = !(moving || pending);
  $("#endgame-finish").hidden = moving || pending;
  const promote = done && !!last?.conversion;
  $("#endgame-convert").hidden = !promote;
  $("#endgame-continue").className = promote ? "secondary" : "primary";
  $("#endgame-continue").textContent = retry
    ? "Try again"
    : promote
      ? "Next →"
      : done
        ? "Next position →"
        : "Retry loading";
  $("#endgame-start-over").hidden = done || retry || s.phase === "error";
  $("#endgame-new").hidden = done;
  $("#endgame-undo").disabled = !count;
  $("#endgame-map").disabled = $("#endgame-hint").disabled = !moving;
  $("#endgame-map").setAttribute("aria-pressed", String(s.map));
  $("#endgame-key").hidden = !s.map || !moving;
  $("#endgame-hint").textContent = ["Hint", "Show move", "Play it"][s.hint];
  $("#endgame-initial").textContent = num;
  $("#endgame-played").textContent = count;
  $("#endgame-left").textContent = done
    ? 0
    : retry
      ? "—"
      : (last?.remaining ?? num);
  $("#endgame-attempt").textContent = s.helped
    ? "With help"
    : retry
      ? "Try again"
      : "Unassisted";
  $("#endgame-track-title").textContent =
    s.kind === "defend" ? "KING DEFENCE" : "YOUR ROUTE";
  const log = $("#endgame-log");
  log.replaceChildren(
    ...s.log.map((move, i) => {
      const el = element(
        "span",
        "",
        i +
          1 +
          (s.side === "white" ? ". " : "… ") +
          move.played.san +
          (move.reply ? " " + move.reply.san : ""),
      );
      el.dataset.grade = move.status;
      return el;
    }),
  );
  log.scrollTop = log.scrollHeight;
  let note =
    s.kind === "defend"
      ? "All other moves allow a winning promotion."
      : "The distance assumes the fastest finish against the longest defence. Every winning move counts.";
  if (s.map && moving && s.kind === "pawn")
    note =
      "Select a piece to compare its moves. Promotion squares show the best available choice.";
  if (done)
    note =
      s.kind === "defend"
        ? "You found the only move that holds the draw."
        : count === num
          ? "You matched the shortest possible finish."
          : "Finished in " +
            count +
            " moves. Try to match the shortest route of " +
            num +
            ".";
  if (s.source && (done || retry))
    note =
      "In your game you played " +
      s.source.san +
      ". " +
      (s.source.missed
        ? s.kind === "defend"
          ? "That let the pawn win."
          : "That gave up the win."
        : "");
  s.note = note;
  $("#endgame-note").textContent = note;
}

function moveMapGrade(status) {
  if (status === "lost" || status === "draw") return "slip";
  return status === "win" ? "win" : "fast";
}

function moveMapAdvice(s, choices) {
  if (s.kind === "defend")
    return "Only the starred move stops a winning promotion.";
  const count = (status) => choices.filter((c) => c.status === status).length;
  const mates = count("mate");
  const stale = choices.filter((c) =>
    c.played.board.outcome?.includes("stalemate"),
  ).length;
  if (count("promotion")) {
    const rookOnly = !choices.some(
      (c) => c.status === "promotion" && c.played.uci.endsWith("q"),
    );
    return rookOnly
      ? "There’s a winning promotion, but a queen would cause stalemate."
      : "The marked square shows the best promotion. Choose a piece that can finish the game.";
  }
  if (mates) {
    const intro =
      mates === 1
        ? "One move gives checkmate."
        : mates + " moves give checkmate.";
    return (
      intro +
      (stale
        ? " " +
          (stale === 1
            ? "One other move causes stalemate."
            : stale + " others cause stalemate.")
        : " Look for a check that covers every escape.")
    );
  }
  const wins = count("win") + count("best");
  if (!wins)
    return "Every move with this piece gives up the win. Try the other piece.";
  if (!count("best"))
    return "You can still win with this piece. The fastest route starts with the other one.";
  if (wins === 1 && choices.length > 1)
    return "Only one move with this piece keeps the win.";
  if (!count("draw"))
    return "All these moves win. The stars show the quickest finishes.";
  return (
    (choices.length - wins === 1
      ? "One move lets the defender draw."
      : choices.length - wins + " moves let the defender draw.") +
    " The stars show the quickest finishes."
  );
}

// The three marks differ in shape as well as colour. For a promotion,
// show the best achievable result on the square until a piece is chosen.
function renderMoveMap() {
  const s = endgameSession,
    b = boards.endgame;
  const targets = new Map();
  if (s?.map && s.phase === "move" && b.selected) {
    const choices = [];
    const labels =
      s.kind === "defend"
        ? { fast: "Only draw", slip: "Loses" }
        : { fast: "Fastest win", win: "Still wins", slip: "Draws" };
    for (const [uci, c] of Object.entries(s.packet.choices)) {
      if (!uci.startsWith(b.selected)) continue;
      choices.push(c);
      const sq = uci.slice(2, 4),
        grade = moveMapGrade(c.status);
      if (
        !targets.has(sq) ||
        grade === "fast" ||
        (grade === "win" && targets.get(sq).grade === "slip")
      )
        targets.set(sq, { grade, label: labels[grade], uci });
    }
    if (!s.hint) {
      endgameCaption("Compare your options", moveMapAdvice(s, choices));
      s.comparing = true;
    }
  } else if (s?.comparing) {
    s.comparing = false;
    if (s.map && s.phase === "move" && !s.hint)
      endgameCaption(
        "Compare your options",
        "Select a piece to see the result of each move.",
      );
  }
  for (const node of $("#endgame-board").querySelectorAll(".square")) {
    const data = targets.get(node.dataset.square);
    if (!data) {
      delete node.dataset.mapGrade;
      delete node.dataset.mapMove;
      node.removeAttribute("aria-description");
      continue;
    }
    node.dataset.mapGrade = data.grade;
    node.dataset.mapMove = data.uci;
    node.setAttribute("aria-description", data.label);
  }
  if (s?.note) $("#endgame-note").textContent = s.note;
}

// Keep comparison previews separate from the live coach and narration.
function previewEndgame(event) {
  const s = endgameSession;
  if (!s?.map || s.phase !== "move") return;
  const square = event.target.closest("[data-map-move]");
  const c = s.packet.choices[square?.dataset.mapMove];
  if (!c) {
    $("#endgame-note").textContent = s.note;
    return;
  }
  const response = c.reply ? " " + c.reply.san : "";
  const distance =
    c.remaining > 0 && s.kind !== "defend"
      ? " " + c.remaining + " more " + (c.remaining === 1 ? "move." : "moves.")
      : "";
  $("#endgame-note").textContent =
    c.played.san + response + " · " + c.text + distance;
}
for (const event of ["pointerover", "focusin"])
  $("#endgame-board").addEventListener(event, previewEndgame);
for (const event of ["pointerleave", "focusout"])
  $("#endgame-board").addEventListener(event, () => {
    if (endgameSession?.map)
      $("#endgame-note").textContent = endgameSession.note;
  });

function endgameHint() {
  const s = endgameSession;
  if (!canInteract("endgame")) return;
  if (s.hint === 2) return commitEndgame(s, s.packet.best);
  stopSpeech();
  s.helped = true;
  s.hint++;
  const move = s.packet.best,
    choice = s.packet.choices[move];
  Object.assign(boards.endgame, {
    selected: null,
    hint: move.slice(0, 2),
    arrow: s.hint === 2 ? move : null,
    evidence: { squares: s.packet.targets, arrows: [] },
  });
  renderBoard("endgame");
  endgamePanel(s);
  endgameCaption(
    s.hint === 1
      ? "Look at the highlighted piece"
      : "Play " + choice.played.san,
    s.packet.cue,
    s.hint === 1,
  );
}

async function playEndgame(from, to) {
  const s = endgameSession;
  if (!canInteract("endgame")) return;
  const moves = s.packet.board.legal.filter((m) => m.startsWith(from + to));
  if (!moves.length) return;
  const rev = s.revision;
  const uci = await choosePromotion(moves, s.side);
  if (endgameSession !== s || s.revision !== rev || !canInteract("endgame"))
    return;
  if (!uci) {
    boards.endgame.selected = null;
    renderBoard("endgame");
    return;
  }
  commitEndgame(s, uci);
}

function endgameRepeated(s, frame) {
  const key = (f) => f.board.fen.split(" ").slice(0, 4).join(" ");
  const frames = [
    s.start,
    ...s.log.flatMap((turn) => [turn.played, turn.reply].filter(Boolean)),
  ];
  return frames.filter((f) => key(f) === key(frame)).length >= 3;
}

function commitEndgame(s, uci) {
  stopSpeech();
  const result = s.packet.choices[uci];
  const record = { ...result, reply: null, before: s.packet };
  s.log.push(record);
  s.revision++;
  s.phase = "reply";
  endgamePosition(record.played, true);
  endgamePanel(s);
  const repeat = endgameRepeated(s, record.played);
  if (!result.reply || repeat) {
    endgameFinish(s, repeat);
    return;
  }
  const continues = ["best", "win"].includes(record.status);
  const next = continues
    ? endgameRequest(s, result.reply.board.fen).catch(() => null)
    : null;
  endgameCaption(
    record.played.san,
    continues ? result.text : "Watch how the other side can respond.",
  );
  s.timer = setTimeout(
    () => {
      if (s !== endgameSession) return;
      record.reply = result.reply;
      const lost = !continues;
      const evidence = lost
        ? {
            squares: [record.reply.uci.slice(2, 4)],
            arrows: [
              {
                from: record.reply.uci.slice(0, 2),
                to: record.reply.uci.slice(2, 4),
                kind: "move",
              },
            ],
          }
        : null;
      endgamePosition(record.reply, true, evidence);
      const repeated = endgameRepeated(s, record.reply);
      if (lost || repeated) return endgameFinish(s, repeated);
      endgameLoadTurn(s, next);
    },
    Math.min(1250, botPause() * 0.78),
  );
}

async function endgameLoadTurn(s, request) {
  const rev = s.revision;
  const record = s.log.at(-1);
  s.phase = "reply";
  endgamePanel(s);
  const packet = await request;
  if (s !== endgameSession || s.revision !== rev) return;
  if (!packet) {
    s.phase = "error";
    endgamePanel(s);
    endgameCaption(
      "Your position is safe",
      "The next turn couldn’t load. Retry from this position.",
    );
    return;
  }
  endgameReady(s, packet);
  const label =
    record.status === "best" ? "On the shortest route" : "Still winning";
  const imminent = packet.distance === 1;
  endgameCaption(
    imminent ? (s.kind === "pawn" ? "Promotion in one" : "Mate in one") : label,
    record.text,
  );
}

function endgameFinish(s, repeat) {
  const record = s.log.at(-1);
  if (repeat) record.status = "repeat";
  const labels = {
    mate: "Checkmate",
    promotion: "Winning promotion",
    save: "Draw secured",
    lost: "The pawn can win",
    draw: record.played.board.outcome?.includes("stalemate")
      ? "Stalemate"
      : "The win slips away",
    repeat: "Threefold repetition",
  };
  s.phase = ["mate", "promotion", "save"].includes(record.status)
    ? "done"
    : "retry";
  const message = repeat
    ? "This position has occurred three times. Try a different route."
    : record.text;
  if (record.exits) {
    boards.endgame.evidence = record.exits;
    renderBoard("endgame");
  }
  endgamePanel(s);
  endgameCaption(labels[record.status], message, true);
  playSound(s.phase === "done" ? "success" : "game-draw");
}

function undoEndgame(restart = false) {
  const s = endgameSession;
  if (!s?.start) return;
  stopSpeech();
  clearTimeout(s.timer);
  s.revision++;
  s.helped = true;
  if (restart) {
    s.log = [];
    s.map = false;
    endgameReady(s, s.start);
    endgameIntroduction(s);
    return;
  }
  const last = s.log.pop();
  if (!last) return;
  endgameReady(s, last.before);
  endgameCaption(
    "Try a different move",
    "You’re back at the decision before " + last.played.san + ".",
  );
}

$("#overview-endgames").onclick = $("#training-endgames").onclick = () =>
  navigate("endgames");
$("#review-practice-endgame").onclick = () => {
  const origin = currentReview?.endgame_practice;
  if (!origin || currentReviewGame !== gameIndex) return;
  const move = currentReview.moves[origin.ply];
  navigate("endgames", { ...origin, fen: move.before, san: move.san });
};
$("#endgame-back").onclick = () =>
  navigate(endgameOrigin ? "games" : "puzzles");
$("#endgame-kind").onchange =
  $("#endgame-level").onchange =
  $("#endgame-new").onclick =
    () => startEndgame();
$("#endgame-reload").onclick = () =>
  startEndgame(endgameSession?.source, endgameSession?.conversion);
$("#endgame-convert").onclick = () => {
  const continuation = endgameSession?.log.at(-1)?.conversion;
  if (!continuation) return;
  $("#endgame-kind").value = continuation.kind;
  startEndgame(null, continuation.reply);
};
for (const side of ["white", "black"])
  $("#endgame-" + side).onclick = () => {
    if (side === endgameSide) return;
    endgameSide = side;
    startEndgame();
  };
$("#endgame-undo").onclick = () => undoEndgame();
$("#endgame-reset").onclick = $("#endgame-start-over").onclick = () =>
  undoEndgame(true);
$("#endgame-continue").onclick = () => {
  const s = endgameSession;
  if (s.phase === "retry") undoEndgame();
  else if (s.phase === "error")
    endgameLoadTurn(
      s,
      endgameRequest(s, s.log.at(-1).reply.board.fen).catch(() => null),
    );
  else if (s.phase === "done") startEndgame();
};
$("#endgame-hint").onclick = endgameHint;
$("#endgame-listen").onclick = () => speakText($("#endgame-cue").textContent);
$("#endgame-map").onclick = () => {
  const s = endgameSession;
  if (!canInteract("endgame")) return;
  stopSpeech();
  s.map = !s.map;
  if (s.map) {
    s.helped = true;
    endgameCaption(
      "Compare your options",
      "Select a piece to see the result of each move.",
    );
  } else endgameCaption(endgameNames[s.kind], endgameGoals[s.kind]);
  endgamePanel(s);
  renderBoard("endgame");
};
