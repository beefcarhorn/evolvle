from __future__ import annotations

from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import threading

from .evolmino_service import encode_generated_puzzle_code, generate_puzzle, puzzle_to_payload, seed_for_date
from .time_utils import today_et


_CACHE_FORMAT_VERSION = 1
_process_lock = threading.Lock()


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

    return {
        "version": _CACHE_FORMAT_VERSION,
        "updatedAt": payload.get("updatedAt"),
        "days": raw_days,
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


def _write_entries_for_dates_unlocked(cache_path: str | os.PathLike[str], by_date: dict[str, list[dict]]) -> None:
    now = datetime.now(timezone.utc).isoformat()
    document = {
        "version": _CACHE_FORMAT_VERSION,
        "updatedAt": now,
        "days": {
            day: _entries_to_json(entries)
            for day, entries in sorted(by_date.items())
        },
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


def generate_daily_entries(
    puzzle_date: str,
    *,
    daily_sizes: list[int],
    daily_min_arrows: int,
    verify_time_limit: float,
) -> list[dict]:
    try:
        base_seed = seed_for_date(date.fromisoformat(puzzle_date))
    except ValueError:
        base_seed = seed_for_date(today_et())

    out: list[dict] = []
    for index, size in enumerate([max(4, int(v)) for v in daily_sizes]):
        rows = size
        cols = size
        stage_seed = base_seed + (index * 1_000_003)
        min_arrows = max(1, int(daily_min_arrows))
        puzzle = generate_puzzle(
            puzzle_date=puzzle_date,
            rows=rows,
            cols=cols,
            min_arrows=min_arrows,
            verify_time_limit=verify_time_limit,
            seed=stage_seed,
            log_prefix=f"[daily-cache {puzzle_date}]",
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

    generated = 0
    by_date: dict[str, list[dict]] = {}
    with _process_lock:
        with _file_lock(_cache_lock_path(cache_path)):
            document = _read_document_unlocked(cache_path)
            raw_days = document.get("days") if isinstance(document, dict) else {}
            if not isinstance(raw_days, dict):
                raw_days = {}

            for target in targets:
                existing_entries = _entries_from_json(raw_days.get(target))
                if existing_entries:
                    by_date[target] = existing_entries
                    continue

                by_date[target] = generate_daily_entries(
                    target,
                    daily_sizes=daily_sizes,
                    daily_min_arrows=daily_min_arrows,
                    verify_time_limit=verify_time_limit,
                )
                generated += 1

            _write_entries_for_dates_unlocked(cache_path, by_date)

    return generated
