from __future__ import annotations

from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import threading

from .evolmino_service import (
    board_fingerprint,
    encode_generated_puzzle_code,
    generate_puzzle,
    puzzle_to_payload,
    seed_for_daily_stage,
)
from .time_utils import today_et


_CACHE_FORMAT_VERSION = 1
_process_lock = threading.Lock()

# Minimum days before a daily board (or any rotation/reflection of it) may be
# served again, per board size. Sizes not listed fall back to the default.
_REPEAT_COOLDOWN_DAYS = {6: 365, 7: 730, 8: 1095}
_DEFAULT_REPEAT_COOLDOWN_DAYS = 365


def _arrows_at_least(count: int):
    return lambda board: len(board.arrows) >= count


def _arrow_with_shapes_at_least(count: int):
    return lambda board: any(len(arrow.blocks) >= count for arrow in board.arrows)


def _all_of(*checks):
    return lambda board: all(check(board) for check in checks)


# Board-structure preferences per size, most wanted first. Each cooldown round
# tries every tier in order; the final None tier accepts any board so the
# daily can never fail to generate. Sizes not listed accept any board.
_STRUCTURE_TIERS = {
    8: [
        ("3+ arrows, one with 3+ shapes", _all_of(_arrows_at_least(3), _arrow_with_shapes_at_least(3))),
        ("3+ arrows", _arrows_at_least(3)),
        ("2 arrows, one with 3+ shapes", _all_of(_arrows_at_least(2), _arrow_with_shapes_at_least(3))),
        ("any", None),
    ],
}
_ANY_STRUCTURE = [("any", None)]


@contextmanager
def _file_lock(lock_path: Path):
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    handle = lock_path.open("a+", encoding="utf-8")
    try:
        try:
            import fcntl  # type: ignore
        except Exception:
            fcntl = None
        if fcntl is not None:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        try:
            if "fcntl" in locals() and fcntl is not None:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        finally:
            handle.close()


def _cache_document_path(cache_path: str | os.PathLike[str]) -> Path:
    return Path(cache_path)


def _cache_lock_path(cache_path: str | os.PathLike[str]) -> Path:
    path = _cache_document_path(cache_path)
    return path.with_suffix(path.suffix + ".lock")


def _default_document() -> dict:
    return {
        "version": _CACHE_FORMAT_VERSION,
        "updatedAt": None,
        "days": {},
        "history": {},
    }


def _read_document_unlocked(cache_path: str | os.PathLike[str]) -> dict:
    path = _cache_document_path(cache_path)
    if not path.exists():
        return _default_document()
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return _default_document()

    if not isinstance(payload, dict):
        return _default_document()

    raw_days = payload.get("days")
    if not isinstance(raw_days, dict):
        raw_days = {}

    raw_history = payload.get("history")
    if not isinstance(raw_history, dict):
        raw_history = {}

    return {
        "version": _CACHE_FORMAT_VERSION,
        "updatedAt": payload.get("updatedAt"),
        "days": raw_days,
        "history": {str(fp): str(day) for fp, day in raw_history.items()},
    }


def _write_document_unlocked(cache_path: str | os.PathLike[str], document: dict) -> None:
    path = _cache_document_path(cache_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_suffix(path.suffix + ".tmp")
    text = json.dumps(document, separators=(",", ":"), sort_keys=True)
    temp_path.write_text(text, encoding="utf-8")
    os.replace(temp_path, path)


def _normalize_entry(raw: object) -> dict | None:
    if not isinstance(raw, dict):
        return None
    payload = raw.get("payload")
    if not isinstance(payload, dict):
        return None

    solution_raw = raw.get("solution")
    if not isinstance(solution_raw, list):
        return None

    solution_values: set[int] = set()
    for cell in solution_raw:
        try:
            solution_values.add(int(cell))
        except (TypeError, ValueError):
            return None

    return {
        "payload": payload,
        "solution": solution_values,
    }


def _entries_from_json(raw_entries: object) -> list[dict]:
    if not isinstance(raw_entries, list):
        return []

    entries: list[dict] = []
    for raw in raw_entries:
        normalized = _normalize_entry(raw)
        if normalized is not None:
            entries.append(normalized)
    return entries


def _entries_to_json(entries: list[dict]) -> list[dict]:
    out: list[dict] = []
    for entry in entries:
        payload = entry.get("payload") if isinstance(entry, dict) else None
        solution = entry.get("solution") if isinstance(entry, dict) else None
        if not isinstance(payload, dict) or not isinstance(solution, set):
            continue
        out.append(
            {
                "payload": payload,
                "solution": sorted(int(cell) for cell in solution),
            }
        )
    return out


def _load_entries_for_date_unlocked(cache_path: str | os.PathLike[str], puzzle_date: str) -> list[dict] | None:
    document = _read_document_unlocked(cache_path)
    raw_days = document.get("days") if isinstance(document, dict) else {}
    if not isinstance(raw_days, dict):
        return None

    raw_entries = raw_days.get(puzzle_date)
    if raw_entries is None:
        return None

    entries = _entries_from_json(raw_entries)
    if not entries:
        return None
    return entries


def _write_entries_for_dates_unlocked(
    cache_path: str | os.PathLike[str],
    by_date: dict[str, list[dict]],
    history: dict[str, str],
) -> None:
    now = datetime.now(timezone.utc).isoformat()
    document = {
        "version": _CACHE_FORMAT_VERSION,
        "updatedAt": now,
        "days": {
            day: _entries_to_json(entries)
            for day, entries in sorted(by_date.items())
        },
        # Kept forever (days outside the window are pruned) so repeats can be
        # detected long after a day has left the cache.
        "history": dict(sorted(history.items())),
    }
    _write_document_unlocked(cache_path, document)


def cached_daily_dates(cache_path: str | os.PathLike[str]) -> list[str]:
    with _process_lock:
        with _file_lock(_cache_lock_path(cache_path)):
            document = _read_document_unlocked(cache_path)
            days = document.get("days") if isinstance(document, dict) else {}
            if not isinstance(days, dict):
                return []
            return sorted(str(value) for value in days.keys())


def load_cached_daily_entries(cache_path: str | os.PathLike[str], puzzle_date: str) -> list[dict] | None:
    with _process_lock:
        with _file_lock(_cache_lock_path(cache_path)):
            return _load_entries_for_date_unlocked(cache_path, puzzle_date)


def find_cached_daily_entry_by_puzzle_id(
    cache_path: str | os.PathLike[str],
    puzzle_id: str,
    *,
    puzzle_date: str | None = None,
) -> dict | None:
    target_id = str(puzzle_id or "").strip()
    if not target_id:
        return None

    with _process_lock:
        with _file_lock(_cache_lock_path(cache_path)):
            if puzzle_date:
                entries = _load_entries_for_date_unlocked(cache_path, puzzle_date)
                if entries:
                    for entry in entries:
                        payload = entry.get("payload", {})
                        if str(payload.get("puzzleId") or "") == target_id:
                            return entry
                return None

            document = _read_document_unlocked(cache_path)
            raw_days = document.get("days") if isinstance(document, dict) else {}
            if not isinstance(raw_days, dict):
                return None

            for raw_entries in raw_days.values():
                for entry in _entries_from_json(raw_entries):
                    payload = entry.get("payload", {})
                    if str(payload.get("puzzleId") or "") == target_id:
                        return entry
    return None


def _record_history(history: dict[str, str], fingerprint: str, puzzle_date: str) -> None:
    previous = history.get(fingerprint)
    if previous is None or previous < puzzle_date:
        history[fingerprint] = puzzle_date


def _history_from_days(raw_days: dict) -> dict[str, str]:
    history: dict[str, str] = {}
    for day, raw_entries in raw_days.items():
        for entry in _entries_from_json(raw_entries):
            payload = entry["payload"]
            try:
                fingerprint = board_fingerprint(
                    int(payload["rows"]),
                    int(payload["cols"]),
                    payload["arrowPaths"],
                    entry["solution"],
                )
            except (KeyError, TypeError, ValueError):
                continue
            _record_history(history, fingerprint, str(day))
    return history


def _entry_size(entry: dict) -> int | None:
    payload = entry.get("payload", {})
    try:
        rows, cols = int(payload["rows"]), int(payload["cols"])
    except (KeyError, TypeError, ValueError):
        return None
    return rows if rows == cols else None


def _cooldown_rounds(cooldown: int) -> list[int]:
    # Full cooldown first; if no fresh board turns up, halve it each round
    # down to 0 so the daily never fails, it just repeats the least recent board.
    rounds = []
    while cooldown > 0:
        rounds.append(cooldown)
        cooldown //= 2
    rounds.append(0)
    return rounds


def generate_daily_entries(
    puzzle_date: str,
    *,
    daily_sizes: list[int],
    daily_min_arrows: int,
    verify_time_limit: float,
    history: dict[str, str] | None = None,
    reuse_entries: list[dict] | None = None,
) -> list[dict]:
    """Generate one entry per size. Boards in `reuse_entries` whose size is
    still wanted are kept as-is (only their stage index/label is updated)."""
    try:
        target_day = date.fromisoformat(puzzle_date)
    except ValueError:
        target_day = today_et()
    if history is None:
        history = {}

    reusable: dict[int, dict] = {}
    for entry in reuse_entries or []:
        size = _entry_size(entry)
        if size is not None:
            reusable.setdefault(size, entry)

    out: list[dict] = []
    for index, size in enumerate([max(4, int(v)) for v in daily_sizes]):
        rows = size
        cols = size
        min_arrows = max(1, int(daily_min_arrows))

        kept = reusable.pop(size, None)
        if kept is not None:
            out.append(
                {
                    "payload": {**kept["payload"], "stageIndex": index, "stageLabel": f"{rows}×{cols}"},
                    "solution": kept["solution"],
                }
            )
            continue
        cooldown = _REPEAT_COOLDOWN_DAYS.get(size, _DEFAULT_REPEAT_COOLDOWN_DAYS)
        # Sizes without tiers keep the exact attempt sequence (and so seeds) they always had.
        plan = [
            (window, tier_name, structure_ok)
            for window in _cooldown_rounds(cooldown)
            for tier_name, structure_ok in _STRUCTURE_TIERS.get(size, _ANY_STRUCTURE)
        ]

        puzzle = None
        for attempt, (window, tier_name, structure_ok) in enumerate(plan):
            def board_filter(board, window=window, structure_ok=structure_ok) -> bool:
                if structure_ok is not None and not structure_ok(board):
                    return False
                if window <= 0:
                    return True
                fingerprint = board_fingerprint(
                    board.m, board.n, [arrow.path for arrow in board.arrows], board.squares()
                )
                last_used = history.get(fingerprint)
                if last_used is None:
                    return True
                return abs((target_day - date.fromisoformat(last_used)).days) >= window

            needs_filter = window > 0 or structure_ok is not None
            try:
                puzzle = generate_puzzle(
                    puzzle_date=puzzle_date,
                    rows=rows,
                    cols=cols,
                    min_arrows=min_arrows,
                    verify_time_limit=verify_time_limit,
                    seed=seed_for_daily_stage(target_day.isoformat(), size, attempt),
                    log_prefix=f"[daily-cache {puzzle_date} {size}x{size} tier={tier_name!r} cooldown={window}]",
                    board_filter=board_filter if needs_filter else None,
                )
                break
            except RuntimeError:
                if attempt == len(plan) - 1:
                    raise

        _record_history(
            history,
            board_fingerprint(puzzle.rows, puzzle.cols, puzzle.arrow_paths, puzzle.solution_cells),
            target_day.isoformat(),
        )
        puzzle_id = encode_generated_puzzle_code(
            rows=puzzle.rows,
            cols=puzzle.cols,
            min_arrows=min_arrows,
            seed=puzzle.seed,
            given_squares=puzzle.given_squares,
            given_shaded=puzzle.given_shaded,
            arrow_paths=puzzle.arrow_paths,
            solution_cells=sorted(puzzle.solution_cells),
        )
        out.append(
            {
                "payload": {
                    **puzzle_to_payload(puzzle, puzzle_id=puzzle_id, source="daily"),
                    "stageIndex": index,
                    "stageLabel": f"{rows}×{cols}",
                },
                "solution": set(puzzle.solution_cells),
            }
        )
    return out


def prewarm_cached_daily_entries(
    cache_path: str | os.PathLike[str],
    *,
    start_date: date,
    days: int,
    daily_sizes: list[int],
    daily_min_arrows: int,
    verify_time_limit: float,
) -> int:
    window_days = max(1, int(days))
    targets = [
        (start_date + timedelta(days=offset)).isoformat()
        for offset in range(window_days)
    ]

    wanted_sizes = [max(4, int(v)) for v in daily_sizes]
    today = today_et().isoformat()

    generated = 0
    by_date: dict[str, list[dict]] = {}
    with _process_lock:
        with _file_lock(_cache_lock_path(cache_path)):
            document = _read_document_unlocked(cache_path)
            raw_days = document.get("days") if isinstance(document, dict) else {}
            if not isinstance(raw_days, dict):
                raw_days = {}

            # Stored history, plus every day still in the cache (backfills
            # caches written before history existed).
            history = dict(document.get("history") or {})
            for fingerprint, day in _history_from_days(raw_days).items():
                _record_history(history, fingerprint, day)

            for target in targets:
                existing_entries = _entries_from_json(raw_days.get(target))
                if existing_entries:
                    existing_sizes = [_entry_size(entry) for entry in existing_entries]
                    # Today and earlier are never rebuilt, so a size change
                    # can't swap boards under players mid-challenge.
                    if existing_sizes == wanted_sizes or target <= today:
                        by_date[target] = existing_entries
                        continue

                by_date[target] = generate_daily_entries(
                    target,
                    daily_sizes=daily_sizes,
                    daily_min_arrows=daily_min_arrows,
                    verify_time_limit=verify_time_limit,
                    history=history,
                    reuse_entries=existing_entries,
                )
                generated += 1

            _write_entries_for_dates_unlocked(cache_path, by_date, history)

    return generated
