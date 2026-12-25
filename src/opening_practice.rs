//! Rehearse a specific plan. Recall is tracked separately for each side.
//! Playing a different move is a departure from the line, not an engine grade.
use crate::{
    bad, board,
    practice::{self, Card},
    training, unavailable, ApiError, Game, Shared,
};
use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use shakmaty::{san::SanPlus, Chess, Position, Square};
use std::collections::BTreeMap;

#[path = "opening_lessons.rs"]
mod lessons;
use lessons::LESSONS;

struct Lesson {
    id: &'static str,
    name: &'static str,
    plan: &'static str,
    anchor: usize,
    cues: &'static [lessons::Cue],
}

impl Lesson {
    fn key(&self, side: Side) -> String {
        format!("{}-{}", self.id, side.offset())
    }

    fn reached(&self, game: &Game) -> bool {
        game.moves.len() >= self.anchor
            && game
                .moves
                .iter()
                .zip(&self.cues[..self.anchor])
                .all(|(played, (expected, _, _))| played == expected)
    }
}

fn find(id: &str) -> Result<&'static Lesson, ApiError> {
    LESSONS
        .iter()
        .find(|l| l.id == id)
        .ok_or_else(|| bad("Unknown opening lesson"))
}

/// Only compare the game up to its first departure. Later moves may have
/// the same notation but belong to a completely different position.
pub fn review_line(game: &Game, player: &str) -> Option<Value> {
    let side = Side::player(game, player)?;
    let (line, matched) = LESSONS
        .iter()
        .filter(|line| line.reached(game))
        .map(|line| {
            let count = game
                .moves
                .iter()
                .zip(line.cues)
                .take_while(|(played, (expected, _, _))| played == expected)
                .count();
            (line, count)
        })
        .max_by_key(|(line, count)| (*count, line.anchor))?;
    let departure = (matched < line.cues.len() && matched < game.moves.len()).then_some(matched);
    Some(json!({"id":line.id,"name":line.name,"side":side,"departure":departure}))
}

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Side {
    White,
    Black,
}
impl Side {
    fn offset(self) -> usize {
        usize::from(self == Side::Black)
    }
    fn player(game: &Game, player: &str) -> Option<Self> {
        let player = game.player(player);
        match (
            game.white.eq_ignore_ascii_case(player),
            game.black.eq_ignore_ascii_case(player),
        ) {
            (true, false) => Some(Self::White),
            (false, true) => Some(Self::Black),
            _ => None,
        }
    }
}

#[derive(Default, Clone, Deserialize, Serialize)]
pub struct Progress {
    card: Card,
    missed: Vec<usize>,
    last_id: String,
}

impl Progress {
    fn status(&self, day: u64) -> Value {
        json!({"tests":self.card.attempts, "perfect":self.card.clean, "missed": self.missed,
            "due_in":self.card.due.saturating_sub(day)})
    }
}

#[derive(Default, Clone, Copy, Serialize)]
struct Results {
    wins: u32,
    draws: u32,
    losses: u32,
}
impl Results {
    fn record(&mut self, side: Side, result: &str) {
        match (result, side) {
            ("1-0", Side::White) | ("0-1", Side::Black) => self.wins += 1,
            ("0-1", Side::White) | ("1-0", Side::Black) => self.losses += 1,
            ("1/2-1/2", _) => self.draws += 1,
            _ => (),
        }
    }
    fn priority(self, progress: Option<&Progress>, day: u64) -> (u8, u64, u32) {
        // Due lines come first. Prefer often-played starts with more losses
        // over one-off results, and give a completed test time to settle.
        let history = self.wins + self.draws + 3 * self.losses;
        match progress {
            Some(p) if p.card.due <= day => (3, day - p.card.due, history),
            None => (2, 0, history),
            Some(p) => (1, u64::MAX - p.card.due, history),
        }
    }
}

fn results(games: &[Game], player: &str) -> Vec<[Results; 2]> {
    let mut totals = vec![[Results::default(); 2]; LESSONS.len()];
    for game in games {
        let Some(side) = Side::player(game, player) else {
            continue;
        };
        for (i, l) in LESSONS.iter().enumerate() {
            if l.reached(game) {
                totals[i][side.offset()].record(side, &game.result);
            }
        }
    }
    totals
}

pub async fn catalogue(State(app): State<Shared>) -> Json<Value> {
    let day = practice::today();
    let totals = {
        let data = app.data.lock().unwrap();
        results(&data.games, &data.player)
    };
    let progress = app.practice.lock().unwrap().openings.clone();
    let mut choices = Vec::new();
    for (line, stats) in LESSONS.iter().zip(totals) {
        for side in [Side::White, Side::Black] {
            let record = stats[side.offset()];
            let saved = progress.get(&line.key(side));
            choices.push((
                record.priority(saved, day),
                json!({
                    "id":line.id,"name":line.name,"plan":line.plan,"side":side,
                    "anchor":line.anchor, "record":record,"progress":saved.map(|p|p.status(day))
                }),
            ));
        }
    }
    choices.sort_by_key(|(priority, _)| std::cmp::Reverse(*priority));
    Json(json!(choices
        .into_iter()
        .map(|(_, entry)| entry)
        .collect::<Vec<_>>()))
}

// Only count moves the learner actually played at this exact point in the
// move order. Preserve alternatives even when there is no published name.
fn choices(line: &Lesson, games: &[Game], player: &str) -> Vec<BTreeMap<String, u32>> {
    let mut counts = vec![BTreeMap::new(); line.cues.len()];
    for game in games {
        let Some(side) = Side::player(game, player) else {
            continue;
        };
        for (ply, (played, (expected, _, _))) in game.moves.iter().zip(line.cues).enumerate() {
            if ply % 2 == side.offset() {
                *counts[ply].entry(played.clone()).or_default() += 1;
            }
            if played != expected {
                break;
            }
        }
    }
    counts
}

// A teaching arrow is a relationship on the resulting board, not an
// additional move in the line. Reject stale endpoints if a line changes.
fn diagram(pos: &Chess, targets: &str) -> Result<Vec<crate::tactics::Arrow>, String> {
    let board = pos.board();
    let mut arrows = vec![];
    for pair in targets.split_whitespace() {
        let (from, to) = pair.split_at(2);
        let a: Square = from.parse().map_err(|_| "Invalid source")?;
        let b: Square = to.parse().map_err(|_| "Invalid target")?;
        if board.color_at(a) != Some(!pos.turn()) || !board.attacks_from(a).contains(b) {
            return Err(format!("Invalid opening diagram {pair}"));
        }
        let kind = match board.color_at(b) {
            None => "control",
            Some(color) if color != pos.turn() => "support",
            Some(_) => {
                let mut attacker = pos
                    .clone()
                    .swap_turn()
                    .map_err(|_| "Invalid attacking side")?;
                training::play(&mut attacker, pair)?;
                "pressure"
            }
        };
        arrows.push(crate::tactics::Arrow {
            from: from.into(),
            to: to.into(),
            kind: kind.into(),
        });
    }
    Ok(arrows)
}

fn prepare(line: &Lesson, history: Vec<BTreeMap<String, u32>>) -> Result<Value, String> {
    let mut pos = Chess::default();
    let mut steps = Vec::new();
    for ((uci, cue, targets), counts) in line.cues.iter().zip(history) {
        let common=counts.iter().max_by_key(|(_,n)|**n).map(|(u,n)|
            json!({"san":training::san(&pos,u),"count":n,"total":counts.values().sum::<u32>()}));
        let before = pos.clone();
        let played = training::play(&mut pos, uci)?;
        let san = SanPlus::from_move(before, played).to_string();
        let arrows = diagram(&pos, targets)?;
        steps.push(json!({"uci":uci,"san":san,"cue":cue,"common":common,"after":board(&pos),"arrows":arrows}));
    }
    Ok(json!({"start":board(&Chess::default()),"steps":steps}))
}

pub async fn lesson(
    State(app): State<Shared>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let line = find(&id)?;
    let history = {
        let data = app.data.lock().unwrap();
        choices(line, &data.games, &data.player)
    };
    prepare(line, history).map(Json).map_err(unavailable)
}

#[derive(Deserialize)]
pub struct TestResult {
    side: Side,
    attempt_id: String,
    missed: Vec<usize>,
}

fn score(
    line: &Lesson,
    test: TestResult,
    current: &Progress,
    day: u64,
) -> Result<Progress, String> {
    if test.attempt_id.is_empty()
        || test.attempt_id.len() > 64
        || test.missed.len() > line.cues.len() / 2
        || test
            .missed
            .iter()
            .any(|p| *p >= line.cues.len() || p % 2 != test.side.offset())
        || !test.missed.windows(2).all(|w| w[0] < w[1])
    {
        return Err("Invalid opening recall result".into());
    }
    let mut result = current.clone();
    if result.last_id != test.attempt_id {
        result.card.record(
            if test.missed.is_empty() {
                "clean"
            } else {
                "helped"
            },
            day,
        );
        result.last_id = test.attempt_id;
        result.missed = test.missed;
    }
    Ok(result)
}

pub async fn record(
    State(app): State<Shared>,
    Path(id): Path<String>,
    Json(test): Json<TestResult>,
) -> Result<Json<Value>, ApiError> {
    let line = find(&id)?;
    let day = practice::today();
    let key = line.key(test.side);
    let mut p = app.practice.lock().unwrap();
    let old = p.openings.get(&key).cloned();
    let next = score(
        line,
        test,
        old.as_ref().unwrap_or(&Progress::default()),
        day,
    )
    .map_err(bad)?;
    if old.as_ref().is_some_and(|x| x.last_id == next.last_id) {
        return Ok(Json(next.status(day)));
    }
    p.openings.insert(key.clone(), next.clone());
    if let Err(e) = p.save() {
        if let Some(value) = old {
            p.openings.insert(key, value);
        } else {
            p.openings.remove(&key);
        }
        return Err(unavailable(e));
    }
    Ok(Json(next.status(day)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_model_lines_are_legal_and_each_decision_has_a_cue() {
        let mut ids = std::collections::HashSet::new();
        for line in LESSONS {
            assert!(ids.insert(line.id));
            assert!(line.anchor <= line.cues.len());
            let value = prepare(line, choices(line, &[], "")).unwrap();
            let steps = value["steps"].as_array().unwrap();
            assert_eq!(steps.len(), 10);
            for (i, step) in steps.iter().enumerate() {
                let before = if i == 0 {
                    &value["start"]
                } else {
                    &steps[i - 1]["after"]
                };
                assert!(before["legal"].as_array().unwrap().contains(&step["uci"]));
                assert!(step["cue"].as_str().unwrap().len() > 10);
                assert!(step["after"]["outcome"].is_null());
            }
        }
    }
    #[test]
    fn a_blocking_pawn_prevents_a_false_queen_attack() {
        let line = find("french").unwrap();
        let mut p = Chess::default();
        for (uci, _, _) in line.cues {
            training::play(&mut p, uci).unwrap();
        }
        assert!(diagram(&p, "b6d4").is_err());
        let arrows = diagram(&p, "b6c5 b6b2").unwrap();
        assert_eq!(arrows[0].kind, "support");
        assert_eq!(arrows[1].kind, "pressure");
    }

    #[test]
    fn stats_use_actual_player_side_and_prefix() {
        let game = |white: &str, black: &str, result: &str, moves: &str| Game {
            white: white.into(),
            black: black.into(),
            result: result.into(),
            moves: moves.split_whitespace().map(str::to_owned).collect(),
            ..Game::default()
        };
        let games = [
            game("Me", "Bot", "1-0", "e2e4 c7c5 b1c3"),
            game("Bot", "Me", "1-0", "e2e4 c7c5 g1f3 d7d6"),
            game("Bot", "Me", "*", "e2e4 c7c5"),
            game("A", "B", "1-0", "e2e4 c7c5 g1f3"),
            game("Me", "Bot", "0-1", "e2e4 e7e5 g1f3"),
        ];
        let (i, l) = LESSONS
            .iter()
            .enumerate()
            .find(|(_, l)| l.id == "sicilian")
            .unwrap();
        let stats = results(&games, "me")[i];
        assert_eq!((stats[0].wins, stats[0].losses, stats[1].losses), (1, 0, 1));
        let moves = choices(l, &games, "Me");
        assert_eq!(moves[2].len(), 1);
        assert_eq!(moves[2]["b1c3"], 1);
        assert_eq!(moves[3]["d7d6"], 1);
        assert!(stats[1].priority(None, 2) > stats[0].priority(None, 2));
        let line = review_line(&games[0], "me").unwrap();
        assert_eq!(line["side"], "white");
        assert_eq!(line["id"], "sicilian");
        assert_eq!(line["departure"], 2);
        assert!(review_line(&games[1], "me").unwrap()["departure"].is_null());
        assert!(review_line(&games[3], "me").is_none());
        assert!(review_line(&games[4], "me").is_none());
    }
    #[test]
    fn recall_is_per_side_and_repeated_saves_do_not_advance_it() {
        let l = &LESSONS[0];
        let test = |id: &str, missed: Vec<usize>| TestResult {
            side: Side::Black,
            attempt_id: id.to_owned(),
            missed,
        };
        let p = score(l, test("one", vec![3]), &Progress::default(), 10).unwrap();
        let p = score(l, test("one", vec![3]), &p, 10).unwrap();
        assert_eq!(p.card.attempts, 1);
        assert_eq!(p.missed, vec![3]);
        for bad in [vec![0], vec![11], vec![1, 1], vec![7, 3]] {
            assert!(score(l, test("two", bad), &p, 10).is_err());
        }
        let p = score(l, test("two", vec![]), &p, 11).unwrap();
        let p = score(l, test("three", vec![]), &p, 12).unwrap();
        assert_eq!(p.card.due, 15);
        assert!(p.missed.is_empty());
        let r = Results::default();
        assert!(r.priority(Some(&p), 15) > r.priority(None, 15));
        assert!(r.priority(Some(&p), 14) < r.priority(None, 14));
    }
}
