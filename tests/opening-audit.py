"""Independent check of the actual Rust lesson responses. Run npm run test:opening-audit."""
import json
from pathlib import Path
import sys

import chess
import chess.engine


def check_arrow(board, arrow):
    source, target = (chess.parse_square(arrow[k]) for k in ("from", "to"))
    mover = not board.turn
    assert board.color_at(source) == mover and target in board.attacks(source), arrow
    expected = {None: "control", mover: "support", board.turn: "pressure"}
    assert arrow["kind"] == expected[board.color_at(target)], arrow
    if arrow["kind"] == "pressure":
        attacker = board.copy(stack=False)
        attacker.push(chess.Move.null())
        assert chess.Move(source, target) in attacker.legal_moves, arrow


def compare(engine, board, move):
    limit = chess.engine.Limit(depth=14)
    # Start both searches with clear history so changing the order of lessons
    # doesn't change which positions benefit from an earlier search.
    best = engine.analyse(board, limit, game=object())
    if best["pv"][0] == move:
        return 0
    played = engine.analyse(board, limit, root_moves=[move], game=object())
    # Both scores are for the side about to play, in exactly the same position.
    return (best["score"].relative.score(mate_score=10000)
            - played["score"].relative.score(mate_score=10000))


lessons = json.load(sys.stdin)
assert len(lessons) >= 12
binary = Path(__file__).resolve().parents[1] / "vendor/stockfish/usr/games/stockfish"
losses = {}
arrows = 0
with chess.engine.SimpleEngine.popen_uci(str(binary)) as engine:
    engine.configure({"Threads": 1, "Hash": 32})
    for name, lesson in sorted(lessons.items()):
        board = chess.Board()
        assert len(lesson["steps"]) == 10
        for ply, step in enumerate(lesson["steps"]):
            move = board.parse_uci(step["uci"])
            assert board.san(move) == step["san"], (name, ply)
            losses[name, ply, step["san"]] = compare(engine, board, move)
            board.push(move)
            after = step["after"]
            assert chess.Board(after["fen"]) == board, (name, ply)
            assert set(after["legal"]) == {m.uci() for m in board.legal_moves}, (name, ply)
            for arrow in step["arrows"]:
                check_arrow(board, arrow)
                arrows += 1

issues = {move: loss for move, loss in losses.items() if loss > 80}
assert not issues, f"Recheck moves below Knightlight’s good grade: {issues}"
print(f"PASS {len(lessons)} lines, {len(losses)} legal positions and reply sets, "
      f"{arrows} arrows, maximum depth-14 loss {max(losses.values())} cp "
      f"at {max(losses, key=losses.get)}")
