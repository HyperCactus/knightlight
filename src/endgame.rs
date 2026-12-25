//! Stateless training turns. Ship every legal choice and its best defence
//! together. The client can animate a move immediately, without guessing a grade.
use crate::{
    bad, board, position,
    tactics::name,
    three_piece::{material, plies},
    training::Review,
    unavailable, ApiError,
};
use axum::Json;
use rand::{seq::IteratorRandom, Rng};
use serde::Deserialize;
use serde_json::{json, Value};
use shakmaty::{
    san::SanPlus, uci::UciMove, CastlingMode, Chess, Color, FromSetup, Move, Piece, Position, Role,
    Setup, Square,
};

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Queen,
    Rook,
    Pawn,
    Defend,
}

#[derive(Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "lowercase")]
enum Level {
    Quick,
    #[default]
    Standard,
    Deep,
}

#[derive(Deserialize)]
pub struct Request {
    kind: Kind,
    side: String,
    #[serde(default)]
    level: Level,
    fen: Option<String>,
}

impl Kind {
    fn role(self) -> Role {
        match self {
            Self::Queen => Role::Queen,
            Self::Rook => Role::Rook,
            _ => Role::Pawn,
        }
    }
    fn matches(self, p: &Chess) -> bool {
        material(p).is_some_and(|(color, role, _)| {
            role == self.role() && (color != p.turn()) == (self == Self::Defend)
        })
    }
    fn range(self, level: Level) -> std::ops::RangeInclusive<u8> {
        let (early, late) = match self {
            Self::Queen => (3, 6),
            Self::Rook => (4, 9),
            _ => (2, 5),
        };
        match level {
            Level::Quick => 1..=early,
            Level::Standard => early + 1..=late,
            Level::Deep => late + 1..=20,
        }
    }
}

fn after(p: &Chess, m: Move) -> Chess {
    let mut next = p.clone();
    next.play_unchecked(m);
    next
}

fn only_save(p: &Chess) -> bool {
    if plies(p).is_some() || p.is_game_over() {
        return false;
    }
    let moves = p.legal_moves();
    if moves.len() < 2 {
        return false;
    }
    let mut saves = moves.iter().filter(|m| plies(&after(p, **m)).is_none());
    saves.next().is_some() && saves.next().is_none()
}

fn generate(kind: Kind, side: Color, level: Level) -> Option<Chess> {
    let mut rng = rand::rng();
    let owner = if kind == Kind::Defend { !side } else { side };
    let range = kind.range(level);
    for _ in 0..10000 {
        let king = Square::new(rng.random_range(0..64));
        let lone = Square::new(rng.random_range(0..64));
        let piece = Square::new(rng.random_range(0..64));
        if king.distance(lone) < 2 || piece == king || piece == lone {
            continue;
        }
        let mut setup = Setup::empty();
        setup.turn = side;
        setup.board.set_piece_at(king, owner.king());
        setup.board.set_piece_at(lone, (!owner).king());
        setup.board.set_piece_at(
            piece,
            Piece {
                role: kind.role(),
                color: owner,
            },
        );
        let Ok(p) = Chess::from_setup(setup, CastlingMode::Standard) else {
            continue;
        };
        if kind == Kind::Defend {
            if lone.distance(piece) > 1 && only_save(&p) {
                return Some(p);
            }
        } else if plies(&p).is_some_and(|n| range.contains(&n.div_ceil(2))) {
            return Some(p);
        }
    }
    None
}

// The distance does not include the conversion after promotion. A promotion
// counts only if the new piece can force mate and cannot be taken straight away.
fn distance(p: &Chess, promoted: bool) -> Option<u8> {
    let n = plies(p)?;
    if promoted {
        return Some(0);
    }
    if n > 0
        && (p.halfmoves() >= 100
            || (material(p)?.1 != Role::Pawn && p.halfmoves() + u32::from(n) > 100))
    {
        return None;
    }
    Some(n)
}

// Prefer the first lost win or missed save from the learner's own turns.
pub fn from_review(r: &Review) -> Option<Value> {
    let mut candidate = None;
    for (i, m) in r.moves.iter().enumerate().filter(|(_, m)| m.player) {
        let placement = m.before.split_whitespace().next()?;
        if placement.bytes().filter(u8::is_ascii_alphabetic).count() != 3 {
            continue;
        }
        let Ok(p) = position(&m.before) else { continue };
        let Some((owner, role, _)) = material(&p) else {
            continue;
        };
        if p.halfmoves() > 60 || p.legal_moves().len() < 2 {
            continue;
        }
        let defend = owner != p.turn();
        if defend {
            if role != Role::Pawn || !only_save(&p) {
                continue;
            }
        } else if distance(&p, false).is_none() {
            continue;
        }
        let next = position(&m.after).ok()?;
        let missed = plies(&next).is_some() == defend;
        let link = json!({"ply":i,"kind":if defend {"defend"} else {name(role)},"missed":missed});
        if missed {
            return Some(link);
        }
        candidate.get_or_insert(link);
    }
    candidate
}

fn opposition(a: Square, b: Square) -> bool {
    a.distance(b) == 2 && (a.file() == b.file() || a.rank() == b.rank())
}

fn defender_reply(p: &Chess, role: Role, expected: Option<u8>) -> Option<Move> {
    if p.is_game_over() || p.halfmoves() >= 100 {
        return None;
    }
    let (owner, _, piece) = material(p)?;
    let king = p.board().king_of(owner)?;
    let forward = piece.offset(if owner == Color::White { 8 } else { -8 });
    let mut rng = rand::rng();
    // Prefer the hardest defence, mixing equally long routes. When the
    // attacker slips, give a concrete demonstration of what saves the game.
    let replies = p.legal_moves();
    if expected.is_some() {
        return replies
            .into_iter()
            .filter(|m| plies(&after(p, *m)) == expected.map(|n| n - 1))
            .choose(&mut rng);
    }
    replies
        .into_iter()
        .filter(|m| distance(&after(p, *m), false).is_none())
        .max_by_key(|m| {
            (
                m.is_capture(),
                role == Role::Pawn && Some(m.to()) == forward,
                opposition(king, m.to()),
                std::cmp::Reverse(m.to().distance(piece)),
            )
        })
}

fn frame(p: &Chess, m: Move, next: &Chess) -> Value {
    json!({"uci":UciMove::from_standard(m).to_string(),"san":SanPlus::from_move(p.clone(),m).to_string(),"board":board(next)})
}

// Check every exit with the defending king lifted from its original square.
// This also covers sliding attacks that go through the king's old position.
fn covered_exits(p: &Chess) -> Option<Value> {
    if !p.is_checkmate() && !p.is_stalemate() {
        return None;
    }
    let board = p.board();
    let lone = board.king_of(p.turn())?;
    let king = board.king_of(!p.turn())?;
    let mut targets = Vec::new();
    let mut arrows = Vec::new();
    for to in shakmaty::attacks::king_attacks(lone) {
        let guard = board.attacks_to(to, !p.turn(), board.occupied().without(lone));
        let from = if guard.contains(king) {
            king
        } else {
            guard.first()?
        };
        targets.push(to.to_string());
        arrows.push(json!({"from":from.to_string(),"to":to.to_string(),"kind":"control"}));
    }
    Some(json!({"squares":targets,"arrows":arrows}))
}

fn hint(p: &Chess, m: Move, kind: Kind) -> (String, Vec<Square>) {
    let (owner, role, piece) = material(p).unwrap();
    let king = p.board().king_of(owner).unwrap();
    let lone = p.board().king_of(!owner).unwrap();
    let next = after(p, m);
    if kind == Kind::Defend {
        if m.is_capture() {
            return (
                "Take the pawn while its king is too far away to protect it.".into(),
                vec![piece],
            );
        }
        if opposition(m.to(), king) {
            return (
                "Face the other king across one empty square. Make it give way first.".into(),
                vec![king],
            );
        }
        return ("Find the one route that stops promotion. Count the pawn’s steps and your king’s steps to the finish.".into(),vec![piece,Square::from_coords(piece.file(),owner.fold_wb(shakmaty::Rank::Eighth,shakmaty::Rank::First))]);
    }
    if next.is_checkmate() {
        return (
            "The king is trapped at the edge. Give check without opening an escape square.".into(),
            vec![lone],
        );
    }
    if m.is_promotion() {
        let cue = if m.promotion() == Some(Role::Rook) {
            "A queen would leave the king no legal move. Promote to a piece that leaves an escape."
        } else {
            "Promote to a piece that can finish the game. Check that the king cannot take it."
        };
        return (cue.into(), vec![lone]);
    }
    if role == Role::Pawn {
        if m.role() == Role::Pawn {
            let text = if m.to().distance(piece) == 2 {
                "Use the pawn’s first move to gain an extra step in the race."
            } else if king.distance(m.to()) == 1 {
                "Advance while your king can protect the pawn on its next square."
            } else {
                "Push while the defending king is too far away to stop the race."
            };
            return (text.into(), vec![piece, lone]);
        }
        if opposition(m.to(), lone) {
            return ("Put your king directly opposite theirs, with one square between. They have to step aside.".into(),vec![lone]);
        }
        return (
            "Improve your king first. Find the route that clears a path for your pawn.".into(),
            vec![piece, lone],
        );
    }
    if king.distance(lone) > m.to().distance(lone) && m.role() == Role::King {
        return (format!("Bring your king closer. The {} can hold the barrier while your king covers escape squares.",name(role)), vec![king,lone]);
    }
    if m.role() == Role::King {
        return (
            "Reposition your king to take away a flight square. Keep the barrier in place.".into(),
            vec![lone],
        );
    }
    if piece.distance(lone) == 1 && piece.distance(king) > 1 {
        return (format!("Your {} is within reach of the king. Move it to safety while keeping the king cut off.",name(role)),vec![piece,lone]);
    }
    if next.is_check() {
        return (
            "Look for a check that forces the king onto a less useful square.".into(),
            vec![lone],
        );
    }
    (
        format!(
            "Use your {} to restrict the king. Leave it a legal move until you can give checkmate.",
            name(role)
        ),
        vec![lone],
    )
}

fn explain(
    p: &Chess,
    m: Move,
    next: &Chess,
    reply: Option<Move>,
    kind: Kind,
    status: &str,
) -> String {
    let (owner, role, piece) = material(p).unwrap();
    let king = p.board().king_of(owner).unwrap();
    let lone = p.board().king_of(!owner).unwrap();
    if status == "save" {
        if m.is_capture() {
            return "The pawn falls. Two kings alone can never give checkmate.".into();
        }
        if opposition(m.to(), king) {
            return "Your king takes the opposition. The other king can’t force a way through."
                .into();
        }
        return "That’s the only square that holds the draw. The pawn can’t force a winning promotion from here.".into();
    }
    if status == "lost" {
        let reason = if reply.is_some_and(|r| r.is_promotion()) {
            "The pawn can promote safely now. Look for a shorter route to the promotion square."
        } else {
            "The pawn can now force a winning promotion. Try taking away the attacking king’s route first."
        };
        return reason.into();
    }
    if status == "mate" {
        return format!(
            "Checkmate. The {} gives check and the king has no safe square.",
            name(m.promotion().unwrap_or(role))
        );
    }
    if status == "promotion" {
        return if m.promotion() == Some(Role::Rook)
            && p.legal_moves()
                .iter()
                .any(|x| x.promotion() == Some(Role::Queen) && after(p, *x).is_stalemate())
        {
            "The rook leaves the king room to move. A queen here would have caused stalemate."
        } else {
            "Your new piece is safe and can force checkmate with the help of your king."
        }
        .into();
    }
    if status == "draw" {
        if next.is_stalemate() {
            let reason = if m.is_promotion() {
                "Stalemate. Your new piece covers every escape without checking the king. Try a different promotion."
            } else {
                "Stalemate. The king has no legal move, but it isn’t in check. Leave an escape until the final check."
            };
            return reason.into();
        }
        if next.is_insufficient_material() {
            return "A king and one minor piece can’t force mate against a lone king. Try another promotion.".into();
        }
        if reply.is_some_and(|r| r.is_capture()) {
            return format!(
                "The king can take your {}. Keep it out of reach or protect it with your king.",
                name(m.promotion().unwrap_or(role))
            );
        }
        if next.halfmoves() >= 100 || role != Role::Pawn {
            return "The fifty-move rule saves the defender. Look for a faster finish.".into();
        }
        if let Some(r) = reply {
            let friendly = next.board().king_of(owner).unwrap();
            if opposition(friendly, r.to()) {
                return "The defending king takes the opposition. Your king can no longer force a path through.".into();
            }
            if r.to().file() == next.board().pawns().first().unwrap().file() {
                return "The king can block the pawn’s path. Get your king in front before pushing.".into();
            }
        }
        return "The defending king can catch the pawn. Try using your king to shield its path."
            .into();
    }
    let n = next.legal_moves().len();
    if n == 1 {
        return if next.is_check() {
            "That check forces the king’s only reply."
        } else {
            "You’ve left the king just one legal move."
        }
        .into();
    }
    if kind == Kind::Pawn {
        if m.role() == Role::Pawn {
            return if m.to().distance(king) == 1 {
                "The pawn advances with its king’s support."
            } else {
                "The pawn is one move closer to promotion."
            }
            .into();
        }
        if opposition(m.to(), lone) {
            return "You have the opposition. The other king must move first.".into();
        }
        if piece.distance(m.to()) == 1 && king.distance(piece) > 1 {
            return "Your king now protects the pawn.".into();
        }
        return "Your king keeps a winning path to promotion open.".into();
    }
    if m.role() == Role::King && m.to().distance(lone) < king.distance(lone) {
        return format!(
            "Your king is closer. It can help the {} seal off the last few squares.",
            name(role)
        );
    }
    if next.is_check() {
        return format!("That check leaves the king {n} choices.");
    }
    format!("The king has {n} legal replies. Watch where it finds space.")
}

fn turn(p: &Chess, kind: Kind) -> Result<Value, String> {
    let defend = kind == Kind::Defend;
    if !kind.matches(p) || p.is_game_over() || p.halfmoves() >= 100 {
        return Err("Choose a playable three-piece ending.".into());
    }
    let left = distance(p, false);
    if (defend && !only_save(p)) || (!defend && left.is_none()) {
        return Err("This position doesn’t match the exercise.".into());
    }
    let mut choices = serde_json::Map::new();
    let mut best = None;
    for m in p.legal_moves() {
        let next = after(p, m);
        let possible = distance(&next, m.is_promotion());
        let status = if defend {
            if possible.is_none() {
                "save"
            } else {
                "lost"
            }
        } else if next.is_checkmate() {
            "mate"
        } else if possible.is_none() {
            "draw"
        } else if m.is_promotion() {
            "promotion"
        } else if possible == left.map(|n| n - 1) {
            "best"
        } else {
            "win"
        };
        if matches!(status, "best" | "mate" | "save" | "promotion")
            && (best.is_none() || m.promotion() == Some(Role::Queen))
        {
            best = Some(m);
        }
        let reply = if status == "lost" {
            next.legal_moves()
                .into_iter()
                .find(|r| distance(&after(&next, *r), r.is_promotion()) == possible.map(|n| n - 1))
        } else if matches!(status, "best" | "win" | "draw") {
            defender_reply(&next, kind.role(), possible)
        } else {
            None
        };
        let text = explain(p, m, &next, reply, kind, status);
        let follow = reply.map(|r| frame(&next, r, &after(&next, r)));
        let conversion = if status == "promotion" {
            let role = m.promotion().unwrap();
            defender_reply(&next, role, plies(&next))
                .map(|r| json!({"kind":name(role),"reply":frame(&next,r,&after(&next,r))}))
        } else {
            None
        };
        choices.insert(
            UciMove::from_standard(m).to_string(),
            json!({"status":status,"text":text,
            "played":frame(p,m,&next),"reply":follow,"remaining":possible.map(|n|n.div_ceil(2)),
            "conversion":conversion, "exits":covered_exits(&next)}),
        );
    }
    let best = best.ok_or("No winning route from this position.")?;
    let (cue, targets) = hint(p, best, kind);
    Ok(
        json!({"board":board(p),"choices":choices,"best":UciMove::from_standard(best).to_string(),
        "cue":cue,"targets":targets.iter().map(ToString::to_string).collect::<Vec<_>>(),"distance":left.map(|n|n.div_ceil(2))}),
    )
}

pub async fn exercise(Json(req): Json<Request>) -> Result<Json<Value>, ApiError> {
    let side = match req.side.as_str() {
        "white" => Color::White,
        "black" => Color::Black,
        _ => return Err(bad("Choose White or Black.")),
    };
    tokio::task::spawn_blocking(move || {
        let p = if let Some(fen) = req.fen {
            position(&fen).map_err(bad)?
        } else {
            generate(req.kind, side, req.level)
                .ok_or_else(|| unavailable("No position found. Try another level."))?
        };
        if side != p.turn() {
            return Err(bad("This is the other side’s turn."));
        }
        turn(&p, req.kind).map(Json).map_err(bad)
    })
    .await
    .map_err(|_| unavailable("Endgame preparation stopped."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{rngs::StdRng, SeedableRng};

    #[test]
    fn queen_stalemates_but_rook_wins_for_both_colours() {
        for (fen, prefix) in [
            ("8/1P6/8/8/8/8/8/5K1k w - - 0 1", "b7b8"),
            ("5k1K/8/8/8/8/8/1p6/8 b - - 0 1", "b2b1"),
        ] {
            let packet = turn(&position(fen).unwrap(), Kind::Pawn).unwrap();
            assert_eq!(packet["best"], format!("{prefix}r"));
            let conversion = &packet["choices"][format!("{prefix}r")]["conversion"];
            assert_eq!(conversion["kind"], "rook");
            let next = position(conversion["reply"]["board"]["fen"].as_str().unwrap()).unwrap();
            assert!(turn(&next, Kind::Rook).is_ok());
            assert_eq!(
                packet["choices"][format!("{prefix}q")]["exits"]["squares"]
                    .as_array()
                    .unwrap()
                    .len(),
                3
            );
            assert_eq!(
                packet["choices"][format!("{prefix}r")]["status"],
                "promotion"
            );
            for suffix in ["q", "n", "b"] {
                assert_eq!(
                    packet["choices"][format!("{prefix}{suffix}")]["status"],
                    "draw"
                );
            }
            assert!(packet["choices"][format!("{prefix}q")]["text"]
                .as_str()
                .unwrap()
                .contains("Stalemate"));
        }
    }

    #[test]
    fn distinguishes_mate_stalemate_hanging_and_longer_wins() {
        let p = position("7k/8/6K1/8/8/8/8/5Q2 w - - 0 1").unwrap();
        let v = turn(&p, Kind::Queen).unwrap();
        assert_eq!(v["choices"]["f1f8"]["status"], "mate");
        assert_eq!(
            v["choices"]["f1f8"]["exits"]["arrows"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        assert_eq!(v["choices"]["f1f7"]["status"], "draw");
        assert_eq!(v["choices"]["f1a1"]["status"], "win");
        let p = position("7k/8/8/8/8/8/8/K5Q1 w - - 0 1").unwrap();
        let v = turn(&p, Kind::Queen).unwrap();
        assert_eq!(v["choices"]["g1g7"]["reply"]["uci"], "h8g7");
        assert_eq!(v["choices"]["g1g7"]["status"], "draw");
        assert!(turn(&p, Kind::Pawn).is_err());
        assert!(turn(&Chess::default(), Kind::Queen).is_err());
    }

    #[test]
    fn forward_legal_moves_confirm_retrograde_distances() {
        // The tables walk backwards. Check the same positions going
        // forwards with the normal game rules and independent promotion tests.
        let exhaustive = std::env::var_os("KNIGHTLIGHT_AUDIT_ENDGAMES").is_some();
        let mut rng = StdRng::seed_from_u64(147);
        let mut checked = 0;
        let mut edges = 0;
        // 3 six-bit squares, one bit each for piece owner and side to move.
        const CASES: u32 = 1 << 20;
        for role in [Role::Queen, Role::Rook, Role::Pawn] {
            for index in 0..if exhaustive { CASES } else { 1800 } {
                let code = if exhaustive {
                    index
                } else {
                    rng.random_range(0..CASES)
                };
                let a = Square::new(code & 63);
                let b = Square::new((code >> 6) & 63);
                let piece = Square::new((code >> 12) & 63);
                if a.distance(b) < 2 || piece == a || piece == b {
                    continue;
                }
                let owner = if code & (1 << 18) == 0 {
                    Color::White
                } else {
                    Color::Black
                };
                let mut setup = Setup::empty();
                setup.turn = if code & (1 << 19) == 0 {
                    Color::White
                } else {
                    Color::Black
                };
                setup.board.set_piece_at(a, owner.king());
                setup.board.set_piece_at(b, (!owner).king());
                setup
                    .board
                    .set_piece_at(piece, Piece { role, color: owner });
                let Ok(p) = Chess::from_setup(setup, CastlingMode::Standard) else {
                    continue;
                };
                let moves = p.legal_moves();
                edges += moves.len();
                let children = moves.into_iter().map(|m| {
                    let child = after(&p, m);
                    if m.is_promotion() {
                        return (matches!(m.promotion(), Some(Role::Queen | Role::Rook))
                            && !child.is_stalemate()
                            && !child.legal_moves().iter().any(|r| r.is_capture()))
                        .then_some(0);
                    }
                    plies(&child)
                });
                let expected = if p.is_checkmate() {
                    Some(0)
                } else if p.turn() == owner {
                    children.flatten().min().map(|n| n + 1)
                } else {
                    children
                        .collect::<Option<Vec<_>>>()
                        .and_then(|v| v.into_iter().max())
                        .map(|n| n + 1)
                };
                assert_eq!(plies(&p), expected, "{}", crate::fen(&p));
                checked += 1;
            }
        }
        if exhaustive {
            assert_eq!((checked, edges), (2_197_832, 23_219_428));
        }
        assert!(checked > 3000);
    }

    #[test]
    fn every_level_can_be_completed_against_the_longest_defence() {
        for side in [Color::White, Color::Black] {
            for kind in [Kind::Queen, Kind::Rook, Kind::Pawn, Kind::Defend] {
                for level in [Level::Quick, Level::Standard, Level::Deep] {
                    let mut p = generate(kind, side, level).unwrap();
                    let mut remaining = plies(&p).map(|n| n.div_ceil(2)).unwrap_or(1);
                    loop {
                        let v = turn(&p, kind).unwrap();
                        let c = &v["choices"][v["best"].as_str().unwrap()];
                        assert_eq!(
                            v["choices"].as_object().unwrap().len(),
                            p.legal_moves().len()
                        );
                        remaining -= 1;
                        if remaining == 0 {
                            assert!(matches!(
                                c["status"].as_str().unwrap(),
                                "mate" | "promotion" | "save"
                            ));
                            break;
                        }
                        assert_eq!(c["status"], "best");
                        let next = position(c["reply"]["board"]["fen"].as_str().unwrap()).unwrap();
                        assert_eq!(plies(&next), Some(2 * remaining - 1));
                        p = next;
                    }
                }
            }
        }
    }
}
