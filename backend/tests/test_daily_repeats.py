"""Run from backend/: python3 -m unittest tests.test_daily_repeats -v"""
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from types import SimpleNamespace  # noqa: E402

from app.daily_cache import _STRUCTURE_TIERS, _cooldown_rounds, _history_from_days, generate_daily_entries  # noqa: E402
from app.evolmino_service import board_fingerprint, seed_for_daily_stage  # noqa: E402

# A real 6x6 daily that was served on both 2026-10-25 and 2026-10-26 under the
# old YYYYMMDD seeding (both days landed on seed 20261029).
OLD_DUPLICATE_6X6 = {
    "rows": 6,
    "cols": 6,
    "arrowPaths": [[27, 21, 15], [19, 18, 12, 6]],
    "solution": [0, 1, 3, 6, 7, 9, 14, 15, 16, 18, 24, 25, 27, 32, 33, 34],
}


def _rotate(rows, cols, paths, cells):
    # 90 degrees clockwise: (r, c) -> (c, rows - 1 - r) on a cols x rows board.
    f = lambda i: (i % cols) * rows + (rows - 1 - i // cols)
    return cols, rows, [[f(i) for i in p] for p in paths], [f(i) for i in cells]


def _mirror(rows, cols, paths, cells):
    f = lambda i: (i // cols) * cols + (cols - 1 - i % cols)
    return rows, cols, [[f(i) for i in p] for p in paths], [f(i) for i in cells]


def _all_symmetries(rows, cols, paths, cells):
    out = []
    state = (rows, cols, paths, cells)
    for _ in range(4):
        out.append(state)
        out.append(_mirror(*state))
        state = _rotate(*state)
    return out


def _daily(puzzle_date, sizes, history):
    return generate_daily_entries(
        puzzle_date,
        daily_sizes=sizes,
        daily_min_arrows=2,
        verify_time_limit=10.0,
        history=history,
    )


def _entry_fingerprint(entry):
    payload = entry["payload"]
    return board_fingerprint(payload["rows"], payload["cols"], payload["arrowPaths"], entry["solution"])


class FingerprintTests(unittest.TestCase):
    def test_rotations_and_reflections_match(self):
        base = (OLD_DUPLICATE_6X6["rows"], OLD_DUPLICATE_6X6["cols"],
                OLD_DUPLICATE_6X6["arrowPaths"], OLD_DUPLICATE_6X6["solution"])
        expected = board_fingerprint(*base)
        variants = _all_symmetries(*base)
        self.assertEqual(len({repr(v) for v in variants}), 8)
        for variant in variants:
            self.assertEqual(board_fingerprint(*variant), expected)

    def test_non_square_symmetries_match(self):
        base = (4, 6, [[0, 1, 2, 8], [23, 17, 11]], [3, 4, 9, 15, 20])
        expected = board_fingerprint(*base)
        for variant in _all_symmetries(*base):
            self.assertEqual(board_fingerprint(*variant), expected)

    def test_arrow_order_does_not_matter(self):
        p = OLD_DUPLICATE_6X6
        self.assertEqual(
            board_fingerprint(6, 6, p["arrowPaths"], p["solution"]),
            board_fingerprint(6, 6, list(reversed(p["arrowPaths"])), p["solution"]),
        )

    def test_similar_boards_differ(self):
        p = OLD_DUPLICATE_6X6
        base = board_fingerprint(6, 6, p["arrowPaths"], p["solution"])
        moved_square = [c for c in p["solution"] if c != 34] + [35]
        self.assertNotEqual(base, board_fingerprint(6, 6, p["arrowPaths"], moved_square))
        # Arrow direction is part of the puzzle.
        reversed_arrow = [list(reversed(p["arrowPaths"][0])), p["arrowPaths"][1]]
        self.assertNotEqual(base, board_fingerprint(6, 6, reversed_arrow, p["solution"]))
        self.assertNotEqual(base, board_fingerprint(7, 7, p["arrowPaths"], p["solution"]))

    def test_backfill_detects_old_duplicate(self):
        entry = {
            "payload": {
                "rows": 6,
                "cols": 6,
                "arrowPaths": OLD_DUPLICATE_6X6["arrowPaths"],
            },
            "solution": OLD_DUPLICATE_6X6["solution"],
        }
        history = _history_from_days({"2026-10-25": [entry], "2026-10-26": [entry]})
        self.assertEqual(list(history.values()), ["2026-10-26"])


class SeedTests(unittest.TestCase):
    def test_retry_ranges_never_overlap_across_days(self):
        # Each generate_puzzle call walks seed, seed+1, ... seed+39. Those ranges
        # must not overlap between any two days/sizes/rounds over two years.
        start = date(2026, 10, 1)
        seeds = sorted(
            seed_for_daily_stage((start + timedelta(days=d)).isoformat(), size, attempt)
            for d in range(730)
            for size in (6, 7, 8)
            for attempt in range(3)
        )
        for lo, hi in zip(seeds, seeds[1:]):
            self.assertGreaterEqual(hi - lo, 40)

    def test_seed_is_deterministic(self):
        self.assertEqual(seed_for_daily_stage("2026-10-20", 6, 0), seed_for_daily_stage("2026-10-20", 6, 0))
        self.assertGreaterEqual(seed_for_daily_stage("2026-10-20", 6, 0), 1)

    def test_cooldown_rounds_end_at_zero(self):
        self.assertEqual(_cooldown_rounds(365), [365, 182, 91, 45, 22, 11, 5, 2, 1, 0])
        self.assertEqual(_cooldown_rounds(0), [0])


class DailyRepeatTests(unittest.TestCase):
    def test_recent_board_is_rejected(self):
        first = _daily("2026-10-19", [6], {})
        fingerprint = _entry_fingerprint(first[0])
        # Same date again, but its own board is now "used yesterday": it must pick another.
        again = _daily("2026-10-19", [6], {fingerprint: "2026-10-18"})
        self.assertNotEqual(_entry_fingerprint(again[0]), fingerprint)

    def test_board_outside_cooldown_is_allowed(self):
        first = _daily("2026-10-19", [6], {})
        fingerprint = _entry_fingerprint(first[0])
        again = _daily("2026-10-19", [6], {fingerprint: "2024-01-01"})
        self.assertEqual(_entry_fingerprint(again[0]), fingerprint)

    def test_known_collision_dates_now_differ(self):
        # Old scheme: 6x6 repeated on 10-19/10-20, 8x8 repeated on 10-20/10-21.
        history = {}
        seen = {6: [], 8: []}
        for day in ("2026-10-19", "2026-10-20", "2026-10-21"):
            for entry in _daily(day, [6, 8], history):
                seen[entry["payload"]["rows"]].append(_entry_fingerprint(entry))
        for size, fingerprints in seen.items():
            self.assertEqual(len(set(fingerprints)), len(fingerprints), size)
        self.assertEqual(len(history), 6)



def _fake_board(*shapes_per_arrow):
    return SimpleNamespace(arrows=[SimpleNamespace(blocks=[[0]] * n) for n in shapes_per_arrow])


class StructureTierTests(unittest.TestCase):
    def _first_tier(self, board):
        for name, check in _STRUCTURE_TIERS[8]:
            if check is None or check(board):
                return name

    def test_eight_by_eight_tier_order(self):
        self.assertEqual(self._first_tier(_fake_board(2, 3, 2)), "3+ arrows, one with 3+ shapes")
        self.assertEqual(self._first_tier(_fake_board(2, 2, 2)), "3+ arrows")
        self.assertEqual(self._first_tier(_fake_board(2, 3)), "2 arrows, one with 3+ shapes")
        self.assertEqual(self._first_tier(_fake_board(2, 2)), "any")

    def test_eight_by_eight_always_has_a_fallback(self):
        self.assertIsNone(_STRUCTURE_TIERS[8][-1][1])


if __name__ == "__main__":
    unittest.main()
