from __future__ import annotations

from dataclasses import dataclass
from datetime import date
import base64
import hashlib
import json
import logging
from pathlib import Path
import sys
import time
import zlib


ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from generate import (  # noqa: E402
    carve_to_unique_diverse,
    generate_board_with_baseline_uniqueness_retries,
    verify_unique,
)
from solver import SolveStatus  # noqa: E402


logger = logging.getLogger("evolmino")
MANUAL_CODE_PREFIX = "pz1_"
GENERATED_CODE_PREFIX = "pg1_"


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


def encode_manual_puzzle_code(
    *,
    rows: int,
    cols: int,
    given_squares: list[int],
    given_shaded: list[int],
    arrow_paths: list[list[int]],
) -> str:
    compact = {
        "r": int(rows),
        "c": int(cols),
        "g": [int(x) for x in given_squares],
        "s": [int(x) for x in given_shaded],
        "a": [[int(x) for x in path] for path in arrow_paths],
    }
    raw = json.dumps(compact, separators=(",", ":")).encode("utf-8")
    packed = zlib.compress(raw, level=9)
    token = base64.urlsafe_b64encode(packed).decode("ascii").rstrip("=")
    return f"{MANUAL_CODE_PREFIX}{token}"


def encode_generated_puzzle_code(
    *,
    rows: int,
    cols: int,
    min_arrows: int,
    seed: int,
    given_squares: list[int] | None = None,
    given_shaded: list[int] | None = None,
    arrow_paths: list[list[int]] | None = None,
    solution_cells: list[int] | None = None,
) -> str:
    compact = {
        "r": int(rows),
        "c": int(cols),
        "m": max(1, int(min_arrows)),
        "d": max(1, int(seed)),
    }
    if given_squares is not None and given_shaded is not None and arrow_paths is not None:
        compact["g"] = sorted({int(x) for x in given_squares})
        compact["s"] = sorted({int(x) for x in given_shaded})
        compact["a"] = [[int(x) for x in path] for path in arrow_paths]
    if solution_cells is not None:
        compact["x"] = sorted({int(x) for x in solution_cells})

    raw = json.dumps(compact, separators=(",", ":")).encode("utf-8")
    packed = zlib.compress(raw, level=9)
    token = base64.urlsafe_b64encode(packed).decode("ascii").rstrip("=")
    return f"{GENERATED_CODE_PREFIX}{token}"


def decode_generated_puzzle_code(code: str) -> dict | None:
    if not isinstance(code, str) or not code.startswith(GENERATED_CODE_PREFIX):
        return None

    token = code[len(GENERATED_CODE_PREFIX):]
    if not token:
        return None

    padded = token + ("=" * (-len(token) % 4))
    try:
        packed = base64.urlsafe_b64decode(padded.encode("ascii"))
        raw = zlib.decompress(packed)
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:
        return None

    if not isinstance(parsed, dict):
        return None

    try:
        rows = int(parsed.get("r") or 0)
        cols = int(parsed.get("c") or 0)
        min_arrows = int(parsed.get("m") or 0)
        seed = int(parsed.get("d") or 0)
    except (TypeError, ValueError):
        return None

    if rows < 4 or cols < 4 or rows > 2048 or cols > 2048:
        return None
    if min_arrows < 1 or min_arrows > 16:
        return None
    if seed < 1:
        return None

    max_cell = rows * cols

    def _normalize_cells(values: object) -> list[int] | None:
        if not isinstance(values, list):
            return None
        out: set[int] = set()
        for value in values:
            try:
                cell = int(value)
            except (TypeError, ValueError):
                return None
            if cell < 0 or cell >= max_cell:
                return None
            out.add(cell)
        return sorted(out)

    has_embedded_puzzle = any(key in parsed for key in ("g", "s", "a"))
    given_squares: list[int] = []
    given_shaded: list[int] = []
    arrow_paths: list[list[int]] = []

    if has_embedded_puzzle:
        given_squares = _normalize_cells(parsed.get("g", []))
        given_shaded = _normalize_cells(parsed.get("s", []))
        if given_squares is None or given_shaded is None:
            return None
        if set(given_squares) & set(given_shaded):
            return None

        arrow_paths_raw = parsed.get("a", [])
        if not isinstance(arrow_paths_raw, list):
            return None
        for raw_path in arrow_paths_raw:
            if not isinstance(raw_path, list) or len(raw_path) < 2:
                return None
            path: list[int] = []
            for value in raw_path:
                try:
                    cell = int(value)
                except (TypeError, ValueError):
                    return None
                if cell < 0 or cell >= max_cell:
                    return None
                path.append(cell)
            arrow_paths.append(path)

    solution_cells: list[int] = []
    if "x" in parsed:
        normalized = _normalize_cells(parsed.get("x", []))
        if normalized is None:
            return None
        solution_cells = normalized

    return {
        "rows": rows,
        "cols": cols,
        "min_arrows": min_arrows,
        "seed": seed,
        "has_embedded_puzzle": has_embedded_puzzle,
        "given_squares": given_squares,
        "given_shaded": given_shaded,
        "arrow_paths": arrow_paths,
        "solution_cells": solution_cells,
    }


def derive_generated_params_from_any_code(code: str) -> dict[str, int]:
    text = str(code or "").strip()
    digest = hashlib.sha256(text.encode("utf-8")).digest()
    size_options = [6, 8, 10, 12]
    rows = size_options[digest[0] % len(size_options)]
    cols = size_options[digest[1] % len(size_options)]
    min_arrows = 2 + (digest[2] % 4)
    seed = int.from_bytes(digest[3:11], "big") % (2**31 - 1)
    if seed <= 0:
        seed = 1
    return {
        "rows": rows,
        "cols": cols,
        "min_arrows": min_arrows,
        "seed": seed,
    }


def resolve_generated_code_params(code: str) -> dict[str, int]:
    decoded = decode_generated_puzzle_code(code)
    if decoded is not None:
        return decoded
    return derive_generated_params_from_any_code(code)


def decode_manual_puzzle_code(code: str) -> dict | None:
    if not isinstance(code, str) or not code.startswith(MANUAL_CODE_PREFIX):
        return None

    token = code[len(MANUAL_CODE_PREFIX):]
    if not token:
        return None

    padded = token + ("=" * (-len(token) % 4))
    try:
        packed = base64.urlsafe_b64decode(padded.encode("ascii"))
        raw = zlib.decompress(packed)
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:
        return None

    if not isinstance(parsed, dict):
        return None

    try:
        rows = int(parsed.get("r") or 0)
        cols = int(parsed.get("c") or 0)
    except (TypeError, ValueError):
        return None

    if rows < 4 or cols < 4 or rows > 2048 or cols > 2048:
        return None

    max_cell = rows * cols

    def _normalize_cells(values: object) -> list[int] | None:
        if not isinstance(values, list):
            return None
        out: set[int] = set()
        for value in values:
            try:
                cell = int(value)
            except (TypeError, ValueError):
                return None
            if cell < 0 or cell >= max_cell:
                return None
            out.add(cell)
        return sorted(out)

    given_squares = _normalize_cells(parsed.get("g", []))
    given_shaded = _normalize_cells(parsed.get("s", []))
    if given_squares is None or given_shaded is None:
        return None

    if set(given_squares) & set(given_shaded):
        return None

    arrow_paths_raw = parsed.get("a", [])
    if not isinstance(arrow_paths_raw, list):
        return None
    arrow_paths: list[list[int]] = []
    for raw_path in arrow_paths_raw:
        if not isinstance(raw_path, list) or len(raw_path) < 2:
            return None
        path: list[int] = []
        for value in raw_path:
            try:
                cell = int(value)
            except (TypeError, ValueError):
                return None
            if cell < 0 or cell >= max_cell:
                return None
            path.append(cell)
        arrow_paths.append(path)

    return {
        "puzzleId": code,
        "source": "custom",
        "date": None,
        "seed": 0,
        "rows": rows,
        "cols": cols,
        "givenSquares": given_squares,
        "givenShaded": given_shaded,
        "arrowPaths": arrow_paths,
    }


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
        passes=1,
        verbose=True,
    )
    t_carve = time.perf_counter()
    # Fresh model, no shared caches: independent proof the shipped clue set is unique.
    final_status = verify_unique(board, given_squares, given_shaded, time_limit=verify_time_limit)
    if final_status != SolveStatus.INFEASIBLE:
        raise RuntimeError(
            f"{log_prefix} final uniqueness check failed (status={final_status.name}, seed={used_seed})"
        )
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
