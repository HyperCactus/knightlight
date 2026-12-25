use crate::{
    bad, board,
    engine::{Engine, Evaluation},
    error, fen, position, tactics, training, unavailable, ApiError, Puzzle, Shared,
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use shakmaty::{Chess, Position};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    time::{SystemTime, UNIX_EPOCH},
};

pub fn today() -> u64 {
    (SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        + 36000)
        / 86400
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Card {
    pub box_level: u8,
    pub due: u64,
    pub attempts: u32,
    pub clean: u32,
    pub last: u64,
    pub outcome: String,
    pub recall_correct: u32,
    pub recall_wrong: u32,
}
impl Card {
    pub fn record(&mut self, outcome: &str, day: u64) {
        let already_reviewed = self.attempts > 0 && self.last == day;
        self.attempts += 1;
        self.last = day;
        self.outcome = outcome.into();
        if outcome == "clean" {
            self.clean += 1;
            if !already_reviewed {
                self.box_level = (self.box_level + 1).min(5)
            }
        } else {
            self.box_level = 0
        }
        let intervals = [1, 1, 3, 7, 14, 30];
        self.due = day + intervals[self.box_level as usize];
    }
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Practice {
    pub cards: BTreeMap<String, Card>,
    pub decisions: BTreeMap<String, Card>,
    pub openings: BTreeMap<String, crate::opening_practice::Progress>,
    pub days: BTreeMap<u64, [u32; 2]>,
    pub xp: u32,
    pub xp_days: BTreeMap<u64, u32>,
    pub rewarded: BTreeMap<String, u64>,
    pub recall_rewarded: BTreeMap<String, u64>,
    // A wrong guess or hint can be followed by Skip or by closing the app.
    // Preserve that learning opportunity without counting it as a finish.
    pub unfinished: BTreeMap<String, u64>,
    pub seen_positions: BTreeMap<String, u64>,
    pub excluded_positions: std::collections::HashSet<String>,
    pub selection_nonce: u64,
    #[serde(skip)]
    pub drills: HashMap<String, Drill>,
}
#[derive(Clone)]
pub struct Drill {
    id: String,
    fen: String,
    best: Evaluation,
    turns: u8,
    helped: bool,
    failed: bool,
    done: bool,
    recorded: bool,
    revision: u32,
    replies: VecDeque<(String, Value)>,
    opened: std::time::Instant,
    recall: Option<crate::recall::Recall>,
    reflected: bool,
    target_turns: u8,
    choices: usize,
}
impl Practice {
    pub fn load() -> Result<Self, String> {
        Ok(
            crate::history::read_json(std::path::Path::new("data/practice.json"))?
                .unwrap_or_default(),
        )
    }
    pub fn save(&self) -> Result<(), String> {
        crate::history::write_json(std::path::Path::new("data/practice.json"), self)
    }
    // Drills contain transient boards, continuations and reply caches; queue
    // planning needs persisted progress only, and never holds the live lock.
    fn selection_snapshot(&self) -> Self {
        Self {
            cards: self.cards.clone(),
            decisions: BTreeMap::new(),
            openings: BTreeMap::new(),
            days: self.days.clone(),
            xp: self.xp,
            xp_days: self.xp_days.clone(),
            rewarded: self.rewarded.clone(),
            recall_rewarded: self.recall_rewarded.clone(),
            unfinished: self.unfinished.clone(),
            seen_positions: self.seen_positions.clone(),
            excluded_positions: self.excluded_positions.clone(),
            selection_nonce: self.selection_nonce,
            drills: HashMap::new(),
        }
    }
    fn award(&mut self, id: &str, outcome: &str, day: u64) -> u32 {
        if self.rewarded.get(id) == Some(&day) {
            return 0;
        }
        let amount = match outcome {
            "clean" => 15,
            "revealed" => 5,
            _ => 10,
        };
        self.rewarded.insert(id.into(), day);
        self.xp += amount;
        *self.xp_days.entry(day).or_default() += amount;
        amount
    }
    fn finish(&mut self, id: &str, outcome: &str) -> u32 {
        let day = today();
        self.unfinished.remove(id);
        self.cards
            .entry(id.into())
            .or_default()
            .record(outcome, day);
        let counts = self.days.entry(day).or_default();
        counts[0] += 1;
        counts[1] += (outcome == "clean") as u32;
        self.award(id, outcome, day)
    }
}
#[derive(Default, Serialize)]
struct ThemeProgress {
    total: usize,
    due: usize,
    mastered: usize,
    attempts: u64,
    clean: u64,
}

impl ThemeProgress {
    fn count(&mut self, card: Option<&Card>, available: bool) {
        self.total += 1;
        self.due += usize::from(available);
        if let Some(card) = card {
            self.mastered += usize::from(card.box_level >= 3);
            self.attempts += u64::from(card.attempts);
            self.clean += u64::from(card.clean);
        }
    }
}

fn theme_results(themes: BTreeMap<String, ThemeProgress>) -> Value {
    Value::Array(
        themes
            .into_iter()
            .map(|(name, stats)| {
                let mut result = json!(stats);
                result["name"] = json!(name);
                result
            })
            .collect(),
    )
}

// The planner has already checked availability, including interrupted
// attempts. Keep that decision intact when building the daily shortlist.
pub fn overview(p: &Practice, puzzles: &[Puzzle], compact: bool) -> Value {
    let day = today();
    let mut queue: Vec<_> = puzzles.iter().collect();
    queue.sort_by_key(|x| {
        p.unfinished
            .get(&x.id)
            .map(|d| d.saturating_add(1))
            .or_else(|| p.cards.get(&x.id).map(|c| c.due))
            .unwrap_or(u64::MAX)
    });
    let mut counts: HashMap<String, u8> = HashMap::new();
    let mut ids = vec![];
    for x in &queue {
        if ids.len() >= 10 {
            break;
        }
        let c = counts.entry(x.theme.clone()).or_default();
        if *c < 3 {
            ids.push(x.id.clone());
            *c += 1
        }
    }
    if ids.len() < 10 {
        for x in &queue {
            if ids.len() >= 10 {
                break;
            }
            if !ids.contains(&x.id) {
                ids.push(x.id.clone())
            }
        }
    }
    // Mix in fresh examples of the same motifs, so memorizing a personal board is insufficient.
    let personal_themes: std::collections::HashSet<_> = puzzles
        .iter()
        .filter(|x| x.game.is_some())
        .map(|x| x.theme.as_str())
        .collect();
    let fresh: Vec<_> = queue
        .iter()
        .filter(|x| {
            x.game.is_none() && personal_themes.contains(x.theme.as_str()) && !ids.contains(&x.id)
        })
        .take(2)
        .map(|x| x.id.clone())
        .collect();
    for id in fresh {
        if ids.len() >= 10 {
            ids.pop();
        }
        ids.insert(ids.len().saturating_sub(1), id);
    }
    let week:Vec<_>=(0..7).rev().map(|i|{let d=day.saturating_sub(i);json!({"day":d,"total":p.days.get(&d).map_or(0,|s|s[0]),"clean":p.days.get(&d).map_or(0,|s|s[1])})}).collect();
    let totals = p
        .days
        .values()
        .fold([0, 0], |a, v| [a[0] + v[0], a[1] + v[1]]);
    let mut streak = 0;
    let mut d = if p.days.contains_key(&day) {
        day
    } else {
        day.saturating_sub(1)
    };
    while p.days.get(&d).is_some_and(|n| n[0] > 0) {
        streak += 1;
        if d == 0 {
            break;
        }
        d -= 1;
    }
    let daily_unique = p.rewarded.values().filter(|d| **d == day).count();
    let achievements = json!([
        {"id":"first","name":"First discovery","description":"Complete your first learning position","earned":p.xp>0},
        {"id":"explorer","name":"Pattern explorer","description":"Practice five different positions","earned":p.cards.len()>=5},
        {"id":"builder","name":"Memory builder","description":"Retrieve a pattern on a later day","earned":p.cards.values().any(|c|c.box_level>=2)},
        {"id":"streak","name":"Finding a rhythm","description":"Practice on three consecutive days","earned":streak>=3}
    ]);
    let mut result = json!({
        "queue":ids, "week":week, "streak":streak, "today":p.days.get(&day).copied().unwrap_or([0,0]),
        "total":totals[0], "clean":totals[1], "xp":p.xp, "today_xp":p.xp_days.get(&day).copied().unwrap_or(0),
        "daily_unique":daily_unique, "level":1+p.xp/150, "level_progress":p.xp%150, "achievements":achievements
    });
    if !compact {
        result["cards"] = json!(p.cards);
    }
    result
}
#[derive(Default, Deserialize)]
pub struct QueueRequest {
    #[serde(default)]
    compact: bool,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    focus: String,
}
pub async fn summary(
    State(app): State<Shared>,
    Query(req): Query<QueueRequest>,
) -> Result<Json<Value>, ApiError> {
    let personal: Vec<_> = app
        .data
        .lock()
        .unwrap()
        .puzzles
        .iter()
        .filter(|p| p.game.is_some())
        .cloned()
        .collect();
    let (rating, weaknesses) = {
        let l = app.learner.lock().unwrap();
        let weaknesses = l
            .themes
            .iter()
            .map(|(name, s)| {
                (
                    name.clone(),
                    (s.errors as f64) / (s.count as f64 + 5.0)
                        + (s.loss / (s.count.max(1) as f64) / 400.0).min(1.0),
                )
            })
            .collect();
        (l.practice_rating, weaknesses)
    };
    let p = app.practice.lock().unwrap().selection_snapshot();
    let out = tokio::task::spawn_blocking(move || {
        let pool_ready = app.puzzle_bank.ready();
        let bank = app.puzzle_bank.snapshot();
        let mut themes = BTreeMap::<&str, ThemeProgress>::new();
        let mut review_due = 0usize;
        let mut missed = Vec::new();
        let candidates = crate::puzzles::recommend(
            &bank,
            &personal,
            &crate::puzzles::Selection {
                practice: &p,
                weaknesses: &weaknesses,
                rating,
                review: req.mode == "review",
                focus: if req.focus.is_empty() {
                    "all"
                } else {
                    &req.focus
                },
            },
            |puzzle, card, available, due| {
                themes
                    .entry(&puzzle.theme)
                    .or_default()
                    .count(card, available);
                review_due += usize::from(due);
                let unfinished = p.unfinished.get(&puzzle.id).copied();
                if let Some(last) = unfinished.or_else(|| {
                    card.filter(|c| matches!(c.outcome.as_str(), "retry" | "assisted" | "revealed"))
                        .map(|c| c.last)
                }) {
                    missed.push((last, puzzle));
                }
            },
        );
        // Start with the oldest misses. Use at most five, even in a large
        // library, and preserve the existing daily XP cap on every retry.
        let mut out = overview(&p, &candidates, req.compact);
        out["missed_count"] = json!(missed.len());
        if missed.len() > 5 {
            missed.select_nth_unstable_by_key(5, |(last, puzzle)| (*last, &puzzle.id));
            missed.truncate(5);
        }
        missed.sort_unstable_by_key(|(last, puzzle)| (*last, &puzzle.id));
        out["missed"] = json!(missed.iter().map(|(_, p)| p).collect::<Vec<_>>());
        out["pool_size"] = json!(bank.len() + personal.len());
        out["pool_ready"] = json!(pool_ready);
        out["fresh_mode"] = json!(req.mode != "review");
        out["seen_count"] = json!(p.seen_positions.len());
        out["candidates"] = json!(candidates);
        out["weaknesses"] = json!(weaknesses);
        out["review_due"] = json!(review_due);
        out["due"] = json!(themes
            .iter()
            .filter(|(name, _)| req.focus.is_empty() || req.focus == "all" || **name == req.focus)
            .map(|(_, t)| t.due)
            .sum::<usize>());
        out["themes"] = theme_results(
            themes
                .into_iter()
                .map(|(name, stats)| (name.to_owned(), stats))
                .collect(),
        );
        out
    })
    .await
    .map_err(unavailable)?;
    Ok(Json(out))
}
#[derive(Deserialize)]
pub struct StartRequest {
    id: String,
    #[serde(default)]
    fresh: bool,
}
pub async fn start(
    State(app): State<Shared>,
    Json(req): Json<StartRequest>,
) -> Result<Json<Value>, ApiError> {
    let puzzle = app
        .data
        .lock()
        .unwrap()
        .puzzles
        .iter()
        .find(|p| p.id == req.id)
        .cloned()
        .or_else(|| {
            app.puzzle_bank
                .snapshot()
                .iter()
                .find(|p| p.id == req.id)
                .cloned()
        })
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Position not found"))?;
    let fresh = req.fresh;
    if fresh {
        let p = app.practice.lock().unwrap();
        if p.seen_positions.contains_key(&puzzle.position_key) || p.cards.contains_key(&puzzle.id) {
            return Err(error(
                StatusCode::CONFLICT,
                "This position was already explored. Choosing a fresh one.",
            ));
        }
    }
    let permit = app
        .compute
        .clone()
        .acquire_owned()
        .await
        .map_err(unavailable)?;
    let a = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let pos = position(&puzzle.fen)?;
        let mut engine = Engine::new()?;
        let plan = match crate::puzzles::verify(&mut engine, &puzzle) {
            Ok(plan) => plan,
            Err(reason)
                if reason.starts_with("This position") || reason.starts_with("The published") =>
            {
                let mut p = a.practice.lock().unwrap();
                p.excluded_positions.insert(puzzle.position_key.clone());
                p.save()?;
                return Err(format!("unsuitable:{reason}"));
            }
            Err(reason) => return Err(reason),
        };
        let best = plan.best;
        let target_turns = plan.line.len().div_ceil(2).min(5) as u8;
        let key = puzzle.position_key.clone();
        let session = format!("{:032x}", rand::random::<u128>());
        let drill = Drill {
            id: puzzle.id,
            fen: puzzle.fen,
            best,
            turns: 0,
            helped: false,
            failed: false,
            done: false,
            recorded: false,
            revision: 0,
            replies: VecDeque::new(),
            opened: std::time::Instant::now(),
            recall: None,
            reflected: false,
            target_turns: target_turns.max(1),
            choices: plan.choices,
        };
        let out = describe(&drill, &pos, &session);
        let mut p = a.practice.lock().unwrap();
        if fresh && (p.seen_positions.contains_key(&key) || p.cards.contains_key(&drill.id)) {
            return Err("seen:This position was already explored. Choosing a fresh one.".into());
        }
        if p.drills.len() >= 128 {
            // Prefer completed sessions. Cycling through a large batch should
            // never invalidate every open tab or erase the latest response.
            let oldest = p
                .drills
                .iter()
                .min_by_key(|(_, d)| (!d.done, d.opened))
                .map(|(id, _)| id.clone())
                .unwrap();
            p.drills.remove(&oldest);
        }
        p.seen_positions.insert(key, today());
        p.selection_nonce = p.selection_nonce.wrapping_add(1);
        p.drills.insert(session, drill);
        p.save()?;
        Ok::<_, String>(out)
    })
    .await
    .map_err(unavailable)?
    .map_err(|e| {
        if e.starts_with("seen:") {
            error(
                StatusCode::CONFLICT,
                "This position was already explored. Choosing a fresh one.",
            )
        } else if e.starts_with("unsuitable:") {
            error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "This position is being replaced with a clearer puzzle.",
            )
        } else {
            unavailable(e)
        }
    })?;
    Ok(Json(result))
}
fn describe(d: &Drill, pos: &Chess, session: &str) -> Value {
    // After the final move the old PV starts on a different board. The
    // learner's feedback and recall card are now the only relevant evidence.
    let best = (!d.done).then_some(&d.best);
    let objective = match best.and_then(|b| b.mate) {
        Some(1) => "Find checkmate",
        Some(n) if n > 0 => "Keep the mating attack",
        _ if d.done => "Practice complete",
        _ => "Find a strong continuation",
    };
    json!({
        "session":session, "revision":d.revision, "board":board(pos),
        "best":best.and_then(|b| b.pv.first()), "turns":d.turns,
        "target_turns":d.target_turns, "good_choices":d.choices, "complete":d.done,
        "objective":objective, "helped":d.helped,
        "evidence":best.map(|b| tactics::suggestion_facts(pos,b)).unwrap_or_default()
    })
}
// Search both sides of a move at equal depth. Preserve forced mates explicitly.
pub fn acceptable(best: &Evaluation, after: &Evaluation, pos: &Chess) -> bool {
    if pos.is_checkmate() {
        return true;
    }
    if best.mate == Some(1) {
        return false;
    }
    if best.mate.is_some_and(|n| n > 0) {
        return after.mate.is_some_and(|n| n < 0);
    }
    if after.mate.is_some_and(|n| n > 0) && best.mate.is_none() {
        return false;
    }
    (best.score + after.score).max(0) <= 60
}
// Daily predictions should make the learner compare plausible replies.
// Keep the searched move, then prefer checks, captures, threats and rescues
// over unrelated pawn pushes, without starting another engine search.
fn prediction_choices(pos: &Chess, best: &str) -> Vec<Value> {
    let us = pos.turn();
    let board = pos.board();
    let mut candidates = Vec::new();
    for m in pos.legal_moves() {
        let uci = shakmaty::uci::UciMove::from_standard(m).to_string();
        if uci == best
            || m.promotion()
                .is_some_and(|role| role != shakmaty::Role::Queen)
        {
            continue;
        }
        let mut after = pos.clone();
        after.play_unchecked(m);
        let b = after.board();
        let threatened =
            |board: &shakmaty::Board, sq| !board.attacks_to(sq, !us, board.occupied()).is_empty();
        let mut score = m.capture().map_or(0, crate::exchange::value);
        if after.is_check() {
            score += 250;
        }
        if m.is_promotion() {
            score += 800;
        }
        if !m.is_castle() {
            let value = crate::exchange::value(m.role());
            if threatened(b, m.to()) && b.attacks_to(m.to(), us, b.occupied()).is_empty() {
                score -= value;
            } else if threatened(board, m.from().unwrap()) && !threatened(b, m.to()) {
                score += value / 2;
            }
            let targets = b.attacks_from(m.to()) & b.by_color(!us);
            score += targets
                .into_iter()
                .map(|sq| crate::exchange::value(b.role_at(sq).unwrap()))
                .max()
                .unwrap_or_default()
                / 5;
        }
        candidates.push((score, uci));
    }
    candidates.sort_unstable_by(|a, b| b.cmp(a));
    let mut choices = std::iter::once(best)
        .chain(candidates.iter().map(|(_, u)| u.as_str()))
        .take(3)
        .map(|u| json!({"uci":u,"san":training::san(pos,u)}))
        .collect::<Vec<_>>();
    let shift = rand::random::<u8>() as usize % choices.len();
    choices.rotate_left(shift);
    choices
}

#[derive(Deserialize)]
pub struct MoveRequest {
    uci: String,
    revision: u32,
    request_id: String,
}
pub async fn play(
    State(app): State<Shared>,
    Path(session): Path<String>,
    Json(req): Json<MoveRequest>,
) -> Result<Json<Value>, ApiError> {
    if req.request_id.is_empty() || req.request_id.len() > 80 {
        return Err(bad("Invalid request identifier"));
    }
    let d = {
        let p = app.practice.lock().unwrap();
        let d = p.drills.get(&session).ok_or_else(|| {
            error(
                StatusCode::NOT_FOUND,
                "Practice session expired. Start this position again.",
            )
        })?;
        if let Some((_, out)) = d.replies.iter().find(|(key, _)| key == &req.request_id) {
            return Ok(Json(out.clone()));
        }
        if d.done || d.revision != req.revision {
            return Err(error(
                StatusCode::CONFLICT,
                "This position has changed. Reload it before moving.",
            ));
        }
        d.clone()
    };
    let pos = position(&d.fen).map_err(bad)?;
    let mut after = pos.clone();
    training::play(&mut after, &req.uci).map_err(bad)?;
    let permit = app
        .compute
        .clone()
        .acquire_owned()
        .await
        .map_err(unavailable)?;
    let a = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut e = Engine::new()?;
        let mut evaluation = training::eval(&mut e, &after, 16)?;
        let mut baseline = d.best.clone();
        if !acceptable(&baseline, &evaluation, &after)
            && (baseline.pv.first() == Some(&req.uci)
                || (baseline.score + evaluation.score).abs() < 180)
        {
            baseline = training::eval(&mut e, &pos, 19)?;
            evaluation = training::eval(&mut e, &after, 19)?;
        }
        let accepted = acceptable(&baseline, &evaluation, &after);
        let previous_revision = d.revision;
        let mut next = d;
        next.revision += 1;
        let mut reply = None;
        let mut reply_choices = vec![];
        let player_step = json!({
            "uci":req.uci, "san":training::san(&pos,&req.uci), "fen":fen(&after)
        });
        let explanation = training::describe(&pos, &req.uci, &baseline, &evaluation, 0, true);
        if accepted {
            if next.turns == 0 {
                next.recall = Some(crate::recall::build(&pos, &req.uci, &session)?);
            }
            next.turns += 1;
            next.done = next.turns >= next.target_turns || after.is_game_over();
            if !next.done {
                let u = evaluation
                    .pv
                    .first()
                    .ok_or("Engine returned no defensive move")?;
                if next.turns == 1 {
                    reply_choices = prediction_choices(&after, u);
                }
                let name = training::san(&after, u);
                training::play(&mut after, u)?;
                reply = Some(json!({"uci":u,"san":name,"fen":fen(&after)}));
            }
            next.done |= after.is_game_over();
            if !next.done {
                let options = crate::puzzles::analyze(&mut e, &after, 15)?;
                // Finish once the tactic is resolved, before drifting into routine or losing moves.
                next.done = !crate::puzzles::meaningful(&options, &after);
                if !next.done {
                    next.best = options[0].clone();
                }
            }
            next.fen = fen(&after);
        } else {
            // A changed engine recommendation must update the hint instead of trapping the user on it.
            next.failed |= next.best.pv.first() != Some(&req.uci);
            next.best = baseline.clone();
        }
        let current = if accepted { &after } else { &pos };
        let mut out = describe(&next, current, &session);
        out["accepted"] = json!(accepted);
        out["player_step"] = player_step;
        out["reply_step"] = json!(reply);
        out["reply_choices"] = json!(reply_choices);
        out["explanation"] = json!(explanation.explanation);
        out["feedback_evidence"] = json!(explanation.evidence);
        out["assessment"] = json!({
            "grade":explanation.grade, "loss":explanation.loss,
            "before":explanation.eval_before, "after":explanation.eval_after
        });
        if next.done {
            out["reflection"] = next.recall.as_ref().unwrap().question();
        }
        if !accepted {
            out["retry"] = retry(&after, &baseline, &evaluation);
        }
        let mut p = a.practice.lock().unwrap();
        let live = p.drills.get(&session).ok_or("Session expired")?;
        if let Some((_, prior)) = live.replies.iter().find(|(key, _)| key == &req.request_id) {
            return Ok(prior.clone());
        }
        if live.revision != previous_revision {
            return Err("Position changed while checking the move".into());
        }
        let first_miss = next.failed && !live.failed;
        next.helped |= live.helped;
        next.recorded |= live.recorded;
        out["clean"] = json!(!next.failed && !next.helped);
        if next.done && !next.recorded {
            let earned = p.finish(
                &next.id,
                if next.helped {
                    "assisted"
                } else if next.failed {
                    "retry"
                } else {
                    "clean"
                },
            );
            out["xp_earned"] = json!(earned);
            next.recorded = true;
        }
        next.replies.push_back((req.request_id, out.clone()));
        if next.replies.len() > 40 {
            next.replies.pop_front();
        }
        let keep_miss = first_miss && !next.recorded && !p.unfinished.contains_key(&next.id);
        if keep_miss {
            p.unfinished.insert(next.id.clone(), today());
        }
        let persist = next.done || keep_miss;
        p.drills.insert(session, next);
        if persist {
            p.save()?;
        }
        Ok::<_, String>(out)
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?;
    Ok(Json(result))
}
// Explain only the failed branch. Keep the solution out of the retry prompt.
fn retry(after: &Chess, best: &Evaluation, reply: &Evaluation) -> Value {
    if after.is_stalemate() {
        return json!({"text":"That leaves no move and no check. It’s stalemate."});
    }
    let Some(uci) = reply.pv.first() else {
        return json!({"text":"That leads to a draw. Look for a way to keep playing."});
    };
    let mut board = after.clone();
    let Ok(m) = training::play(&mut board, uci) else {
        return Value::Null;
    };
    let actor = tactics::name(m.role());
    let to = m.to();
    let text = if board.is_checkmate() {
        format!("The {actor} can checkmate you on {to}.")
    } else if best.mate == Some(1) {
        if after.is_check() && m.role() == shakmaty::Role::King {
            format!("The king can escape to {to}. Which move covers that exit?")
        } else if !after.is_check() {
            "That leaves the king out of check. Can you finish in one move?".into()
        } else if m.is_capture() {
            format!("The {actor} can take the checking piece on {to}.")
        } else {
            format!("The {actor} can block on {to}.")
        }
    } else if let Some(victim) = m.capture() {
        format!(
            "The {actor} can take your {}{}.",
            tactics::name(victim),
            if m.is_en_passant() {
                " en passant".to_string()
            } else {
                format!(" on {to}")
            }
        )
    } else if m.is_castle() {
        "Your opponent has time to castle. Look for a more forcing move.".into()
    } else if board.is_check() {
        format!("Moving the {actor} to {to} gives check. Can you prevent it?")
    } else if after.is_check() {
        format!("The {actor} can answer the check on {to}.")
    } else {
        format!("The {actor} can move to {to}. Look for a stronger continuation.")
    };
    json!({"text":text,"reply":tactics::continuation(after, std::slice::from_ref(uci),false).first()})
}

#[derive(Deserialize)]
pub struct ReflectionRequest {
    answer: String,
}
pub async fn reflect(
    State(app): State<Shared>,
    Path(session): Path<String>,
    Json(req): Json<ReflectionRequest>,
) -> Result<Json<Value>, ApiError> {
    let mut p = app.practice.lock().unwrap();
    let d = p
        .drills
        .get_mut(&session)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Practice session expired"))?;
    if !d.done {
        return Err(error(
            StatusCode::CONFLICT,
            "Complete the continuation first",
        ));
    }
    let card = d
        .recall
        .as_ref()
        .ok_or_else(|| bad("No recall question for this drill"))?;
    if !card.allows(&req.answer) {
        return Err(bad("Choose one of the listed answers"));
    }
    let correct = card.correct == req.answer;
    let response = json!({"correct":correct,"explanation":card.why,"answer":card.correct});
    let record = !d.reflected;
    d.reflected = true;
    let id = d.id.clone();
    if record {
        let card = p.cards.entry(id.clone()).or_default();
        if correct {
            card.recall_correct += 1
        } else {
            card.recall_wrong += 1;
            card.box_level = 0;
            card.due = today() + 1;
            p.unfinished.insert(id.clone(), today());
        }
        if correct && p.recall_rewarded.get(&id) != Some(&today()) {
            p.recall_rewarded.insert(id, today());
            p.xp += 5;
            *p.xp_days.entry(today()).or_default() += 5;
        }
        p.save().map_err(unavailable)?;
    }
    Ok(Json(response))
}
#[derive(Deserialize)]
pub struct HelpRequest {
    kind: String,
}
pub async fn help(
    State(app): State<Shared>,
    Path(session): Path<String>,
    Json(req): Json<HelpRequest>,
) -> Result<Json<Value>, ApiError> {
    if !["hint", "reveal"].contains(&req.kind.as_str()) {
        return Err(bad("Unknown help type"));
    }
    let mut p = app.practice.lock().unwrap();
    let d = p
        .drills
        .get_mut(&session)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Practice session expired"))?;
    if d.done {
        return Err(error(
            StatusCode::CONFLICT,
            "This puzzle is already complete",
        ));
    }
    d.helped = true;
    let id = d.id.clone();
    let record = req.kind == "reveal" && !d.recorded;
    if record {
        d.recorded = true;
    }
    let pos = position(&d.fen).map_err(bad)?;
    let best = d.best.pv.first().ok_or_else(|| bad("No moves available"))?;
    let out = json!({"best":best, "clue":crate::recall::clue(&pos,best).map_err(bad)?,
        "line":training::line(&pos,&d.best.pv),"evidence":tactics::suggestion_facts(&pos,&d.best)});
    if record {
        p.finish(&id, "revealed");
        p.save().map_err(unavailable)?;
    } else if !d.recorded && !p.unfinished.contains_key(&id) {
        p.unfinished.insert(id, today());
        p.save().map_err(unavailable)?;
    }
    Ok(Json(out))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn predictions_keep_the_best_reply_and_include_a_material_threat() {
        let pos = position("3r3k/6pp/8/8/8/3N4/P7/6K1 b - - 1 12").unwrap();
        let answers = prediction_choices(&pos, "h8g8");
        let moves: std::collections::HashSet<_> =
            answers.iter().map(|a| a["uci"].as_str().unwrap()).collect();
        assert_eq!(moves.len(), 3);
        assert!(moves.contains("h8g8") && moves.contains("d8d3"));
        for u in moves {
            training::play(&mut pos.clone(), u).unwrap();
        }
    }
    #[test]
    fn a_clean_retry_clears_the_miss_without_extra_xp_or_same_day_mastery() {
        let mut p = Practice::default();
        p.unfinished.insert("fork".into(), today());
        assert_eq!(p.finish("fork", "assisted"), 10);
        assert!(p.unfinished.is_empty());
        assert_eq!(p.finish("fork", "clean"), 0);
        assert_eq!(p.cards["fork"].outcome, "clean");
        assert_eq!(p.cards["fork"].box_level, 0);
        assert!(overview(&p, &[], true).get("cards").is_none());
        assert_eq!(overview(&p, &[], false)["cards"]["fork"]["attempts"], 2);
    }
    #[test]
    fn rewards_are_for_distinct_daily_retrievals() {
        let mut p = Practice::default();
        assert_eq!(p.award("fork", "clean", 100), 15);
        assert_eq!(p.award("fork", "clean", 100), 0);
        assert_eq!(p.award("fork", "assisted", 100), 0);
        assert_eq!(p.award("pin", "assisted", 100), 10);
        assert_eq!(p.award("fork", "clean", 101), 15);
        let saved: Practice = serde_json::from_str(&serde_json::to_string(&p).unwrap()).unwrap();
        assert_eq!(saved.xp, 40);
        assert_eq!(saved.xp_days[&100], 25);
    }
    #[test]
    fn schedule_requires_unaided_success() {
        let mut c = Card::default();
        c.record("clean", 100);
        assert_eq!(c.due, 101);
        c.record("clean", 101);
        assert_eq!(c.due, 104);
        c.record("clean", 101);
        assert_eq!(
            c.box_level, 2,
            "Repeating the same board immediately must not inflate spaced mastery"
        );
        c.record("revealed", 104);
        assert_eq!(c.box_level, 0);
        assert_eq!(c.clean, 3);
        assert_eq!(c.due, 105);
    }
    #[test]
    fn any_actual_mate_is_accepted_but_missing_mate_is_not() {
        let best = Evaluation {
            score: 9999,
            mate: Some(1),
            pv: vec![],
        };
        let quiet = position("7k/8/6K1/8/8/8/8/Q7 b - - 1 1").unwrap();
        let eval = Evaluation {
            score: -9997,
            mate: Some(-3),
            pv: vec![],
        };
        assert!(!acceptable(&best, &eval, &quiet));
        let mate = position("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1").unwrap();
        assert!(acceptable(&best, &eval, &mate));
    }
    #[test]
    fn centipawn_window_is_from_movers_perspective() {
        let b = Evaluation {
            score: 120,
            mate: None,
            pv: vec![],
        };
        let p = Chess::default();
        assert!(acceptable(
            &b,
            &Evaluation {
                score: -100,
                mate: None,
                pv: vec![]
            },
            &p
        ));
        assert!(!acceptable(
            &b,
            &Evaluation {
                score: 80,
                mate: None,
                pv: vec![]
            },
            &p
        ));
    }
}
