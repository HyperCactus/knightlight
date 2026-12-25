// A review challenge owns a reversible board view, never the saved game.
let opponentChallenge = null;
const perspectivePlans = new Map(),
  perspectiveSeen = new Set();

// Rank recoverable swings. Ignore routine opening inaccuracies, positions
// already lost and near-duplicates from the same combination.
const retryPlans = new WeakMap();
function secondChances(moves) {
  if (retryPlans.has(moves)) return retryPlans.get(moves);
  const candidates = moves.filter(m => m.player && m.best && m.best !== m.uci &&
    m.loss > (m.ply < 12 ? 150 : 80) &&
    m.eval_before * (m.before.split(" ")[1] === "w" ? 1 : -1) >= -150);
  const impact = m => Math.abs(Math.tanh(m.eval_before / 350) - Math.tanh(m.eval_after / 350))
    + (m.best_mate > 0 || m.mate > 0 ? 0.5 : 0);
  const chosen = [];
  for (const m of candidates.sort((a,b) => impact(b) - impact(a))) {
    if (chosen.some(c => Math.abs(c.ply - m.ply) < 6 || c.before.split(" ")[0] === m.before.split(" ")[0])) continue;
    chosen.push(m);
    if (chosen.length === 3) break;
  }
  chosen.sort((a,b) => a.ply - b.ply);
  retryPlans.set(moves, chosen);
  return chosen;
}

function offerSecondChance() {
  const button = $("#second-chance");
  const count = secondChances(currentReview.moves).length;
  button.disabled = !count || Boolean(opponentChallenge);
  button.title = count ? "Replay up to three decisions before seeing your original moves"
    : "No clear missed opportunities for your side in this game";
  button.textContent = count ? `Second chance · ${count}` : "Second chance";
}

$("#second-chance").onclick = () => {
  if (!currentReview || currentReviewGame !== gameIndex || opponentChallenge) return;
  const moments = secondChances(currentReview.moves);
  if (!moments.length) return;
  stopReviewPlayback();
  clearTimeout(autoReviewTimer);
  renderReview({ narrate: false });
  startSecondChance(moments,0);
};

function startSecondChance(moments,index,featured = null) {
  const move = moments[index];
  const side = move.before.split(" ")[1] === "w" ? "white" : "black";
  const objective = `Move ${1 + Math.floor(move.ply / 2)} · ${side === "white" ? "White" : "Black"} to play`;
  const intro = featured
    ? featured.prompt?.text || (featured.recall ? "You found a strong move here. What would you play today?" : "Look at the position again. What would you play this time?")
    : index ? "Here’s your next turning point. What would you play?"
    : "You have a second chance. This is the position just before your move. Can you find a stronger plan?";
  beginPerspective({kind:"retry", featured, moments, index, ply:move.ply, side, fen:move.before, objective, intro});
}

async function checkSecondChance(item, move) {
  const feedback = (!move && item.hint) || await api("coach", {fen:item.fen, uci:move, second_chance:true});
  const board = await api("board", {fen:feedback.after});
  return {feedback, board, accepted: feedback.loss <= 80};
}

function preparePerspectives(id) {
  if (!preferences.reviewChallenges) return Promise.resolve([]);
  const revision = () => {
    const game = data?.games[id];
    return game && JSON.stringify([game.moves, game.chesscom?.username, data.player]);
  };
  const moves = revision();
  const cached = perspectivePlans.get(id);
  if (cached && cached.moves !== moves) perspectivePlans.delete(id);
  if (!perspectivePlans.has(id)) {
    const pending = fetch(`/api/reviews/${id}/perspectives`)
      .then(async (response) => {
        if (!response.ok) throw Error("Perspective analysis unavailable");
        return (await response.json()).items || [];
      })
      .then((items) => {
        if (revision() !== moves) throw Error("The reviewed game changed");
        if (gameIndex === id && !opponentChallenge)
          updatePerspectiveAvailability(items);
        return items;
      })
      .catch(() => {
        if (perspectivePlans.get(id) === pending) perspectivePlans.delete(id);
        return [];
      });
    pending.moves = moves;
    perspectivePlans.set(id, pending);
  }
  return perspectivePlans.get(id);
}

function updatePerspectiveAvailability(items) {
  const button = $("#review-perspective");
  if (!items) {
    button.hidden = true;
    const game = gameIndex;
    const request = preparePerspectives(game);
    request.then((plans) => {
      if (
        !opponentChallenge &&
        gameIndex === game &&
        request === perspectivePlans.get(game)
      )
        updatePerspectiveAvailability(plans);
    });
    return;
  }
  button.hidden = !items.some((p) => p.ply === replayPly);
}
function perspectiveValid(c) {
  return (
    opponentChallenge === c &&
    gameIndex === c.game &&
    $("#games").classList.contains("active")
  );
}
function perspectivePrompt(text) {
  $("#game-message").textContent = text;
}
function finishPerspective(resume = false) {
  const c = opponentChallenge;
  if (!c) return;
  opponentChallenge = null;
  stopSpeech();
  const stage = $("#game-coach-stage");
  stage.classList.remove("perspective");
  stage.querySelector(".coach-stage-content").inert = false;
  $("#perspective-card").hidden = true;
  $("#decision-review").hidden = $("#decision-hint").hidden = true;
  $("#games").classList.remove("perspective-active", "second-active", "from-overview");
  if (c.item.featured) $("#title").textContent = c.pageTitle;
  $("#perspective-reveal").textContent = "Show the response";
  const sameGame = gameIndex === c.game;
  if (sameGame) {
    Object.assign(boards.game, c.saved, {
      flip: c.flip,
      busy: false,
      selected: null,
    });
    $("#review-title").textContent = c.title;
    $("#review-subtitle").textContent = c.subtitle;
    $("#guided-caption").textContent = c.caption;
  } else boards.game.busy = false;
  $("#review-best").textContent = c.bestLabel;
  $("#review-reply").textContent = c.replyLabel;
  if (sameGame) renderReview({ narrate: false });
  reviewPlayback.playing = Boolean(resume && c.resume && sameGame);
  updateReviewTransport(
    resume && c.item.kind !== "retry"
      ? "Back to your side · follow the game"
      : "Paused · step through or press Play",
  );
  c.resolve(resume);
}
async function flipPerspective(c) {
  const board = $("#game-board");
  if (
    preferences.motion !== "reduced" &&
    document.documentElement.dataset.motion !== "reduced"
  ) {
    board.animate([{ opacity: 1 }, { opacity: 0.2 }], {
      duration: 140,
      fill: "none",
    });
    await delay(140);
  }
  if (!perspectiveValid(c)) return;
  boards.game.flip = c.item.side === "black";
  renderBoard("game");
  if (document.documentElement.dataset.motion !== "reduced")
    board.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 180 });
}
function beginPerspective(item, resume = false) {
  stopSpeech();
  if (opponentChallenge) finishPerspective(false);
  let resolve;
  const done = new Promise((r) => {
    resolve = r;
  });
  const retry = item.kind === "retry";
  const c = {
    item,
    game: gameIndex,
    ply: replayPly,
    resume,
    resolve,
    saved: boardSnapshot("game"),
    flip: boards.game.flip,
    pageTitle: $("#title").textContent,
    title: $("#review-title").textContent,
    subtitle: $("#review-subtitle").textContent,
    caption: $("#guided-caption").textContent,
    bestLabel: $("#review-best").textContent,
    replyLabel: $("#review-reply").textContent,
    phase: "preparing",
    attempts: 0,
    feedback: null,
  };
  opponentChallenge = c;
  reviewPlayback.playing = false;
  if (!retry) perspectiveSeen.add(`${c.game}:${item.ply}`);
  $("#second-chance").disabled = true;
  $("#games").classList.toggle("second-active", retry);
  $("#games").classList.toggle("from-overview", !!item.featured);
  if (item.featured) $("#title").textContent = "From your games.";
  $("#games").classList.add("perspective-active");
  const stage = $("#game-coach-stage");
  stage.classList.add("perspective");
  stage.querySelector(".coach-stage-content").inert = true;
  $("#perspective-card").hidden = false;
  $("#perspective-label").textContent = item.featured ? (item.featured.recall ? "PLAY IT AGAIN" : "SECOND CHANCE") : retry ? `SECOND CHANCE · ${item.index + 1} / ${item.moments.length}` : "PLAY THE OTHER SIDE";
  $("#perspective-title").textContent =
    item.featured ? (item.featured.recall ? "Find your move again." : "What would you play?") : retry ? item.objective : item.kind === "punish" ? "Turn the tables." : "Find their defence.";
  perspectivePrompt(item.intro);
  $("#decision-hint").hidden = !retry;
  $("#decision-hint").disabled = true;
  $("#perspective-reveal").hidden = false;
  $("#perspective-reveal").disabled = true;
  $("#perspective-reveal").textContent = item.featured ? "Show move" : retry ? "Show the move" : "Show the response";
  $("#perspective-continue").textContent = item.featured ? "← Overview" : retry ? "Back to review" : "Skip · continue review →";
  $("#perspective-continue").className = "secondary";
  $("#review-best").textContent = "Show response";
  $("#review-reply").textContent = "Explain response";
  $("#guided-caption").textContent =
    retry ? "Replay your turning points" : "Opponent’s perspective · a short challenge";
  updateReviewTransport(retry ? "Preparing your position…" : "Preparing your opponent’s position…");
  (async () => {
    const state = await api("board", { fen: item.fen });
    if (!perspectiveValid(c)) return;
    state.evidence = null;
    if (item.featured?.prompt) state.evidence = { squares:item.featured.prompt.squares, inline:true };
    c.root = state;
    Object.assign(boards.game, state, {
      busy: false,
      selected: null,
      arrow: null,
      hint: null,
      evidence: state.evidence || null,
      clueSquares: [],
      lastMove: retry ? null : c.saved.lastMove,
      badge: null,
    });
    await flipPerspective(c);
    if (!perspectiveValid(c)) return;
    c.phase = "solving";
    $("#decision-hint").disabled = $("#perspective-reveal").disabled = false;
    $("#review-title").textContent =
      item.featured ? c.title : retry ? `Second chance · ${item.index+1} of ${item.moments.length}` : `Play ${item.side === "white" ? "White" : "Black"} · opponent’s perspective`;
    $("#review-subtitle").textContent = item.objective;
    $("#replay-label").textContent =
      `Your move as ${item.side === "white" ? "White" : "Black"}`;
    updateReviewTransport(item.objective);
    renderBoard("game");
    if (voiceEnabled) speakText(item.intro);
  })().catch(() => {
    if (perspectiveValid(c)) finishPerspective(true);
  });
  return done;
}
// Keep the learner on the untouched board. A later reveal reuses this search
// so the piece and the suggested move always agree.
$("#decision-hint").onclick = async () => {
  const c = opponentChallenge;
  if (c?.phase !== "solving" || c.item.kind !== "retry" || boards.game.busy) return;
  stopSpeech();
  boards.game.busy = true;
  $("#decision-hint").disabled = $("#perspective-reveal").disabled = true;
  perspectivePrompt("Finding a clue…");
  try {
    const hint = await api("coach", {fen:c.item.fen, second_chance:true});
    if (!perspectiveValid(c)) return;
    c.item.hint = hint;
    const diagram = {hint:hint.uci.slice(0,2), clueSquares:hint.clue.squares,
      evidence:null, selected:null};
    Object.assign(c.root, diagram);
    Object.assign(boards.game, diagram);
    perspectivePrompt(hint.clue.text);
    if (voiceEnabled) speakText(hint.clue.text);
  } catch {
    if (perspectiveValid(c)) perspectivePrompt("Couldn’t load a hint. Try again or play a move.");
  } finally {
    if (perspectiveValid(c)) {
      boards.game.busy = false;
      $("#decision-hint").disabled = false;
      $("#perspective-reveal").disabled = false;
      $("#decision-hint").hidden = !!c.item.hint;
      renderBoard("game");
    }
  }
};
async function playPerspectiveMove(from, to, reveal = false) {
  const c = opponentChallenge;
  if (!c || c.phase !== "solving" || boards.game.busy) return;
  stopSpeech();
  boards.game.busy = true;
  $("#decision-hint").disabled = $("#perspective-reveal").disabled = true;
  perspectivePrompt("Checking that response…");
  renderBoard("game");
  try {
    let move;
    if (!reveal) {
      const options = boards.game.legal.filter(
        (m) => m.slice(0, 2) === from && m.slice(2, 4) === to,
      );
      if (!options.length) return;
      move = await choosePromotion(options, boards.game.turn);
      if (!perspectiveValid(c)) return;
      if (!move) {
        perspectivePrompt(c.item.objective);
        return;
      }
    }
    const retry = c.item.kind === "retry";
    const result = retry ? await checkSecondChance(c.item, move) : await api(
      `reviews/${c.game}/perspectives/${c.item.ply}/moves`,
      { uci: move, reveal },
    );
    if (!perspectiveValid(c)) return;
    c.attempts++;
    const before = boards.game.fen,
      u = result.feedback.uci;
    Object.assign(boards.game, result.board, {
      lastMove: [u.slice(0, 2), u.slice(2, 4)],
      selected: null,
      arrow: null,
      hint: null,
      clueSquares: [],
      evidence: null,
      badge: { square: u.slice(2, 4), grade: result.feedback.grade },
      explicitMotion: true,
    });
    renderBoard("game");
    boards.game.explicitMotion = false;
    animateBoardMove("game", before, boards.game.fen, u);
    playSound(result.accepted ? "success" : "wrong");
    if (!result.accepted && !reveal) {
      perspectivePrompt(
        retry ? `${result.feedback.san} · ${gradeLabels[result.feedback.grade]}. ${result.feedback.evidence.find(f => f.context === "opponent_reply")?.introduction || "Look for the most forcing reply."} Try again.`
        : c.item.kind === "punish"
          ? "There is a stronger way to use the opportunity. Try another response."
          : "That response gives ground. Look for a defence that keeps the position together.",
      );
      await delay(650);
      if (!perspectiveValid(c)) return;
      Object.assign(boards.game, c.root);
      boards.game.selected = null;
      boards.game.lastMove = retry ? null : c.saved.lastMove;
      boards.game.badge = null;
      renderBoard("game");
      return;
    }
    c.phase = "complete";
    c.feedback = result.feedback;
    $("#decision-hint").hidden = true;
    if (c.item.featured) {
      recordDecision(c.item.featured, c.attempts === 1 && !reveal && !c.item.hint);
      $("#decision-review").hidden = false;
    }
    $("#perspective-label").textContent = reveal ? "THE RESPONSE" : "NICE FIND";
    $("#perspective-title").textContent =
      `${result.feedback.san} · ${reveal ? "compare the idea" : "strong response"}`;
    if (retry) {
      const original = c.item.moments[c.item.index];
      const lead = original.uci === u
        ? "That was your move in the game. The deeper search likes it too."
        : `In the game you played ${original.san}. `;
      perspectivePrompt(lead + " " + result.feedback.explanation);
    } else perspectivePrompt(result.feedback.explanation);
    $("#perspective-reveal").hidden = true;
    $("#perspective-continue").textContent = "Back to your side · continue →";
    if (retry) $("#perspective-continue").textContent =
      c.item.index + 1 < c.item.moments.length ? "Next decision →" : "Back to review";
    if (c.item.featured) $("#perspective-continue").textContent = "← Overview";
    $("#perspective-continue").className = "primary";
    updateReviewTransport("Idea explored · continue when you’re ready");
    boards.game.busy = false;
    if (voiceEnabled) startVisualLesson("game", reveal ? { evidence: result.feedback.evidence } : result.feedback, true, true);
  } catch (error) {
    if (perspectiveValid(c))
      perspectivePrompt(
        "Couldn’t check that response. " +
          error.message +
          " You can retry or continue the review.",
      );
  } finally {
    if (perspectiveValid(c)) {
      boards.game.busy = false;
      $("#decision-hint").disabled = $("#perspective-reveal").disabled = false;
      renderBoard("game");
    }
  }
}
$("#perspective-reveal").onclick = () => playPerspectiveMove(null, null, true);
$("#decision-review").onclick = () => {
  if (!opponentChallenge?.item.featured) return;
  finishPerspective(false);
};
$("#perspective-continue").onclick = () => {
  const c = opponentChallenge;
  if (c?.item.kind === "retry") {
    finishPerspective(false);
    if (c.item.featured) {
      navigate("overview");
      $("#decision-start").focus({ preventScroll: true });
      return;
    }
    if (c.phase === "complete" && c.item.index + 1 < c.item.moments.length)
      startSecondChance(c.item.moments,c.item.index+1);
  } else finishPerspective(true);
};
$("#review-perspective").onclick = async () => {
  stopReviewPlayback();
  const game = gameIndex,
    ply = replayPly;
  const items = await preparePerspectives(game);
  if (game !== gameIndex || ply !== replayPly) return;
  const item = items.find((p) => p.ply === ply);
  if (item) beginPerspective(item);
};
for (const id of [
  "review-best",
  "review-reply",
  "review-speak",
  "review-lesson",
]) {
  const original = $("#" + id).onclick;
  $("#" + id).onclick = (event) => {
    const c = opponentChallenge;
    if (!c) return original?.(event);
    if (c.phase === "solving" && ["review-best", "review-reply"].includes(id))
      playPerspectiveMove(null, null, true);
    else if (c.feedback)
      startVisualLesson("game", c.feedback, voiceEnabled, true);
    else if (voiceEnabled) speakText(c.item.intro);
  };
}
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented || !opponentChallenge || $("#promotion").open) return;
  event.preventDefault();
  if (opponentChallenge.item.featured) $("#perspective-continue").click();
  else finishPerspective(true);
});
