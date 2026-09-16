from __future__ import annotations

from dataclasses import dataclass
from datetime import date
import json
import logging
from pathlib import Path
import random
import sys
import time


ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from generate import (  # noqa: E402
    carve_to_unique_diverse,
    generate_board_with_baseline_uniqueness_retries,
)


logger = logging.getLogger("evolmino")


@dataclass
class DailyPuzzle:
    puzzle_date: str | None
    seed: int
    rows: int
    cols: int
    given_squares: list[int]
    given_shaded: list[int]
    arrow_paths: list[list[int]]
    solution_cells: set[int]


def seed_for_date(puzzle_date: date) -> int:
    return int(puzzle_date.strftime("%Y%m%d"))


def make_daily_puzzle_id(puzzle_date: str, rows: int, cols: int, min_arrows: int) -> str:
    return f"daily:{puzzle_date}:{rows}x{cols}:a{min_arrows}"


def make_custom_puzzle_id(rows: int, cols: int, min_arrows: int) -> str:
    token = random.SystemRandom().randrange(10**8, 10**9)
    return f"custom:{rows}x{cols}:a{min_arrows}:{token}"


def generate_puzzle(
    *,
    puzzle_date: str | None,
    rows: int,
    cols: int,
    min_arrows: int,
    verify_time_limit: float,
    seed: int,
    log_prefix: str,
) -> DailyPuzzle:
    t0 = time.perf_counter()
    logger.info("%s generation started (rows=%s cols=%s min_arrows=%s seed=%s)",
                log_prefix, rows, cols, min_arrows, seed)

    board, used_seed = generate_board_with_baseline_uniqueness_retries(
        rows,
        cols,
        target_fill=0.50,
        seed=seed,
        min_arrows=min_arrows,
        max_retries=40,
        verify_time_limit=verify_time_limit,
        verbose=False,
        min_blocks=2,
        max_block_size=5,
        p_stop_arrow=0.2,
        p_turn=0.24,
        p_stop_blocks=0.14,
        p_single_first_block=0.0,
        max_extra_blocks=1,
        block_count_noise=True,
        param_noise=True,
    )
    t_board = time.perf_counter()
    logger.info("%s board generated in %.2fs (seed=%s, arrows=%s)",
                log_prefix, t_board - t0, used_seed, len(board.arrows))

    given_squares, given_shaded, unresolved = carve_to_unique_diverse(
        board,
        time_limit_per_check=min(verify_time_limit, 8.0),
        max_checks=None,
        passes=2,
        verbose=True,
    )
    t_carve = time.perf_counter()
    logger.info(
        "%s carve finished in %.2fs (clues=%s unresolved=%s total=%.2fs)",
        log_prefix,
        t_carve - t_board,
        len(given_squares) + len(given_shaded),
        unresolved,
        t_carve - t0,
    )

    return DailyPuzzle(
        puzzle_date=puzzle_date,
        seed=used_seed,
        rows=board.m,
        cols=board.n,
        given_squares=sorted(given_squares),
        given_shaded=sorted(given_shaded),
        arrow_paths=[list(p.path) for p in board.arrows],
        solution_cells=set(board.squares()),
    )


def puzzle_to_payload(puzzle: DailyPuzzle, puzzle_id: str, source: str) -> dict:
    return {
        "puzzleId": puzzle_id,
        "source": source,
        "date": puzzle.puzzle_date,
        "seed": puzzle.seed,
        "rows": puzzle.rows,
        "cols": puzzle.cols,
        "givenSquares": puzzle.given_squares,
        "givenShaded": puzzle.given_shaded,
        "arrowPaths": puzzle.arrow_paths,
    }


def serialize_payload(payload: dict) -> str:
    return json.dumps(payload, separators=(",", ":"))


def deserialize_payload(payload_json: str) -> dict:
    return json.loads(payload_json)


def serialize_solution(solution_cells: set[int]) -> str:
    return json.dumps(sorted(solution_cells), separators=(",", ":"))


def deserialize_solution(solution_json: str) -> set[int]:
    return set(int(x) for x in json.loads(solution_json))


def _neighbors(idx: int, rows: int, cols: int) -> list[int]:
    r, c = divmod(idx, cols)
    out: list[int] = []
    if r > 0:
        out.append(idx - cols)
    if r + 1 < rows:
        out.append(idx + cols)
    if c > 0:
        out.append(idx - 1)
    if c + 1 < cols:
        out.append(idx + 1)
    return out


def _components(cells: set[int], rows: int, cols: int) -> list[set[int]]:
    remaining = set(cells)
    parts: list[set[int]] = []
    while remaining:
        start = remaining.pop()
        stack = [start]
        comp = {start}
        while stack:
            cur = stack.pop()
            for nb in _neighbors(cur, rows, cols):
                if nb in remaining:
                    remaining.remove(nb)
                    comp.add(nb)
                    stack.append(nb)
        parts.append(comp)
    return parts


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


def _dedupe_issues(issues: list[dict]) -> list[dict]:
    seen: set[tuple[str, tuple[int, ...], str]] = set()
    out: list[dict] = []
    for issue in issues:
        cells = tuple(sorted(set(int(c) for c in issue.get("cells", []))))
        key = (str(issue.get("code", "")), cells, str(issue.get("message", "")))
        if key in seen:
            continue
        seen.add(key)
        out.append({
            "code": issue.get("code"),
            "message": issue.get("message"),
            "cells": list(cells),
        })
    return out


def validate_submission(payload: dict, submitted: set[int]) -> list[dict]:
    grouped: dict[str, list[dict]] = {
        "clue": [],
        "anchor": [],
        "block_count": [],
        "shape": [],
    }

    rows = int(payload["rows"])
    cols = int(payload["cols"])
    given_squares = set(int(x) for x in payload.get("givenSquares", []))
    given_shaded = set(int(x) for x in payload.get("givenShaded", []))
    arrow_paths = [[int(x) for x in path] for path in payload.get("arrowPaths", [])]

    missing_forced = sorted(given_squares - submitted)
    if missing_forced:
        grouped["clue"].append({
            "code": "missing_given_square",
            "message": f"You removed {len(missing_forced)} given square clue cell(s), which must stay filled.",
            "cells": missing_forced,
        })

    forbidden_filled = sorted(given_shaded & submitted)
    if forbidden_filled:
        grouped["clue"].append({
            "code": "filled_given_shaded",
            "message": f"You filled {len(forbidden_filled)} shaded clue cell(s), which must stay empty.",
            "cells": forbidden_filled,
        })

    path_owner: dict[int, int] = {}
    path_pos: list[dict[int, int]] = []
    for arrow_idx, path in enumerate(arrow_paths):
        pos = {cell: i for i, cell in enumerate(path)}
        path_pos.append(pos)
        for cell in path:
            path_owner[cell] = arrow_idx

    comps = _components(submitted, rows, cols)
    arrow_blocks: list[list[tuple[int, set[int]]]] = [[] for _ in arrow_paths]

    for comp in comps:
        path_cells = [cell for cell in comp if cell in path_owner]
        if not path_cells:
            grouped["anchor"].append({
                "code": "block_without_arrow",
                "message": "A block is not on an arrow. Every block must include one arrow-path anchor cell.",
                "cells": sorted(comp),
            })
            continue
        if len(path_cells) > 1:
            grouped["anchor"].append({
                "code": "block_multiple_anchors",
                "message": "A block touches multiple arrow cells. Each block must include exactly one arrow anchor.",
                "cells": sorted(comp),
            })
            continue

        anchor = path_cells[0]
        arrow_idx = path_owner[anchor]
        anchor_order = path_pos[arrow_idx][anchor]
        arrow_blocks[arrow_idx].append((anchor_order, comp))

    for arrow_idx, blocks in enumerate(arrow_blocks):
        if len(blocks) < 2:
            touched_cells = sorted({cell for _, comp in blocks for cell in comp})
            if not touched_cells:
                touched_cells = arrow_paths[arrow_idx][:]
            grouped["block_count"].append({
                "code": "arrow_too_few_blocks",
                "message": f"Arrow {arrow_idx + 1} has fewer than two blocks touching it.",
                "cells": touched_cells,
            })
            continue

        blocks.sort(key=lambda item: item[0])
        for i in range(1, len(blocks)):
            prev = blocks[i - 1][1]
            curr = blocks[i][1]
            if not _is_prev_plus_one_by_translation(prev, curr, cols):
                grouped["shape"].append({
                    "code": "shape_not_plus_one",
                    "message": (
                        f"Arrow {arrow_idx + 1}: block {i + 1} is not the previous block shifted and grown by 1 cell."
                    ),
                    "cells": sorted(prev | curr),
                })
                break

    # Sequential feedback: only show one issue group at a time,
    # from most foundational -> most advanced.
    for key in ("clue", "anchor", "block_count", "shape"):
        if grouped[key]:
            return _dedupe_issues(grouped[key])

    return []


def check_submission(payload: dict, solution_cells: set[int] | None, filled_cells: list[int]) -> dict:
    submitted = set(int(x) for x in filled_cells)
    issues = validate_submission(payload, submitted)
    exact_match = True if solution_cells is None else submitted == solution_cells
    return {
        "correct": exact_match and not issues,
        "expectedCount": len(solution_cells) if solution_cells is not None else len(submitted),
        "submittedCount": len(submitted),
        "issues": issues,
    }
