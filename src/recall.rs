//! A single question about the learner's first successful decision. Alternatives
//! come from the same board, and only one can satisfy the tested relationship.
use crate::{tactics, training};
use serde_json::{json, Value};
use shakmaty::{Chess, Position, Role, Square};

#[derive(Clone)]
pub struct Recall {
    prompt: String,
    options: Vec<String>,
    pub correct: String,
    pub why: String,
}

impl Recall {
    pub fn question(&self) -> Value {
        json!({"question": self.prompt, "options": self.options})
    }
    pub fn allows(&self, answer: &str) -> bool {
        self.options.iter().any(|s| s == answer)
    }
}

fn piece(pos: &Chess, sq: Square) -> String {
    format!(
        "{} on {sq}",
        tactics::name(pos.board().role_at(sq).unwrap())
    )
}

/// Give the learner a concrete question on the untouched board. Only point
/// at pieces already present, never at the square that solves the puzzle.
pub fn clue(before: &Chess, uci: &str) -> Result<Value, String> {
    let mut after = before.clone();
    let m = training::play(&mut after, uci)?;
    let us = before.turn();
    let actor = tactics::name(m.role());
    let board = after.board();
    let king = board.king_of(!us).unwrap();
    let to = if m.is_castle() {
        board.king_of(us).unwrap()
    } else {
        m.to()
    };
    let ask = |text: String, squares: &[Square]| {
        json!({"text":text, "squares":squares.iter().filter(|&&s|s != to && before.board().occupied().contains(s))
            .map(ToString::to_string).collect::<Vec<_>>()})
    };
    if m.is_promotion() {
        return Ok(ask(
            "Your pawn is one step from promotion. Which piece will you need?".into(),
            &[],
        ));
    }
    if after.is_checkmate() {
        let guards = board.attacks_to(to, us, board.occupied());
        if to.distance(king) == 1 && after.checkers().contains(to) {
            if let Some(guard) = guards.first() {
                let helper = tactics::name(board.role_at(guard).unwrap());
                return Ok(ask(format!("Your {helper} can protect your {actor}. Can you give mate next to their king?"), &[king, guard]));
            }
        }
        return Ok(ask(
            format!(
                "Trace the king’s escape squares. Which {actor} move leaves no answer to check?"
            ),
            &[king],
        ));
    }
    if before.is_check() {
        let checkers: Vec<_> = before.checkers().into_iter().collect();
        return Ok(ask(
            if after.is_check() {
                "Can you get out of check and give one back?".into()
            } else if m.role() == Role::King {
                "Which escape keeps your king safe on the next move too?".into()
            } else {
                format!("How can your {actor} stop the check?")
            },
            &checkers,
        ));
    }
    if !m.is_castle() && m.role() != Role::King {
        let targets = tactics::actionable_targets(&after, to, us);
        let mut pieces: Vec<_> = targets
            .into_iter()
            .filter(|&s| !matches!(board.role_at(s), Some(Role::King | Role::Pawn)))
            .collect();
        pieces
            .sort_by_key(|&s| std::cmp::Reverse(crate::exchange::value(board.role_at(s).unwrap())));
        if let Some(&target) = pieces.first() {
            let victim = tactics::name(board.role_at(target).unwrap());
            if targets.contains(king) {
                return Ok(ask(
                    format!(
                        "Can your {actor} give check and attack the {victim} at the same time?"
                    ),
                    &[king, target],
                ));
            }
            if let Some(&other) = pieces.get(1) {
                return Ok(ask(
                    format!("Where can your {actor} attack both of these pieces?"),
                    &[target, other],
                ));
            }
        }
    }
    if after.is_check() {
        if !after.checkers().contains(to) && !m.is_castle() {
            return Ok(ask(
                format!("Which line to the king opens when your {actor} moves?"),
                &[king, after.checkers().first().unwrap()],
            ));
        }
        let text = if after.legal_moves().len() == 1 {
            format!("Which {actor} check gives the opponent just one reply?")
        } else {
            format!("Consider checks with your {actor}. Where can the king go next?")
        };
        return Ok(ask(text, &[king]));
    }
    if m.is_capture() {
        let replies = crate::exchange::recaptures(&after, to);
        if let Some(reply) = replies.first() {
            return Ok(ask(
                format!("If your {actor} captures, which piece can take it back?"),
                &[reply.from().unwrap()],
            ));
        }
        return Ok(ask(
            format!("What can your {actor} take without an immediate recapture?"),
            &[],
        ));
    }
    if let Ok(enemy) = before.clone().swap_turn() {
        if let Some(attacker) = crate::exchange::recaptures(&enemy, m.from().unwrap()).first() {
            return Ok(ask(
                format!("Your {actor} is under attack. Which move puts it to better use?"),
                &[attacker.from().unwrap()],
            ));
        }
    }
    Ok(ask(
        format!("Try a quiet {actor} move. What changes for your opponent’s next turn?"),
        &[],
    ))
}

pub fn build(before: &Chess, uci: &str, session: &str) -> Result<Recall, String> {
    let mut after = before.clone();
    let m = training::play(&mut after, uci)?;
    let us = before.turn();
    let b = after.board();
    let to = if m.is_castle() {
        b.king_of(us).unwrap()
    } else {
        m.to()
    };
    let actor = piece(&after, to);
    let make = |prompt: String, correct: String, wrong: Vec<String>, why: String| {
        let mut options = vec![correct.clone()];
        options.extend(wrong.into_iter().take(2));
        let shift = training::hash_u64(&(session, uci)) as usize % options.len();
        options.rotate_left(shift);
        Recall {
            prompt,
            options,
            correct,
            why,
        }
    };
    let king = b.king_of(!us).unwrap();
    let guards = b.attacks_to(to, us, b.occupied());
    if after.is_checkmate()
        && after.checkers().contains(to)
        && to.distance(king) == 1
        && !guards.is_empty()
    {
        let others = b.by_color(us) & !guards & !shakmaty::Bitboard::from_square(to);
        if others.count() >= 2 {
            let guard = piece(&after, guards.first().unwrap());
            return Ok(make(format!("Which piece protected the {actor} at checkmate?"),
                guard.clone(), others.into_iter().map(|s| piece(&after,s)).collect(),
                format!("The {guard} covers {to}. Taking the checking piece would put the king back in check.")));
        }
    }
    if after.is_checkmate() {
        let blocked = shakmaty::attacks::king_attacks(king) & b.by_color(!us);
        let escapes = shakmaty::attacks::king_attacks(king) & !b.occupied();
        if let Some(s) = blocked.first().filter(|_| escapes.count() >= 2) {
            return Ok(make(
                format!("Which escape square was blocked by the king’s own side on {king}?"),
                s.to_string(),
                escapes.into_iter().map(|s| s.to_string()).collect(),
                format!(
                    "The {} blocked {s}. The king couldn't use that square to escape.",
                    piece(&after, s)
                ),
            ));
        }
        return Ok(make(format!("What made the check against the king on {king} decisive?"),
            "No capture, block or escape stopped the check".into(),
            vec!["Only a countercheck could save the king".into(), "The king had to give up a piece to escape".into()],
            "The king was in check and every defence failed. Without the check, having no move would mean stalemate.".into()));
    }
    if m.role() != Role::King {
        let targets = tactics::actionable_targets(&after, to, us);
        // A pinned attacker can control a square without being able to
        // capture there. Do not use those ambiguous squares as distractors.
        let others = b.by_color(!us) & !b.attacks_from(to);
        if let Some(target) = targets
            .into_iter()
            .filter(|&s| s != king && others.count() >= 2)
            .max_by_key(|&s| crate::exchange::value(b.role_at(s).unwrap()))
        {
            let prompt = if targets.contains(king) {
                format!("Besides checking the king, what did the {actor} attack?")
            } else {
                format!("Which of these pieces did the {actor} attack?")
            };
            let victim = piece(&after, target);
            return Ok(make(
                prompt,
                victim.clone(),
                others.into_iter().map(|s| piece(&after, s)).collect(),
                if targets.contains(king) {
                    format!("The check buys time. The {victim} is the other target of the fork.")
                } else {
                    format!("Trace the attack from {to} to {target}. Now check how the opponent could defend the {victim}.")
                },
            ));
        }
    }
    if let Some(victim) = m.capture() {
        let replies = crate::exchange::recaptures(&after, to);
        let other = b
            .by_color(!us)
            .into_iter()
            .filter(|&s| !replies.iter().any(|r| r.from() == Some(s)))
            .map(|s| piece(&after, s))
            .collect::<Vec<_>>();
        if let Some(reply) = replies.first().filter(|_| other.len() >= 2) {
            let defender = piece(&after, reply.from().unwrap());
            return Ok(make(format!("Which of these pieces could take back on {to}?"),defender.clone(),other,
                format!("The {defender} could recapture after you took the {}. Count both sides of that trade.",tactics::name(victim))));
        }
        if replies.is_empty() {
            let wrong = b
                .by_color(!us)
                .into_iter()
                .take(2)
                .map(|s| piece(&after, s))
                .collect::<Vec<_>>();
            if wrong.len() == 2 {
                return Ok(make(format!("Who could immediately recapture on {to}?"),"No piece could take back".into(),wrong,
                    format!("After you took the {}, no opposing piece could take your {} on that square.",tactics::name(victim),tactics::name(m.promotion().unwrap_or(m.role())))));
            }
        }
    }
    if !after.is_check() && !m.is_castle() {
        // Quiet moves can reconnect pieces. Quiz a newly created link, with
        // distractors that the arriving piece does not protect at all.
        let allied = b.by_color(us) & !b.kings() & !shakmaty::Bitboard::from_square(to);
        let covered = b.attacks_from(to);
        let other = allied & !covered;
        let new = allied & covered & !before.board().attacks_from(m.from().unwrap());
        if let Some(square) = new
            .into_iter()
            .filter(|_| other.count() >= 2)
            .max_by_key(|&s| crate::exchange::value(b.role_at(s).unwrap()))
        {
            let target = piece(&after, square);
            return Ok(make(format!("Which piece did the {actor} start protecting?"),
                target.clone(), other.into_iter().map(|s| piece(&after,s)).collect(),
                format!("The {actor} now covers the {target}. Look for ways to improve one piece while supporting another.")));
        }
    }
    let count = after.legal_moves().len();
    let king_moves = after
        .legal_moves()
        .iter()
        .filter(|m| m.role() == Role::King)
        .count();
    let (prompt, n, why) = if after.is_check() {
        (
            format!("How many replies could answer the check on {king}?"),
            count,
            format!(
                "There were {king_moves} king moves and {} replies with other pieces.",
                count - king_moves
            ),
        )
    } else {
        (format!("How many moves did the enemy king on {king} have after your move?"),king_moves,
        "Count the squares the king could reach without moving into check, including captures and any castling moves.".into())
    };
    Ok(make(
        prompt,
        n.to_string(),
        vec![
            n.saturating_sub(1).to_string(),
            (n + 1).to_string(),
            (n + 2).to_string(),
        ]
        .into_iter()
        .filter(|a| a != &n.to_string())
        .collect(),
        why,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clues_use_visible_targets_and_keep_the_move_hidden() {
        for (fen, uci, text, targets) in [
            (
                "3r3k/6pp/8/4N3/8/8/P7/6K1 w - - 0 12",
                "e5f7",
                "attack the rook",
                vec!["h8", "d8"],
            ),
            (
                "7k/5K2/6Q1/8/8/8/8/8 w - - 0 1",
                "g6g7",
                "protect your queen",
                vec!["h8", "f7"],
            ),
            (
                "7k/8/8/8/8/3r4/8/3Q2K1 w - - 0 1",
                "d1d3",
                "immediate recapture",
                vec![],
            ),
            (
                "3q2k1/8/3R4/8/8/8/8/7K b - - 0 1",
                "d8d6",
                "immediate recapture",
                vec![],
            ),
        ] {
            let result = clue(&crate::position(fen).unwrap(), uci).unwrap();
            assert!(result["text"].as_str().unwrap().contains(text), "{result}");
            assert_eq!(result["squares"], json!(targets));
            assert!(!result.to_string().contains(&uci[2..4]));
        }
    }
    #[test]
    fn recall_follows_the_move_and_keeps_the_solution_private() {
        for (fen, uci, expected) in [
            ("3r3k/6pp/8/4N3/8/8/P7/6K1 w - - 0 12", "e5f7", "rook on d8"),
            ("7k/8/8/8/3P4/8/PP6/6NK w - - 0 1", "g1f3", "pawn on d4"),
            (
                "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
                "h5f7",
                "bishop on c4",
            ),
            ("7k/5K2/6Q1/8/8/8/8/8 w - - 0 1", "g6g7", "No capture"),
        ] {
            let card = build(&crate::position(fen).unwrap(), uci, "test").unwrap();
            assert!(card.correct.contains(expected), "{}", card.correct);
            assert!(card.allows(&card.correct));
            assert_eq!(
                card.options
                    .iter()
                    .collect::<std::collections::HashSet<_>>()
                    .len(),
                3
            );
            assert!(card.question().get("correct").is_none());
        }
    }
}
