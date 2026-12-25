// A variation lives only in this review. Each frame owns its board and analysis
// so rewinding is immediate and late engine replies stay with the right move.
let exploration = null;

function exploreNotation(ply, san) {
  return Math.floor(ply / 2) + 1 + (ply % 2 ? "… " : ". ") + san;
}

function explorePrefix() {
  const moves = currentReview.moves;
  const move = moves[replayPly - 1];
  if (boards.game.fen === startFen) return [];
  if (move && boards.game.fen !== move.after) {
    // Follow the displayed engine continuation, including the position
    // immediately before its first move.
    if (boards.game.fen === move.before) return moves.slice(0, replayPly - 1);
    for (const [line, ply] of [
      [move.best_line, replayPly - 1],
      [move.reply_line, replayPly],
    ]) {
      const at = line.findIndex((step) => step.fen === boards.game.fen);
      if (at >= 0) return moves.slice(0, ply).concat(line.slice(0, at + 1));
    }
  }
  // A scrubber jump briefly displays the board before the requested move.
  if (boards.game.fen !== move?.after) {
    const displayed = moves.findIndex((m) => m.after === boards.game.fen);
    if (displayed >= 0) return moves.slice(0, displayed + 1);
  }
  return moves.slice(0, replayPly);
}

function endExploration() {
  const s = exploration;
  if (!s) return;
  clearTimeout(s.timer);
  stopSpeech();
  exploration = null;
  Object.assign(boards.game, {
    flip: s.flip,
    busy: false,
    outcome: null,
    selected: null,
  });
  variationActive = false;
  $("#games").classList.remove("exploring", "explore-loading");
  $("#review-explore").textContent = "What if?";
  $("#review-explore").title = "Play a different line from this position";
  $("#review-explore").setAttribute("aria-pressed", "false");
  if (s.review === currentReview && gameIndex === s.game)
    renderReview({ narrate: false });
}

async function beginExploration() {
  if (
    !currentReview?.moves.length ||
    currentReviewGame !== gameIndex ||
    opponentChallenge
  )
    return;
  stopReviewPlayback();
  clearTimeout(autoReviewTimer);
  const s = (exploration = {
    game: gameIndex,
    review: currentReview,
    flip: boards.game.flip,
    prefix: explorePrefix(),
    frames: [],
    index: 0,
    instruction: 0,
    botSession: crypto.randomUUID(),
  });
  variationActive = true;
  $("#explore-auto").checked = false;
  $("#games").classList.add("exploring");
  $("#review-explore").textContent = "← Review";
  $("#review-explore").title = "Return to the original game (Esc)";
  $("#review-explore").setAttribute("aria-pressed", "true");
  $("#explore-turn").textContent = "Opening position…";
  $("#games").classList.add("explore-loading");
  await setExploreRoot(s, s.prefix);
  if (!exploration || exploration === s)
    $("#games").classList.remove("explore-loading");
}

function activeExploration(s) {
  return (
    s === exploration && s.game === gameIndex && s.review === currentReview
  );
}

async function setExploreRoot(s, prefix) {
  stopSpeech();
  boards.game.busy = true;
  s.instruction++;
  try {
    const board = await api("board", {
      fen: startFen,
      moves: prefix.map((m) => m.uci),
    });
    if (!activeExploration(s)) return;
    if (board.outcome && prefix.length) {
      toast("The game ends here. Try a different move one step earlier.");
      return await setExploreRoot(s, prefix.slice(0, -1));
    }
    s.prefix = prefix;
    s.frames = [{ board }];
    boards.game.busy = false;
    seekExploration(0, false);
  } catch (e) {
    if (!activeExploration(s)) return;
    endExploration();
    toast(e.message);
  }
}

function exploreFrame(s) {
  return s.frames[s.index];
}

function seekExploration(index, animate = true) {
  const s = exploration;
  if (!s || boards.game.busy || !s.frames[index]) return;
  stopSpeech();
  for (const a of reviewPlayback.animations) a.cancel();
  reviewPlayback.animations = [];
  clearTimeout(s.timer);
  s.instruction++;
  s.waiting = false;
  const prev = s.index;
  s.index = index;
  const frame = exploreFrame(s);
  $("#explore-hint").textContent = "Hint";
  const last = frame.uci || s.prefix.at(-1)?.uci;
  Object.assign(boards.game, frame.board, {
    selected: null,
    arrow: null,
    hint: null,
    badge: null,
    evidence: null,
    wrong: null,
    narrating: false,
    lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null,
  });
  renderExploreLine(s);
  renderExploreInsight(s, frame);
  if (animate && Math.abs(index - prev) === 1) {
    reviewPlayback.animations = animateBoardMove(
      "game",
      s.frames[prev].board.fen,
      frame.board.fen,
      s.frames[Math.max(prev, index)].uci,
      index < prev,
    );
    const san = s.frames[Math.max(prev, index)].board.san;
    playSound(
      /[+#]/.test(san) ? "check" : san.includes("x") ? "capture" : "move",
    );
  }
  if (index && !frame.record && !frame.failed && !isExploreDraw(frame))
    s.timer = setTimeout(() => analyseExploration(s, frame), 140);
}

function renderExploreLine(s) {
  const ply = s.prefix.length;
  const last = s.prefix.at(-1);
  $("#explore-origin").textContent = last
    ? "After " + exploreNotation(ply - 1, last.san)
    : "Starting position";
  const replace = $("#explore-replace");
  replace.hidden = !last || s.frames.length > 1;
  if (last) replace.textContent = "Replace " + last.san;
  $("#explore-undo").disabled = !s.index;
  $("#explore-redo").disabled = s.index === s.frames.length - 1;
  $("#explore-reset").disabled = s.frames.length === 1;
  const line = $("#explore-line");
  const nodes = s.frames.map((f, i) => {
    const button = element(
      "button",
      "secondary",
      i ? exploreNotation(ply + i - 1, f.board.san) : "Start",
    );
    if (i === s.index) button.setAttribute("aria-current", "step");
    if (i > s.index) button.classList.add("future");
    button.onclick = () => seekExploration(i);
    return button;
  });
  line.replaceChildren(...nodes);
  const chosen = nodes[s.index];
  line.scrollLeft =
    chosen.offsetLeft - (line.clientWidth - chosen.offsetWidth) / 2;
}

function isExploreDraw(frame) {
  return frame.board.outcome?.startsWith("Draw");
}

function exploreBalance(record) {
  const score = record.eval_after;
  const side = score > 0 ? "White" : "Black";
  if (record.san.endsWith("#")) return side + " wins";
  if (Math.abs(score) > 9000) return side + " can force mate";
  if (Math.abs(score) < 25) return "Even";
  return side + " +" + (Math.abs(score) / 100).toFixed(1);
}

// Compare one decision at a time, from the same position, even for Black.
function compareExploration(s, frame) {
  const root = $("#explore-compare");
  const ply = s.prefix.length + Math.max(0, s.index - 1);
  const original = s.review.moves[ply];
  const before = s.frames[Math.max(0, s.index - 1)].board.fen;
  const record = frame.record;
  root.replaceChildren();
  if (original?.before !== before) {
    root.textContent = "Free analysis · Games and scores stay unchanged.";
    return;
  }
  const row = (name, result) => {
    const line = element("span", "explore-result");
    line.append(
      element("span", "", name + " · " + exploreNotation(ply, result.san)),
      element("strong", result.grade, gradeLabels[result.grade]),
      element("span", "", exploreBalance(result)),
    );
    root.append(line);
  };
  row("Game", original);
  if (record && record.uci !== original.uci)
    row(frame.source === "bot" ? "Bot" : "Your line", record);
}

function renderExploreTurn(s, board) {
  const turn = board.turn === "white" ? "White" : "Black";
  $("#explore-turn").textContent =
    board.outcome ||
    (s.waiting
      ? "Bot thinking…"
      : turn + " to move" + (board.check ? " · Check" : ""));
  $("#explore-hint").disabled = $("#explore-best").disabled =
    !!board.outcome || s.waiting;
}

function renderExploreInsight(s, frame) {
  const { record, board, failed } = frame;
  const original = s.review.moves[s.prefix.length];
  const previous = s.prefix.at(-1);
  const rootScore =
    original?.before === board.fen
      ? original.eval_before
      : previous?.after === board.fen
        ? previous.eval_after
        : null;
  const score = isExploreDraw(frame)
    ? 0
    : (record?.eval_after ?? frame.suggestion?.eval_before ?? rootScore);
  if (score != null) evalBar("review", score);
  else {
    $("#review-eval-label").textContent = "…";
    $("#review-eval-fill").style.height = "50%";
  }
  compareExploration(s, frame);
  renderExploreTurn(s, board);
  $("#explore-explain").disabled = !record;
  $("#explore-retry").hidden = !failed;
  $("#explore-watch").hidden = true;
  const grade = $("#explore-grade");
  grade.className = "grade-tag neutral";
  grade.textContent = failed
    ? "Analysis paused"
    : board.outcome
      ? "Game over"
      : s.index
        ? "Analyzing…"
        : "What if?";
  let heading = $("#explore-auto").checked
    ? "Practise against the bot"
    : "Play either side";
  let copy = $("#explore-auto").checked
    ? "Make a move and the adaptive bot will answer. Undo or turn off Bot replies at any time. This game is unrated."
    : "Move a piece to try your idea. Play best shows the engine’s choice. Turn on Bot replies to practise against the adaptive bot.";
  if (failed) {
    heading = "The engine didn’t respond";
    copy = "You can keep playing or retry this position.";
  } else if (record) {
    setGrade("#explore-grade", record.grade);
    heading = exploreNotation(record.ply, record.san);
    if (frame.source === "bot") heading = "Bot · " + heading;
    copy = moveInsight(record);
    // Keep hypothetical exchanges separate from the continuation the
    // engine actually chose. Reveal its payoff on the matching diagram.
    const plan = record.evidence[0]?.outlook;
    if (plan?.steps[0]?.before === board.fen) {
      const first = plan.steps[0];
      const next = [...record.reply_line, ...record.best_line].find(
        (step) => step.uci === first.uci && step.fen === first.fen,
      );
      const watch = $("#explore-watch");
      watch.hidden = false;
      watch.textContent = next
        ? "Watch the line after " +
          exploreNotation(record.ply + 1, next.san) +
          " →"
        : "Watch a continuation →";
      copy = copy.replace(plan.text, "").trim();
    }
    boards.game.badge = { square: frame.uci.slice(2, 4), grade: record.grade };
    // Only draw facts about this exact position. A predicted reply or a
    // better alternative belongs in the step-by-step explanation.
    const fact = record.evidence.find(
      (f) =>
        f.context === "played" &&
        f.fen === board.fen &&
        f.uci === frame.uci &&
        f.arrows.some((a) => a.kind === "support" || a.kind === "pin"),
    );
    if (fact && !boards.game.selected && !boards.game.hint)
      boards.game.evidence = {
        ...visualEvidence(fact),
        inline: true,
        title: fact.title.split(" · ").at(-1),
      };
    const played = s.review.moves[record.ply];
    if (played?.before === record.before && played.uci !== record.uci)
      heading += " instead of " + played.san;
  } else if (board.outcome) {
    heading = board.outcome;
    copy = "Undo the last move to look for a different finish.";
  } else if (s.index) {
    heading = exploreNotation(s.prefix.length + s.index - 1, board.san);
    copy = "Keep playing while the engine checks your move.";
  }
  $("#explore-title").textContent = heading;
  $("#explore-copy").textContent = copy;
  const note = $("#explore-note");
  if (note)
    note.textContent = record
      ? [heading, gradeLabels[record.grade], exploreBalance(record)].join(" · ")
      : board.outcome ||
        (s.index ? copy : "Play either side. Undo a move to try another idea.");
  renderBoard("game");
}

function analyseExploration(s, frame) {
  if (frame.analysis) return frame.analysis;
  const i = s.frames.indexOf(frame);
  if (i < 0 || !activeExploration(s)) return;
  // Hint and Play best share the same search as the move assessment.
  const before = i ? s.frames[i - 1].board : frame.board;
  frame.failed = false;
  frame.analysis = api("coach", {
    fen: before.fen,
    uci: frame.uci,
    learn: false,
    opponent: frame.source === "bot",
  })
    .then((result) => {
      if (i) frame.record = { ...result, source: frame.source };
      else frame.suggestion = result;
    })
    .catch(() => {
      frame.failed = true;
      frame.analysis = null;
    })
    .finally(() => {
      if (activeExploration(s) && frame === exploreFrame(s) && !visualLesson)
        renderExploreInsight(s, frame);
    });
  return frame.analysis;
}

async function suggestExploration(play) {
  const s = exploration;
  if (!s || boards.game.busy) return;
  stopSpeech();
  const frame = exploreFrame(s);
  if (!frame || frame.board.outcome) return;
  const ticket = ++s.instruction;
  if (!frame.record && !frame.suggestion) {
    $("#explore-turn").textContent = "Finding a move…";
    await analyseExploration(s, frame);
  }
  if (!activeExploration(s) || s.instruction !== ticket || frame.failed) return;
  const uci = frame.record?.reply_line[0]?.uci || frame.suggestion?.best;
  if (!uci || !frame.board.legal.includes(uci)) {
    toast("No suggestion available for this position.");
    return;
  }
  if (play) return playExploreMove(uci.slice(0, 2), uci.slice(2, 4), uci);
  const showMove = boards.game.hint && !boards.game.arrow;
  const hide = !!boards.game.arrow;
  Object.assign(boards.game, {
    selected: null,
    hint: hide ? null : uci.slice(0, 2),
    arrow: showMove ? uci : null,
    evidence: null,
  });
  $("#explore-hint").textContent = hide ? "Hint" : showMove ? "Hide" : "Show";
  const piece =
    pieceNames[placement(frame.board.fen)[uci.slice(0, 2)].toLowerCase()];
  $("#explore-turn").textContent = hide
    ? (frame.board.turn === "white" ? "White" : "Black") +
      " to move" +
      (frame.board.check ? " · Check" : "")
    : showMove
      ? "Try " + (frame.record?.reply_line[0]?.san || frame.suggestion.best_san)
      : "Look at the " + piece + " on " + uci.slice(0, 2);
  renderBoard("game");
}

function exploreHistory(s) {
  return s.prefix
    .map((m) => m.uci)
    .concat(s.frames.slice(1, s.index + 1).map((f) => f.uci));
}

async function replyToExploration(s) {
  const frame = exploreFrame(s);
  const ticket = ++s.instruction;
  const current = () => activeExploration(s) && s.instruction === ticket;
  s.waiting = true;
  renderExploreTurn(s, frame.board);
  try {
    const [reply] = await Promise.all([
      api("bot", {
        fen: frame.board.fen,
        moves: exploreHistory(s),
        session_id: s.botSession,
      }),
      delay(botPause()),
    ]);
    if (!current()) return;
    if (!frame.board.legal.includes(reply.move)) throw Error("Invalid reply");
    s.waiting = false;
    renderExploreTurn(s, frame.board);
    await playExploreMove(
      reply.move.slice(0, 2),
      reply.move.slice(2, 4),
      reply.move,
      "bot",
    );
  } catch {
    if (!current()) return;
    s.waiting = false;
    $("#explore-auto").checked = false;
    renderExploreTurn(s, frame.board);
    toast("The bot couldn’t reply. Play either side or choose Play best.");
  }
}

async function playExploreMove(
  from,
  to,
  engineMove,
  source = engineMove ? "engine" : "user",
) {
  const s = exploration;
  if (!s || !canInteract("game")) return;
  const frame = exploreFrame(s);
  const options = frame.board.legal.filter((m) => m.startsWith(from + to));
  if (!options.length) return;
  s.instruction++;
  boards.game.busy = true;
  try {
    const uci =
      engineMove || (await choosePromotion(options, frame.board.turn));
    if (!uci || !activeExploration(s)) return;
    const board = await api("move", {
      fen: frame.board.fen,
      from,
      to,
      promotion: uci[4],
      history: exploreHistory(s),
    });
    if (!activeExploration(s)) return;
    const next = s.frames[s.index + 1];
    if (next?.uci !== uci || next.source !== source) {
      const record =
        source !== "bot" &&
        !board.outcome?.startsWith("Draw") &&
        frame.suggestion?.uci === uci
          ? { ...frame.suggestion, source }
          : null;
      s.frames.splice(s.index + 1, Infinity, { board, uci, source, record });
    }
    boards.game.busy = false;
    seekExploration(s.index + 1);
    if (!engineMove && !board.outcome && $("#explore-auto").checked)
      replyToExploration(s);
  } catch (e) {
    if (activeExploration(s)) toast(e.message);
  } finally {
    if (activeExploration(s) && boards.game.busy) {
      boards.game.busy = false;
      renderBoard("game");
    }
  }
}

$("#review-explore").onclick = () =>
  exploration ? stopReviewPlayback() : beginExploration();
function cancelExploreReply() {
  const s = exploration;
  if (!s?.waiting) return;
  s.waiting = false;
  s.instruction++;
  renderExploreTurn(s, exploreFrame(s).board);
}
$("#explore-auto").onchange = () => {
  cancelExploreReply();
  if (!exploration?.index && exploration?.frames.length)
    renderExploreInsight(exploration, exploreFrame(exploration));
};
$("#explore-undo").onclick = () => stepReview(-1);
$("#explore-redo").onclick = () => stepReview(1);
$("#explore-flip").onclick = () => {
  stopSpeech();
  boards.game.flip = !boards.game.flip;
  renderBoard("game");
};
$("#explore-hint").onclick = () => suggestExploration(false);
$("#explore-best").onclick = () => suggestExploration(true);
$("#explore-reset").onclick = () => {
  if (!exploration || boards.game.busy) return;
  exploration.frames.length = 1;
  seekExploration(0, false);
};
$("#explore-replace").onclick = () => {
  if (exploration && !boards.game.busy)
    setExploreRoot(exploration, exploration.prefix.slice(0, -1));
};
$("#explore-retry").onclick = () => {
  const frame = exploreFrame(exploration);
  analyseExploration(exploration, frame);
  renderExploreInsight(exploration, frame);
};
$("#explore-explain").onclick = () => {
  cancelExploreReply();
  const record = exploreFrame(exploration)?.record;
  if (record) startVisualLesson("game", record, voiceEnabled);
};
$("#explore-watch").onclick = () => {
  cancelExploreReply();
  const previewOutlook =
    exploreFrame(exploration)?.record?.evidence[0]?.outlook;
  if (previewOutlook)
    startVisualLesson("game", { previewOutlook }, voiceEnabled);
};
document.addEventListener("keydown", (event) => {
  if (
    exploration &&
    event.key === "Escape" &&
    !event.defaultPrevented &&
    !$("#promotion").open
  )
    stopReviewPlayback();
});
