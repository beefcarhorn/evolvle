from __future__ import annotations

from dataclasses import dataclass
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


def seed_for_daily_stage(puzzle_date: str, size: int, attempt: int = 0) -> int:
    # Hashed rather than YYYYMMDD so a day's seed retries (base, base+1, ...)
    # can never walk into a neighbouring day's seeds and regenerate its board.
    # 48 bits keeps overlapping retry ranges vanishingly rare while staying
    # well under JavaScript's 2**53 safe-integer limit for the payload.
    digest = hashlib.sha256(f"evolvle:{puzzle_date}:{size}:{attempt}".encode("utf-8")).digest()
    return 1 + int.from_bytes(digest[:6], "big") % (2**48 - 1_000)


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
    board_filter=None,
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
        board_filter=board_filter,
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


def board_fingerprint(rows: int, cols: int, arrow_paths: list[list[int]], solution_cells) -> str:
    """
    Identity of a puzzle's board (arrows + solution), independent of which
    clues carving kept. Canonical over the 8 whole-board rotations/reflections:
    transforming the entire board moves every shape the same way, so
    translation-only shape relations are preserved and players see the same
    puzzle. (This is only for repeat detection, never for shape matching.)
    """
    cells = [(int(i) // cols, int(i) % cols) for i in solution_cells]
    paths = [[(int(i) // cols, int(i) % cols) for i in path] for path in arrow_paths]
    m, n = rows, cols
    transforms = [
        (m, n, lambda r, c: (r, c)),
        (m, n, lambda r, c: (r, n - 1 - c)),
        (m, n, lambda r, c: (m - 1 - r, c)),
        (m, n, lambda r, c: (m - 1 - r, n - 1 - c)),
        (n, m, lambda r, c: (c, r)),
        (n, m, lambda r, c: (c, m - 1 - r)),
        (n, m, lambda r, c: (n - 1 - c, r)),
        (n, m, lambda r, c: (n - 1 - c, m - 1 - r)),
    ]
    forms = []
    for tr, tc, f in transforms:
        def index(rc):
            r, c = f(*rc)
            return r * tc + c
        forms.append((
            tr,
            tc,
            tuple(sorted(tuple(index(rc) for rc in path) for path in paths)),
            tuple(sorted(index(rc) for rc in cells)),
        ))
    canonical = min(forms)
    digest = hashlib.sha256(repr(canonical).encode("utf-8")).hexdigest()[:24]
    return f"{min(m, n)}x{max(m, n)}:{digest}"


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


