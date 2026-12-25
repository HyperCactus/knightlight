//! Exact three-piece endings. All positions are normalized so the extra
//! piece belongs to White. A distance is in plies to mate (queen or rook)
//! or a winning promotion (pawn). The game clock and repetition are separate.
use shakmaty::{
    attacks::{king_attacks, pawn_attacks, queen_attacks, rook_attacks},
    Bitboard, Chess, Color, Position, Rank, Role, Square,
};
use std::{collections::VecDeque, sync::OnceLock};

const DRAW: u8 = u8::MAX;
const STATES: usize = 2 * 64 * 64 * 64;
static QUEEN: OnceLock<Vec<u8>> = OnceLock::new();
static ROOK: OnceLock<Vec<u8>> = OnceLock::new();
static PAWN: OnceLock<Vec<u8>> = OnceLock::new();

#[derive(Copy, Clone)]
struct State {
    king: Square,
    piece: Square,
    defender: Square,
    attacking: bool,
}

impl State {
    fn index(self) -> usize {
        (((self.king as usize * 64 + self.piece as usize) * 64 + self.defender as usize) * 2)
            + self.attacking as usize
    }
    fn attacks(self, role: Role) -> Bitboard {
        let occupied = Bitboard::from(self.king);
        match role {
            Role::Queen => queen_attacks(self.piece, occupied),
            Role::Rook => rook_attacks(self.piece, occupied),
            Role::Pawn => pawn_attacks(Color::White, self.piece),
            _ => unreachable!(),
        }
    }
    fn escapes(self, attacks: Bitboard) -> Bitboard {
        king_attacks(self.defender) & !king_attacks(self.king) & !attacks
    }
    fn winning_promotion(self) -> bool {
        let target = self.piece.offset(8).unwrap();
        if target == self.king || target == self.defender {
            return false;
        }
        let promoted = Self {
            piece: target,
            ..self
        };
        // A queen can stalemate where a rook wins. A bishop or knight
        // alone cannot mate. An immediate capture draws with either major.
        [Role::Queen, Role::Rook].into_iter().any(|role| {
            let attacks = promoted.attacks(role);
            let escapes = promoted.escapes(attacks);
            !escapes.contains(target) && (escapes.any() || attacks.contains(self.defender))
        })
    }
    fn parents(self, role: Role, mut visit: impl FnMut(Self)) {
        let prev = Self {
            attacking: !self.attacking,
            ..self
        };
        if self.attacking {
            // The lone king may have just escaped a check.
            for defender in
                king_attacks(self.defender).without(self.piece) & !king_attacks(self.king)
            {
                visit(Self { defender, ..prev });
            }
            return;
        }
        // Before an attacking move, the other king cannot already be in check.
        for king in king_attacks(self.king).without(self.piece) & !king_attacks(self.defender) {
            let parent = Self { king, ..prev };
            if !parent.attacks(role).contains(self.defender) {
                visit(parent);
            }
        }
        let occupied = Bitboard::from(self.king).with(self.defender);
        let sources = match role {
            Role::Pawn => {
                let mut sources = Bitboard::EMPTY;
                if self.piece.rank() != Rank::Second {
                    let one = self.piece.offset(-8).unwrap();
                    if !occupied.contains(one) {
                        sources.add(one);
                        if self.piece.rank() == Rank::Fourth {
                            sources.add(self.piece.offset(-16).unwrap());
                        }
                    }
                }
                sources
            }
            Role::Queen => queen_attacks(self.piece, occupied),
            Role::Rook => rook_attacks(self.piece, occupied),
            _ => unreachable!(),
        };
        for piece in sources & !occupied {
            let parent = Self { piece, ..prev };
            if !parent.attacks(role).contains(self.defender) {
                visit(parent);
            }
        }
    }
}

fn build(role: Role) -> Vec<u8> {
    let mut distance = vec![DRAW; STATES];
    let mut remaining = vec![0u8; STATES];
    let mut queue = VecDeque::new();
    for king in Square::ALL {
        for piece in Square::ALL {
            if king == piece
                || (role == Role::Pawn && matches!(piece.rank(), Rank::First | Rank::Eighth))
            {
                continue;
            }
            let base = State {
                king,
                piece,
                defender: king,
                attacking: false,
            };
            let attacks = base.attacks(role);
            let free = (!king_attacks(king)).without(king).without(piece);
            for defender in free {
                let s = State { defender, ..base };
                if role == Role::Pawn {
                    if piece.rank() == Rank::Seventh
                        && !attacks.contains(defender)
                        && s.winning_promotion()
                    {
                        let win = State {
                            attacking: true,
                            ..s
                        };
                        distance[win.index()] = 1;
                        queue.push_back(win);
                    }
                } else if s.escapes(attacks).is_empty() && attacks.contains(defender) {
                    distance[s.index()] = 0;
                    queue.push_back(s);
                }
                // Taking the extra piece leaves two kings. That drawing
                // option is counted here and never enters the win queue.
                remaining[s.index()] = s.escapes(attacks).count() as u8;
            }
        }
    }
    // Multi-source breadth-first search. The stronger side needs one
    // winning child, whereas every legal defence must be exhausted.
    while let Some(child) = queue.pop_front() {
        let next = distance[child.index()] + 1;
        child.parents(role, |parent| {
            let i = parent.index();
            if distance[i] != DRAW {
                return;
            }
            if !parent.attacking {
                remaining[i] -= 1;
                if remaining[i] > 0 {
                    return;
                }
            }
            distance[i] = next;
            queue.push_back(parent);
        });
    }
    distance
}

pub fn material(p: &Chess) -> Option<(Color, Role, Square)> {
    let board = p.board();
    let sq = (board.occupied() & !board.kings()).single_square()?;
    let piece = board.piece_at(sq)?;
    if !matches!(piece.role, Role::Queen | Role::Rook | Role::Pawn)
        || p.castles().castling_rights().any()
    {
        return None;
    }
    Some((piece.color, piece.role, sq))
}

pub fn plies(p: &Chess) -> Option<u8> {
    let (side, role, piece) = material(p)?;
    let table = match role {
        Role::Queen => &QUEEN,
        Role::Rook => &ROOK,
        Role::Pawn => &PAWN,
        _ => return None,
    }
    .get_or_init(|| build(role));
    let orient = |s: Square| {
        if side == Color::White {
            s
        } else {
            s.flip_vertical()
        }
    };
    let state = State {
        king: orient(p.board().king_of(side)?),
        piece: orient(piece),
        defender: orient(p.board().king_of(!side)?),
        attacking: p.turn() == side,
    };
    let distance = table[state.index()];
    (distance != DRAW).then_some(distance)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::position;
    #[test]
    fn mate_stalemate_and_immediate_capture() {
        for (fen, expected) in [
            ("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", Some(0)),
            ("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", None),
            ("7k/8/6K1/8/8/8/8/R7 w - - 0 1", Some(1)),
            ("7k/6R1/8/8/8/8/8/K7 b - - 0 1", None),
            ("8/8/8/8/8/8/5p2/K6k b - - 0 1", Some(1)),
            ("8/k1P5/2K5/8/8/8/8/8 w - - 0 1", Some(1)),
            ("k7/P7/K7/8/8/8/8/8 w - - 0 1", None),
        ] {
            assert_eq!(plies(&position(fen).unwrap()), expected, "{fen}");
        }
    }
    #[test]
    fn longest_distances_and_known_pawn_win_count() {
        for (cell, role, longest) in [(&QUEEN, Role::Queen, 19), (&ROOK, Role::Rook, 31)] {
            let solved = cell.get_or_init(|| build(role));
            let longest_win = solved
                .iter()
                .skip(1)
                .step_by(2)
                .copied()
                .filter(|d| *d != DRAW)
                .max()
                .unwrap();
            assert_eq!(longest_win, longest);
        }
        let solved = PAWN.get_or_init(|| build(Role::Pawn));
        // Both halves of the board, both sides to move.
        assert_eq!(solved.iter().filter(|d| **d != DRAW).count(), 2 * 111282);
    }
}
