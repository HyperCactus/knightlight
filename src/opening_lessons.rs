//! Short model lines for recall. The cue describes a goal before each move.
//! The anchor is the number of initial plies used for personal results.
use super::Lesson;

// The third field lists board relationships *after* the move, as source and target pairs.
pub(super) type Cue = (&'static str, &'static str, &'static str);
const E4: Cue = (
    "e2e4",
    "Claim the center with the king’s pawn and open a diagonal for your bishop.",
    "f1c4",
);
const E5: Cue = (
    "e7e5",
    "Match White’s central space and give your king’s bishop a way out.",
    "f8c5",
);
const D4: Cue = (
    "d2d4",
    "Occupy the center with a pawn that your queen protects.",
    "d1d4",
);
const D5: Cue = (
    "d7d5",
    "Meet White’s queen pawn with your own. Keep a foothold in the center.",
    "d8d5",
);
const NF3: Cue = (
    "g1f3",
    "Develop a knight with a threat against Black’s central pawn.",
    "f3e5",
);
const NC6: Cue = (
    "b8c6",
    "Bring out a knight that defends the attacked pawn.",
    "c6e5",
);
const C4: Cue = (
    "c2c4",
    "Challenge the base of Black’s center with a flank pawn.",
    "c4d5",
);
const CASTLE: Cue = (
    "e8g8",
    "Tuck the king away and bring the rook closer to the center.",
    "",
);

pub(super) const LESSONS: &[Lesson] = &[
    Lesson {
        id: "italian", name: "Italian Game", anchor: 5,
        plan: "Target the weak point beside the king, then prepare a central pawn break.",
        cues: &[
            E4,
            E5,
            NF3,
            NC6,
            ("f1c4", "Aim the bishop at the pawn protected only by Black’s king.", "c4f7"),
            ("f8c5", "Mirror the bishop and put pressure on the diagonal toward White’s king.", "c5f2"),
            ("c2c3", "Prepare to push the queen’s pawn two squares by giving it support from the flank.", "c3d4"),
            ("g8f6", "Bring out the kingside knight and attack White’s central pawn.", "f6e4"),
            ("d2d3", "Protect the attacked pawn and open a path for your dark-squared bishop.", "d3e4"),
            ("d7d6", "Support your center and free the bishop on the queenside.", "d6e5"),
        ],
    },
    Lesson {
        id: "sicilian", name: "Sicilian Defense", anchor: 2,
        plan: "Trade a flank pawn for a central pawn. Watch how the open lines favour different pieces.",
        cues: &[
            E4,
            ("c7c5", "Use the c-pawn to challenge White’s next central push from the flank.", "c5d4"),
            ("g1f3", "Bring out the knight that can recapture when you open the center.", "f3d4"),
            ("d7d6", "Keep White’s king pawn from advancing freely and open your light-squared bishop’s diagonal.", "d6e5"),
            ("d2d4", "Challenge Black’s flank pawn directly. Your knight is ready for the exchange.", "d4c5"),
            ("c5d4", "Trade your flank pawn for White’s central pawn. Your rook may use the open space on the c-file later.", ""),
            ("f3d4", "Recapture with the knight to give it a central post.", ""),
            ("g8f6", "Develop with a threat against the remaining white center pawn.", "f6e4"),
            ("b1c3", "Protect that pawn with your undeveloped knight.", "c3e4"),
            ("a7a6", "Keep White’s knights away from the queenside outpost and prepare to push the b-pawn.", "a6b5"),
        ],
    },
    Lesson {
        id: "queens", name: "Queen’s Gambit Declined", anchor: 4,
        plan: "Keep tension in the center. Use a bishop pin to put pressure on a defender.",
        cues: &[
            D4,
            D5,
            C4,
            ("e7e6", "Support the center with your king’s pawn and free the dark-squared bishop.", "e6d5"),
            ("b1c3", "Add a second attacker to Black’s central pawn.", "c3d5"),
            ("g8f6", "Reinforce your central pawn while developing the kingside knight.", "f6d5"),
            ("c1g5", "Pin the defending knight to its queen.", "g5f6"),
            ("f8e7", "Break the pin by putting a bishop between the knight and queen.", "e7f6"),
            ("e2e3", "Free your remaining bishop and give the queen pawn more support.", "e3d4"),
            CASTLE,
        ],
    },
    Lesson {
        id: "ruy", name: "Ruy Lopez", anchor: 5,
        plan: "Pressure the knight that guards Black’s center. Preserve your bishop and castle early.",
        cues: &[
            E4,
            E5,
            NF3,
            NC6,
            ("f1b5", "Use the bishop to attack the knight guarding Black’s central pawn.", "b5c6"),
            ("a7a6", "Use the a-pawn to make the bishop choose between a trade and a retreat.", "a6b5"),
            ("b5a4", "Retreat toward the edge while keeping pressure on the same knight.", "a4c6"),
            ("g8f6", "Attack White’s central pawn with a developing move.", "f6e4"),
            ("e1g1", "Get the king out of the center and prepare to bring your rook to the e-file.", "f1e1"),
            ("f8e7", "Choose a quiet bishop move that clears the way to castle.", ""),
        ],
    },
    Lesson {
        id: "french", name: "French Defense", anchor: 2,
        plan: "White builds a pawn chain. Black attacks its base before the space advantage grows.",
        cues: &[
            E4,
            ("e7e6", "Prepare to challenge White’s center with your queen pawn. Back it up with the king’s pawn first.", "e6d5"),
            ("d2d4", "Use the space Black has given you to put two pawns in the center.", "d4e5"),
            ("d7d5", "Challenge White’s king pawn with your supported queen pawn.", "d5e4"),
            ("e4e5", "Close the center and take space away from Black’s kingside knight.", "e5f6"),
            ("c7c5", "Attack the base of the pawn chain from the queenside.", "c5d4"),
            ("c2c3", "Use a pawn to reinforce the base of your chain.", "c3d4"),
            ("b8c6", "Bring out a knight to attack the middle of White’s pawn chain.", "c6d4"),
            ("g1f3", "Bring the kingside knight into play to protect both central pawns.", "f3d4 f3e5"),
            ("d8b6", "Back up your c-pawn with the queen and put pressure on White’s b-pawn.", "b6c5 b6b2"),
        ],
    },
    Lesson {
        id: "caro", name: "Caro-Kann Defense", anchor: 2,
        plan: "Support the queen pawn from the flank so your light-squared bishop can get outside the pawn chain.",
        cues: &[
            E4,
            ("c7c6", "Prepare a central challenge using a flank pawn. Leave the light-squared bishop’s diagonal open.", "c6d5"),
            ("d2d4", "Put the queen pawn alongside your king pawn.", "d4e5"),
            ("d7d5", "Challenge White’s king pawn. Your c-pawn is ready to recapture.", "d5e4"),
            ("e4e5", "Advance past the challenge and take space on the kingside.", "e5f6"),
            ("c8f5", "Get the light-squared bishop outside the pawn chain before closing the diagonal.", "f5c2"),
            ("g1f3", "Develop your kingside knight to reinforce both central pawns.", "f3d4 f3e5"),
            ("e7e6", "Now secure the center and release your other bishop.", "e6d5"),
            ("f1e2", "Move the bishop just one square to prepare kingside castling.", ""),
            ("c6c5", "Attack the base of White’s pawn chain with a queenside pawn.", "c5d4"),
        ],
    },
    Lesson {
        id: "london", name: "London System", anchor: 3,
        plan: "Develop the dark-squared bishop before building a solid pawn triangle.",
        cues: &[
            D4,
            D5,
            ("c1f4", "Get the dark-squared bishop outside the future pawn triangle. Aim it at Black’s c-pawn.", "f4c7"),
            ("g8f6", "Support the center with the kingside knight.", "f6d5"),
            ("e2e3", "Build one side of the triangle and free the light-squared bishop.", "e3d4"),
            ("c7c5", "Challenge White’s central pawn from the flank.", "c5d4"),
            ("c2c3", "Complete the pawn triangle to reinforce the center.", "c3d4"),
            ("b8c6", "Develop a knight toward the pawn at the tip of the triangle.", "c6d4"),
            ("b1d2", "Develop the queenside knight so it can support a future king pawn advance.", "d2e4"),
            ("c8f5", "Get your own light-squared bishop out before moving the king’s pawn.", "f5c2"),
        ],
    },
    Lesson {
        id: "kings", name: "King’s Indian Defense", anchor: 6,
        plan: "White takes space. Black develops the bishop on the long diagonal and prepares a counterattack.",
        cues: &[
            D4,
            ("g8f6", "Control the square White’s king pawn wants to occupy by developing a knight.", "f6e4"),
            ("c2c4", "Take queenside space and control the square two steps in front of Black’s queen pawn.", "c4d5"),
            ("g7g6", "Make room on the long diagonal for the bishop beside your king.", ""),
            ("b1c3", "Prepare to push your king pawn two squares by developing its defender.", "c3e4"),
            ("f8g7", "Put your bishop on the long diagonal behind the knight.", ""),
            ("e2e4", "Build a broad pawn center. Your queenside knight covers the advance.", ""),
            ("d7d6", "Prepare to challenge the center by supporting a future king pawn advance.", "d6e5"),
            ("g1f3", "Develop the remaining knight and support your queen pawn.", "f3d4"),
            CASTLE,
        ],
    },
    Lesson {
        id: "scotch", name: "Scotch Game", anchor: 5,
        plan: "Open the center early. Keep track of which pieces can recapture on the same square.",
        cues: &[
            E4,
            E5,
            NF3,
            NC6,
            ("d2d4", "Challenge Black’s center directly before developing your bishops.", "d4e5"),
            ("e5d4", "Accept the pawn trade and open the e-file on your side.", ""),
            ("f3d4", "Recapture with a knight, keeping the queen out of danger.", ""),
            ("f8c5", "Use your bishop to join the knight in attacking White’s central knight.", "c5d4"),
            ("c1e3", "Defend the central knight with your dark-squared bishop. Keep the other bishop free.", "e3d4"),
            ("d8f6", "Bring the queen onto a diagonal that adds pressure to the central knight.", "f6d4"),
        ],
    },
    Lesson {
        id: "petroff", name: "Petrov’s Defense", anchor: 4,
        plan: "Counterattack the center. Chase the advanced knight away before taking the pawn back.",
        cues: &[
            E4,
            E5,
            NF3,
            ("g8f6", "Counterattack White’s central pawn with your kingside knight.", "f6e4"),
            ("f3e5", "Take the undefended central pawn with your knight.", ""),
            ("d7d6", "Drive White’s knight away with a pawn before recovering your material.", "d6e5"),
            ("e5f3", "Retreat to the knight’s previous post, where it covers your queen pawn’s advance.", "f3d4"),
            ("f6e4", "Recover the pawn with your knight now that White’s knight has retreated.", ""),
            ("d2d4", "Claim space with a central pawn and open the dark-squared bishop’s diagonal.", "c1f4"),
            ("d6d5", "Give your advanced knight a firm base with a pawn.", "d5e4"),
        ],
    },
    Lesson {
        id: "slav", name: "Slav Defense", anchor: 4,
        plan: "Black keeps a bishop free. White prevents a pawn chain from holding the extra pawn.",
        cues: &[
            D4,
            D5,
            C4,
            ("c7c6", "Back up your queen pawn with a flank pawn, leaving your light-squared bishop free.", "c6d5"),
            ("g1f3", "Guard the queen pawn with your kingside knight.", "f3d4"),
            ("g8f6", "Add a knight to the defense of your central pawn.", "f6d5"),
            ("b1c3", "Develop the remaining knight to increase the pressure in the center.", "c3d5"),
            ("d5c4", "Release the tension by taking White’s flank pawn.", ""),
            ("a2a4", "Make it harder for Black to hold the extra pawn. Control the square their b-pawn wants to reach.", "a4b5"),
            ("c8f5", "Develop the light-squared bishop outside the pawn chain before moving the king’s pawn.", "f5c2"),
        ],
    },
    Lesson {
        id: "english", name: "English Opening", anchor: 1,
        plan: "Control the center from the flank. Prepare a long diagonal for the light-squared bishop.",
        cues: &[
            ("c2c4", "Start with the flank pawn in front of your queenside bishop to control a central square.", "c4d5"),
            ("e7e5", "Claim the center with your king’s pawn, away from White’s pawn attack.", ""),
            ("b1c3", "Bring the queenside knight toward the square your advanced pawn controls.", "c3d5"),
            ("g8f6", "Develop the kingside knight to support a future queen pawn push.", "f6d5"),
            ("g1f3", "Bring your second knight into play with an attack on Black’s central pawn.", "f3e5"),
            NC6,
            ("g2g3", "Give the bishop beside your king access to the long diagonal.", ""),
            ("d7d5", "Challenge White’s flank pawn with a central pawn push.", "d5c4"),
            ("c4d5", "Trade your flank pawn for Black’s queen pawn.", ""),
            ("f6d5", "Recover the pawn and centralize the knight.", ""),
        ],
    },
];
