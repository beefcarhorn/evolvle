"""Run from backend/: python3 -m unittest discover -s tests -v"""
import random
import sys
import unittest
from pathlib import Path

from ortools.sat.python import cp_model

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from app.evolmino_service import generate_puzzle  # noqa: E402
from generate import make_checker, verify_unique  # noqa: E402
from solver import EvolominoCP, SolveStatus  # noqa: E402


def _to_coords(cells: set[int], cols: int) -> set[tuple[int, int]]:
    return {(idx // cols, idx % cols) for idx in cells}


def _is_prev_plus_one_by_translation(prev_cells: set[int], curr_cells: set[int], cols: int) -> bool:
    if len(curr_cells) != len(prev_cells) + 1:
        return False

    prev_coords = _to_coords(prev_cells, cols)
    curr_coords = _to_coords(curr_cells, cols)

    for pr, pc in prev_coords:
        for cr, cc in curr_coords:
            dr, dc = cr - pr, cc - pc
            translated = {(r + dr, c + dc) for (r, c) in prev_coords}
            if translated.issubset(curr_coords):
                return True
    return False

SEEDS = [20261012, 20261013, 21261016]


def _generate(seed, size=6):
    return generate_puzzle(puzzle_date=None, rows=size, cols=size, min_arrows=2,
                           verify_time_limit=10.0, seed=seed, log_prefix="[test]")


class _BoardStub:
    def __init__(self, puzzle):
        self.m, self.n = puzzle.rows, puzzle.cols
        self.size = self.m * self.n
        self.arrows = [type("A", (), {"path": p})() for p in puzzle.arrow_paths]
        self._squares = set(puzzle.solution_cells)

    def squares(self):
        return set(self._squares)


class GeneratedPuzzleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.puzzles = {seed: _generate(seed) for seed in SEEDS}

    def test_puzzle_is_unique_fresh_model(self):
        for seed, p in self.puzzles.items():
            status = verify_unique(_BoardStub(p), set(p.given_squares), set(p.given_shaded), time_limit=60)
            self.assertEqual(status, SolveStatus.INFEASIBLE, seed)

    def test_clues_are_minimal(self):
        # Carving is greedy-to-fixpoint: removing any remaining clue must break uniqueness.
        seed = SEEDS[0]
        p = self.puzzles[seed]
        board = _BoardStub(p)
        for cell in p.given_squares + p.given_shaded:
            squares = set(p.given_squares) - {cell}
            shaded = set(p.given_shaded) - {cell}
            status = verify_unique(board, squares, shaded, time_limit=60)
            self.assertEqual(status, SolveStatus.FEASIBLE, (seed, cell))

    def test_given_clues_match_solution(self):
        for p in self.puzzles.values():
            self.assertTrue(set(p.given_squares) <= p.solution_cells)
            self.assertFalse(set(p.given_shaded) & p.solution_cells)
            path_cells = {c for path in p.arrow_paths for c in path}
            self.assertFalse(set(p.given_shaded) & path_cells)

    def test_same_seed_same_puzzle(self):
        seed = SEEDS[0]
        again = _generate(seed)
        first = self.puzzles[seed]
        self.assertEqual(again.given_squares, first.given_squares)
        self.assertEqual(again.given_shaded, first.given_shaded)
        self.assertEqual(again.arrow_paths, first.arrow_paths)
        self.assertEqual(again.solution_cells, first.solution_cells)


class UniquenessCheckerTests(unittest.TestCase):
    def test_checker_agrees_with_fresh_model(self):
        p = _generate(SEEDS[1])
        board = _BoardStub(p)
        cp = EvolominoCP(board.m, board.n, [a.path for a in board.arrows])
        reference = [1 if i in p.solution_cells else 0 for i in range(board.size)]
        checker = make_checker(board)
        path_cells = {c for path in p.arrow_paths for c in path}
        clueable = [i for i in range(board.size) if not (i in path_cells and reference[i] == 0)]
        rng = random.Random(7)
        for _ in range(25):
            clues = rng.sample(clueable, rng.randint(0, len(clueable)))
            given = {i: reference[i] for i in clues}
            expected = cp.has_alternate_solution(given, reference, time_limit=60)
            self.assertEqual(checker.check(given, time_limit=60), expected, sorted(clues))
        self.assertGreater(checker.solver_calls, 0)


def _all_solutions(cp, given, compact, cap=150):
    model, x = cp.build_model(given, compact=compact)
    found = set()
    while len(found) < cap:
        solver = cp_model.CpSolver()
        solver.parameters.num_workers = 8
        status = solver.Solve(model)
        if status == cp_model.INFEASIBLE:
            return found
        assert status in (cp_model.OPTIMAL, cp_model.FEASIBLE), status
        sol = tuple(solver.Value(v) for v in x)
        found.add(sol)
        model.AddBoolOr([v.Not() if bit else v for v, bit in zip(x, sol)])
    return None


class CompactModelTests(unittest.TestCase):
    def test_same_solution_set_as_paper_model(self):
        rng = random.Random(3)
        compared = 0
        for seed in SEEDS:
            p = _generate(seed)
            cp = EvolominoCP(p.rows, p.cols, p.arrow_paths)
            for frac in (0.3, 0.45):
                given = {i: int(i in p.solution_cells)
                         for i in range(p.rows * p.cols) if rng.random() < frac}
                original = _all_solutions(cp, given, compact=False)
                if original is None:
                    continue
                self.assertEqual(_all_solutions(cp, given, compact=True), original, (seed, frac))
                compared += 1
        self.assertGreater(compared, 0)


class TranslationOnlyTests(unittest.TestCase):
    COLS = 10

    def cells(self, coords):
        return {r * self.COLS + c for r, c in coords}

    def test_translated_plus_one_matches(self):
        l_tromino = self.cells([(0, 0), (1, 0), (1, 1)])
        grown = self.cells([(3, 4), (4, 4), (4, 5), (4, 6)])
        self.assertTrue(_is_prev_plus_one_by_translation(l_tromino, grown, self.COLS))

    def test_rotated_shape_does_not_match(self):
        horizontal = self.cells([(0, 0), (0, 1)])
        vertical_plus_one = self.cells([(3, 3), (4, 3), (5, 3)])
        self.assertFalse(_is_prev_plus_one_by_translation(horizontal, vertical_plus_one, self.COLS))

    def test_reflected_shape_does_not_match(self):
        l_tromino = self.cells([(0, 0), (1, 0), (1, 1)])
        mirrored_plus_one = self.cells([(3, 5), (4, 5), (4, 4), (2, 5)])
        self.assertFalse(_is_prev_plus_one_by_translation(l_tromino, mirrored_plus_one, self.COLS))


if __name__ == "__main__":
    unittest.main()
