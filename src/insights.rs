//! Personal study suggestions from completed reviews. No engine jobs or solution
//! moves are needed on the overview page.
use crate::{
    bad, game_summary, position, practice, puzzles, training, unavailable, ApiError, Game, Review,
    ReviewMove, Shared,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use shakmaty::Position;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
pub struct Request {
    // Game Review already resolves UTC tags, partial dates and ties. Reuse its
    // order, retaining the original library indices for links back to the board.
    indices: Vec<usize>,
    limit: usize,
}

fn eligible(game: &Game, player: &str) -> bool {
    let player = game.player(player);
    !player.is_empty()
        && matches!(game.result.as_str(), "1-0" | "0-1" | "1/2-1/2")
        && (game.white.eq_ignore_ascii_case(player) ^ game.black.eq_ignore_ascii_case(player))
}

#[derive(Default, Serialize)]
struct Stats {
    games: usize,
    moves: usize,
    mistakes: usize,
    accuracy: Option<f64>,
}
impl Stats {
    fn add(&mut self, m: &ReviewMove) {
        self.moves += 1;
        self.mistakes += usize::from(matches!(m.grade.as_str(), "mistake" | "blunder"));
        let mean = self.accuracy.get_or_insert(0.);
        *mean += (training::move_accuracy(m) - *mean) / self.moves as f64;
    }
}

#[derive(Serialize)]
struct Decision {
    game: usize,
    ply: usize,
    before: String,
    id: String,
    prompt: Option<Prompt>,
    recall: bool,
    due_in: Option<i64>,
    #[serde(skip)]
    impact: f64,
}

#[derive(Serialize)]
struct Prompt {
    text: String,
    squares: Vec<String>,
}

// Describe only what is visible before the decision. Geometric attacks alone
// would let pinned pieces or kings claim captures they cannot make.
fn prompt(p: &shakmaty::Chess) -> Option<Prompt> {
    use crate::{exchange::value, tactics::name};
    if p.is_check() {
        let forced_king = p
            .legal_moves()
            .iter()
            .all(|m| m.role() == shakmaty::Role::King);
        return Some(Prompt {
            text: if forced_king {
                "Your king has to move. Which escape keeps it safe next turn?".into()
            } else {
                "You’re in check. Which reply gives your opponent the least freedom?".into()
            },
            squares: p.checkers().into_iter().map(|s| s.to_string()).collect(),
        });
    }
    let enemy = p.clone().swap_turn().ok()?;
    let capture = enemy
        .legal_moves()
        .into_iter()
        .filter(|m| {
            m.capture()
                .is_some_and(|victim| value(victim) > value(m.role()) && value(victim) >= 320)
        })
        .max_by_key(|m| value(m.capture().unwrap()) - value(m.role()))?;
    let victim = name(capture.capture()?);
    let actor = name(capture.role());
    Some(Prompt {
        text: format!("Their {actor} attacks your {victim}. Do you need to move it right away?"),
        squares: vec![capture.from()?.to_string(), capture.to().to_string()],
    })
}

fn phase(m: &ReviewMove) -> usize {
    if game_summary::endgame(&m.before) {
        2
    } else if m.ply < 20 {
        0
    } else {
        1
    }
}

fn candidate(m: &ReviewMove) -> Option<(bool, f64)> {
    if !m.player || m.best.is_empty() {
        return None;
    }
    let sign = if m.before.split_whitespace().nth(1) == Some("w") {
        1
    } else {
        -1
    };
    let before = m.eval_before * sign;
    let after = m.eval_after * sign;
    // Give priority to errors that changed a playable result. Don't turn
    // a change from +12 to +9 or a desperate defence at -9 into a lesson.
    let swing = (before as f64 / 350.).tanh() - (after as f64 / 350.).tanh();
    if m.best != m.uci
        && m.loss > (if m.ply < 12 { 150 } else { 80 })
        && before >= -150
        && swing >= 0.12
    {
        return Some((
            false,
            swing
                + if m.best_mate > Some(0) || m.mate > Some(0) {
                    0.5
                } else {
                    0.
                },
        ));
    }
    // Mix in successful tactics, especially finishes. Avoid routine opening
    // trades and quiet book moves even in games with no big errors.
    if m.best == m.uci
        && m.loss <= 35
        && before >= -150
        && (m.san.ends_with('#')
            || m.ply >= 8 && (m.san.ends_with('+') || m.san.contains('x') && m.ply >= 20))
    {
        return Some((
            true,
            if m.san.ends_with('#') {
                3.
            } else if m.san.ends_with('+') {
                2.
            } else {
                1.
            },
        ));
    }
    None
}

#[derive(Default, Serialize)]
struct Phase {
    #[serde(flatten)]
    stats: Stats,
    examples: Vec<Decision>,
}
#[derive(Default, Serialize)]
pub struct Report {
    sample: Stats,
    previous: Option<Stats>,
    phases: [Phase; 3],
    focus: Option<usize>,
}

fn summarize(indices: &[usize], reviews: &HashMap<usize, Review>, limit: usize) -> Report {
    let mut report = Report::default();
    let mut previous = Stats::default();
    for &game in indices {
        let Some(r) = reviews.get(&game) else {
            continue;
        };
        let mut mine = r.moves.iter().filter(|m| m.player).peekable();
        if mine.peek().is_none() {
            continue;
        }
        if report.sample.games == limit {
            previous.games += 1;
            for m in mine {
                previous.add(m);
            }
            if previous.games == limit {
                report.previous = Some(previous);
                break;
            }
            continue;
        }
        report.sample.games += 1;
        let mut seen = [false; 3];
        for m in mine {
            report.sample.add(m);
            let i = phase(m);
            let part = &mut report.phases[i];
            part.stats.add(m);
            if !seen[i] {
                part.stats.games += 1;
                seen[i] = true;
            }
            if let Some((recall, impact)) = candidate(m) {
                part.examples.push(Decision {
                    game,
                    ply: m.ply,
                    before: m.before.clone(),
                    id: puzzles::position_key(&m.before),
                    prompt: None,
                    recall,
                    impact,
                    due_in: None,
                });
            }
        }
    }
    report
}

fn priority(d: &Decision) -> (bool, bool, bool) {
    (
        d.due_in.is_some_and(|days| days > 0),
        d.due_in.is_none(),
        d.recall,
    )
}

impl Report {
    fn rank(&mut self) {
        let mut seen = HashSet::new();
        for part in &mut self.phases {
            part.examples.sort_by(|a, b| {
                priority(a)
                    .cmp(&priority(b))
                    .then_with(|| b.impact.total_cmp(&a.impact))
            });
            // Spread the first picks across opponents/games, then fill spare
            // places with other positions from a small personal library.
            let mut games = HashSet::new();
            let mut extras = Vec::new();
            let mut picks = Vec::new();
            for mut d in part.examples.drain(..) {
                if !seen.insert(d.id.clone()) {
                    continue;
                }
                let Ok(board) = position(&d.before) else {
                    continue;
                };
                if board.legal_moves().len() < 2 {
                    continue;
                }
                if games.contains(&d.game) && extras.len() == 4 {
                    continue;
                }
                d.prompt = prompt(&board);
                if games.insert(d.game) {
                    picks.push(d);
                } else {
                    extras.push(d);
                }
                if picks.len() == 4 {
                    break;
                }
            }
            picks.extend(extras);
            picks.sort_by_key(priority);
            picks.truncate(4);
            part.examples = picks;
        }
        // Temper the error rate for small samples. A single late endgame
        // slip shouldn't outweigh a pattern of errors in the middlegame.
        let score = |i: usize| {
            let s = &self.phases[i].stats;
            s.mistakes as f64 / (s.moves as f64 + 12.)
        };
        self.focus = (0..3)
            .filter(|&i| !self.phases[i].examples.is_empty())
            .min_by(|&a, &b| {
                priority(&self.phases[a].examples[0])
                    .cmp(&priority(&self.phases[b].examples[0]))
                    .then_with(|| score(b).total_cmp(&score(a)))
            });
    }
}

pub async fn report(
    State(app): State<Shared>,
    Json(req): Json<Request>,
) -> Result<Json<Report>, ApiError> {
    if !matches!(req.limit, 5 | 10 | 25) || req.indices.len() > 60 {
        return Err(bad("Choose 5, 10 or 25 recent games."));
    }
    let mut seen = HashSet::new();
    let indices: Vec<_> = {
        let data = app.data.lock().unwrap();
        req.indices
            .into_iter()
            .filter(|&i| {
                seen.insert(i) && data.games.get(i).is_some_and(|g| eligible(g, &data.player))
            })
            .collect()
    };
    let mut report = summarize(&indices, &app.reviews.lock().unwrap(), req.limit);
    let today = practice::today() as i64;
    {
        let progress = app.practice.lock().unwrap();
        for d in report.phases.iter_mut().flat_map(|p| &mut p.examples) {
            d.due_in = progress.decisions.get(&d.id).map(|c| c.due as i64 - today);
        }
    }
    report.rank();
    Ok(Json(report))
}

#[derive(Deserialize)]
pub struct Attempt {
    game: usize,
    ply: usize,
    id: String,
    clean: bool,
}

pub async fn record(
    State(app): State<Shared>,
    Json(req): Json<Attempt>,
) -> Result<Json<u64>, ApiError> {
    let eligible_game = {
        let data = app.data.lock().unwrap();
        data.games
            .get(req.game)
            .is_some_and(|g| eligible(g, &data.player))
    };
    if !eligible_game
        || !app
            .reviews
            .lock()
            .unwrap()
            .get(&req.game)
            .and_then(|r| r.moves.get(req.ply))
            .is_some_and(|m| {
                m.ply == req.ply
                    && candidate(m).is_some()
                    && puzzles::position_key(&m.before) == req.id
            })
    {
        return Err(bad("This game has changed. Refresh the position."));
    }
    let mut progress = app.practice.lock().unwrap();
    let day = practice::today();
    let old = progress.decisions.get(&req.id).cloned();
    if let Some(card) = &old {
        if card.last == day {
            return Ok(Json(card.due));
        }
    }
    let mut next = old.clone().unwrap_or_default();
    next.record(if req.clean { "clean" } else { "helped" }, day);
    let due = next.due;
    progress.decisions.insert(req.id.clone(), next);
    if let Err(e) = progress.save() {
        if let Some(card) = old {
            progress.decisions.insert(req.id, card);
        } else {
            progress.decisions.remove(&req.id);
        }
        return Err(unavailable(e));
    }
    Ok(Json(due))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::Evaluation;
    fn fixture() -> Review {
        let a = Evaluation {
            score: 50,
            mate: None,
            pv: vec!["d2d4".into()],
        };
        let b = Evaluation {
            score: 350,
            mate: None,
            pv: vec!["e7e5".into()],
        };
        let m = training::describe(&Default::default(), "f2f3", &a, &b, 0, true);
        let reply = training::describe(&position(&m.after).unwrap(), "e7e5", &b, &a, 1, false);
        Review {
            moves: vec![m, reply],
            accuracy: 0.,
            mistakes: 0,
            blunders: 1,
            depth: 10,
            analysis_version: 2,
        }
    }
    #[test]
    fn stats_skip_opponent_and_missing_reviews_and_compare_equal_windows() {
        let current = fixture();
        let mut old = current.clone();
        old.moves[0].loss = 0;
        old.moves[0].grade = "best".into();
        let reviews = HashMap::from([
            (1, current.clone()),
            (2, current),
            (3, old.clone()),
            (4, old),
        ]);
        let mut report = summarize(&[20, 2, 1, 3], &reviews, 2);
        report.rank();
        assert_eq!(
            (
                report.sample.games,
                report.sample.moves,
                report.sample.mistakes
            ),
            (2, 2, 2)
        );
        assert!(report.previous.is_none());
        assert_eq!(report.phases[0].examples.len(), 1);
        assert_eq!(report.phases[0].examples[0].game, 2);
        assert_eq!(report.focus, Some(0));
        assert!(report.phases[1].stats.accuracy.is_none());
        let full = summarize(&[1, 2, 3, 4], &reviews, 2);
        assert_eq!(full.previous.unwrap().accuracy, Some(100.));
        assert!(full.sample.accuracy.unwrap() < 30.);
    }

    #[test]
    fn choices_respect_black_evaluation_and_filter_already_decided_games() {
        let mut m = fixture().moves.remove(1);
        m.player = true;
        m.loss = 450;
        m.best = "d7d5".into();
        m.eval_before = 0;
        m.eval_after = 450;
        assert!(candidate(&m).is_some());
        m.eval_before = 300;
        m.eval_after = 750;
        assert!(candidate(&m).is_none());
        m.eval_before = -1450;
        m.eval_after = -1000;
        assert!(candidate(&m).is_none());
    }

    #[test]
    fn successful_finishes_and_scheduled_decisions_have_distinct_roles() {
        let mut game = fixture();
        let mut end = game.moves[0].clone();
        end.ply = 50;
        end.before = "7k/5K2/8/8/8/8/4Q3/8 w - - 0 26".into();
        end.uci = "e2h5".into();
        end.best = end.uci.clone();
        end.san = "Qh5#".into();
        end.loss = 0;
        end.grade = "best".into();
        assert_eq!(phase(&end), 2);
        assert!(candidate(&end).unwrap().0);
        game.moves.push(end);
        let mut report = summarize(&[0], &HashMap::from([(0, game)]), 5);
        report.rank();
        assert_eq!(report.focus, Some(0));
        report.phases[0].examples[0].due_in = Some(1);
        report.rank();
        assert_eq!(report.focus, Some(2));
        report.phases[0].examples[0].due_in = Some(0);
        report.rank();
        assert_eq!(report.focus, Some(0));
    }

    #[test]
    fn prompts_start_with_real_threats_without_giving_the_move_away() {
        let mut p = shakmaty::Chess::default();
        for u in ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6"] {
            training::play(&mut p, u).unwrap();
        }
        let cue = prompt(&p).unwrap();
        assert_eq!(cue.squares, ["f6", "h5"]);
        assert!(cue.text.contains("knight attacks your queen"));
        let pinned = position("4k3/4n3/8/3Q4/8/8/8/K3R3 w - - 0 1").unwrap();
        assert!(prompt(&pinned).is_none());
    }

    #[test]
    fn only_finished_personal_games_are_in_scope() {
        let mut g = Game {
            white: "Tester".into(),
            black: "Opponent".into(),
            result: "*".into(),
            ..Default::default()
        };
        assert!(!eligible(&g, "Tester"));
        g.result = "1/2-1/2".into();
        assert!(eligible(&g, "tester"));
        assert!(!eligible(&g, "Spectator"));
        g.black = "tester".into();
        assert!(!eligible(&g, "Tester"));
    }
}
