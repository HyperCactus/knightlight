# Knightlight learning and interaction audit

This pass started from `6357262`. Tests used disposable games and progress, verified-muted headless Chromium, and a separate Xvfb display for the Linux desktop app.

## What changed after testing

| Observation | Change | How to check it |
| --- | --- | --- |
| On a short laptop screen the review board began near the bottom of the viewport. Narration could shift the mobile controls. | Compact workspaces keep the board and primary actions together. A reserved caption area keeps review controls in place. | `test:study-modes`, `test:coach-controls`, `test:game-flow` |
| A fast local response could reach board rendering before the lesson scripts were available. A delayed practice request could reopen a different section. | Board startup waits for the scripts. The most recent practice choice owns the next position. | `test:study-modes`, including deliberately delayed responses |
| Repeated capture commentary hid the point of a trade. A mate recommendation could omit the defender that makes it work. | Replay the actual position, check recaptures, compare net gains and losses, and verify a defence against the same mating move. | `test:coach-audit`, `cargo test` |
| Feedback on a miss could give away the answer. The final capture alone missed the original tactic. | Show the refutation separately. Replay the successful moves and ask about the first decision. | `test:study-modes`, `test:puzzle-flow` |
| Pattern progress was diluted by thousands of unattempted puzzles. | Show unaided solves as a fraction of attempts, with the sample size. Keep the spaced review schedule separate. | `test:study-modes`, `test:learning` |
| A resignation before the first bot reply could be missing from the rating history. Two simultaneous submissions could race for the same score. | Recover the opponent rating from the session or the adaptive target. Return the recorded response for a duplicated request ID. | `test:review`, `test:learning`, `test:history` |
| A prefetch that found the voice busy could also fail a foreground request for that sentence. | Retry the requested phrase in the foreground. Back off speculative retries. | `test:speech-latency` |

## Follow-up checks

- The coach offered a better move even when the player had found the engine’s first choice. The button now distinguishes revisiting that move, comparing two sound choices and looking for an improvement. The quiet turn summary uses the bot’s actual reply, including captures, castling and promotions.
- A cold model could delay the opening when the learner chose Black. With startup deliberately delayed, the service returned a legal White move from the local repertoire in 6 ms and a cached Black reply in 2 ms. These timings exclude the opponent’s intentional thinking pause. Run `npm run test:opponent-startup` to reproduce.
- Pausing before the first audio sample was ready could reject the pending playback promise and discard the diagram. The audio player now distinguishes a requested pause from media failure. `npm run test:experience` holds back the audio file until the user pauses.
- A page hide during narration saved the position from the animation alongside the real move list. The client now saves the committed position and the service reconstructs older saves from their legal moves. `npm run test:play-side` covers this recovery, a failed opening request, Black checkmate and resignation, score direction and PGN export.
- A skipped miss could disappear from both fresh and scheduled practice. A pending miss is now durable without creating an attempt. `npm run test:study-modes` checks a reload, a click during background loading, a clean retry, the two stages of a fork hint and control placement across five viewport sizes.
- The original queue built two full sets of position strings for every refresh. The bank already resolves duplicate positions on load. One traversal now handles eligibility, ranking, review counts and missed positions, tracking duplicates only for the personal overlay. The eight-request median in `npm run test:performance` changed from 56.02 ms to 21.72 ms with 100,000 positions. These are warm local HTTP request times on this machine.

## Trying alternatives in Game review

The original review could display an engine continuation but could not answer a different move. **What if?** keeps a separate line, one board per position, and attaches each analysis to the move that requested it. Undo and redo reuse those boards. Only the active branch can receive a delayed bot reply. The new `test:explore` suite checks cancellation, special moves, keyboard navigation, board alignment, the original game and the absence of writes to training progress.

An alternative to 9…b5 in the Opera Game exposed a gap in the explanation. After 9…b6 the white queen attacks b6, but the a7 pawn can take back. The coach now checks the legal exchange before drawing the two arrows. The tests repeat this with a pinned pawn and verify that the arrow disappears. The immediate exchange and the engine continuation have separate diagrams so the material result belongs to the line that produced it.

A fresh six-game run checked 203 reviewed moves, 289 continuation moves, 88 capture arrows and 16 targeted positions. Those checks cover legality and consistency. They do not establish that every engine choice is optimal.

## Opening practice

The app knew the names of openings but offered no way to rehearse the first decisions in a reviewed game. The review now matches a lesson against the initial move order and stops comparing at the first different move. Practice begins there. A full memory test always includes five decisions from the chosen side. A different move can score well with the engine while still counting as a missed recall.

In the French Defense, the queen on b6 appeared to attack d4 through its own pawn on c5. The corrected diagram shows support for c5 and pressure on b2. Rust checks the position after each move, including whether the attacking piece could actually make the capture. The independent audit checked 120 positions, their legal reply sets and 105 diagram arrows against python-chess. The greatest gap from Stockfish’s preferred move at depth 14 was 40 centipawns, for 1…e6. The audit clears search history between evaluations. Scores can change with engine version and depth.

A local optimized Rust comparison walked all 8,802 distinct prefixes of the 3,865 named variations. The longest match and continuation counts agreed with a linear scan using the same tie order. One pass took 3.9 ms with the index and 582 ms with the scan. These times exclude index construction, HTTP and rendering.

The mobile check caught a minimum button height applied to the board squares. The opening suite now checks the boundaries of all 64 squares, navigation, cancellation, hints, both sides of a reviewed game, saving after a simulated failure, resuming missed decisions after a restart and replay without another score.

## Endgame practice

The trainer solves queen, rook and pawn against a lone king locally. Each table is built on first use. It works backwards from mate or a winning promotion, keeping the shortest win against the longest defence. An immediate capture of the extra piece remains a draw. Promotion checks include the exceptional positions where a queen stalemates and a rook wins.

The exhaustive test generated legal positions with the normal forward rules, including both colours and either side to move. It checked 662,704 pawn positions, 798,224 rook positions and 736,904 queen positions. The resulting 2,197,832 positions and 23,219,428 legal moves satisfied the distance and outcome rules. This tests internal consistency with a separate move generator. The tables exclude castling rights, elapsed half-moves and prior repetitions. Exercises track the positions played during practice.

The browser test checks both colours of the rook underpromotion, continuing to play after promotion, and retrying a failed request from the correct position. A generated 34-move game exposed a missed rook win. The test replays the slip, watches the king take the rook and restores the original review position. The first runs also caught a board shift during page entry and a pawn left selected after cancelling promotion.

## Personal decisions on Overview

The opening, middlegame and endgame cards aggregate the learner’s moves in finished personal games. Each phase uses the same per-move accuracy score as Game review. The app compares consecutive samples only when both contain the selected number of reviewed games.

Recommendations prioritise due positions and then fresh opportunities. A bounded evaluation swing favours errors that changed a playable position. The phase ranking adds 12 moves to each denominator to reduce the effect of very small samples. Those thresholds are heuristics. Examples share a schedule across games with the same piece placement, turn, castling and en passant rights.

The Opera Game exposed a rating error during screenshot capture. At 15.Bxd7+ a shallow reply search missed the queen sacrifice after 15…Nxd7. A depth-20 check chose 15.Bxd7+ itself. For suspect checks and captures, the app now searches the reply first at depth 16 and then reassesses the original position. Adjacent review moves share the revised board scores. The regression checks 15.Bxd7+, 16.Qb8+ and the final mate in review and practice.

The latest six-game audit covered 203 half-moves, 248 continuation moves, 57 capture arrows and 16 targeted positions. The new browser checks also caught a stale report after an early save, a conflict between Escape handlers and a phase button that advanced the board on a second click.

## Evidence and limits

- The comparison replayed the same 203 half-moves from two short mates and four games sampled up to 48 half-moves each. It checked 279 continuation moves, 80 capture arrows, 64 longer plans and 16 targeted positions. The repeated sentence “The recapture keeps the material balance unchanged” appeared 21 times in the original written reviews and zero times after the changes.
- The puzzle audit checked 100,000 distinct starting positions. It exercised 25 live puzzles and 44 accepted moves, including a restart check. This samples the quality of the solutions. Other positions can still contain engine or teaching errors.
- The packaged Linux AppImage completed two launches and 100 rendered navigation changes per launch. The first run with endgame practice reported a 611 ms document-ready time and a 37 ms 95th-percentile scroll frame. The latter exceeds the 16.7 ms frame budget for 60 Hz. A virtual display cannot establish physical GPU smoothness.
- In the last muted speech run, first playback took 772 ms for a new phrase, 5 ms for a prepared sentence and 46 ms for a common phrase. Inference varies with load. The test observes browser playback events and does not assess audible voice quality.
- These tests check functionality and consistency. They cannot establish long-term improvement in playing strength. Native Windows and macOS builds were outside this Linux run.

## Repeat the comparison

Build the optimized service and prepare the test dependencies described in [Development](../DEVELOPMENT.md). Save a baseline before changing the coach, then rebuild and replay the same games. The audit reports include chess positions and should stay local.

```sh
cargo build --release
CHESS_AUDIT_REPORT=/tmp/knightlight-before.json npm run test:coach-audit
# After changing the coach
cargo build --release
CHESS_AUDIT_REPLAY=/tmp/knightlight-before.json CHESS_AUDIT_REPORT=/tmp/knightlight-after.json npm run test:coach-audit
npm run test:puzzle-bank
npm run test:study-modes
npm run test:insights
npm run test:openings
npm run test:opening-audit
npm run test:endgames
KNIGHTLIGHT_AUDIT_ENDGAMES=1 cargo test --release --lib forward_legal_moves_confirm_retrograde_distances
npm run test:explore
npm run test:play-side
npm run test:experience
```
