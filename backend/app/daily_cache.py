from __future__ import annotations

from datetime import date, timedelta
import json
from pathlib import Path

from .evolmino_service import encode_generated_puzzle_code, generate_puzzle, puzzle_to_payload, seed_for_date


def _cache_file(cache_dir: Path, puzzle_date: str) -> Path:
    return cache_dir / f"{puzzle_date}.json"


def load_cached_daily_entries(cache_dir: Path, puzzle_date: str) -> list[dict] | None:
    path = _cache_file(cache_dir, puzzle_date)
    if not path.exists():
        return None
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(parsed, dict):
        return None
    stages = parsed.get("stages")
    if not isinstance(stages, list) or not stages:
        return None

    out: list[dict] = []
    for row in stages:
        if not isinstance(row, dict):
            return None
        payload = row.get("payload")
        solution = row.get("solution")
        if not isinstance(payload, dict) or not isinstance(solution, list):
            return None
        try:
            solution_cells = {int(x) for x in solution}
        except Exception:
            return None
        out.append({"payload": payload, "solution": solution_cells})

    return out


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
        base_seed = seed_for_date(date.today())

    out: list[dict] = []
    for index, size in enumerate([max(4, int(v)) for v in daily_sizes]):
        rows = size
        cols = size
        stage_seed = base_seed + (index * 1_000_003)
        puzzle_id = encode_generated_puzzle_code(
            rows=rows,
            cols=cols,
            min_arrows=max(1, int(daily_min_arrows)),
            seed=stage_seed,
        )
        puzzle = generate_puzzle(
            puzzle_date=puzzle_date,
            rows=rows,
            cols=cols,
            min_arrows=max(1, int(daily_min_arrows)),
            verify_time_limit=verify_time_limit,
            seed=stage_seed,
            log_prefix=f"[daily-cache {puzzle_date}]",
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


def save_cached_daily_entries(cache_dir: Path, puzzle_date: str, entries: list[dict]) -> None:
    cache_dir.mkdir(parents=True, exist_ok=True)
    serializable = {
        "date": puzzle_date,
        "stages": [
            {
                "payload": entry["payload"],
                "solution": sorted(int(x) for x in entry["solution"]),
            }
            for entry in entries
        ],
    }
    _cache_file(cache_dir, puzzle_date).write_text(json.dumps(serializable, separators=(",", ":")), encoding="utf-8")


def ensure_cached_daily_entries(
    cache_dir: Path,
    puzzle_date: str,
    *,
    daily_sizes: list[int],
    daily_min_arrows: int,
    verify_time_limit: float,
) -> list[dict]:
    existing = load_cached_daily_entries(cache_dir, puzzle_date)
    if existing is not None:
        return existing

    entries = generate_daily_entries(
        puzzle_date,
        daily_sizes=daily_sizes,
        daily_min_arrows=daily_min_arrows,
        verify_time_limit=verify_time_limit,
    )
    save_cached_daily_entries(cache_dir, puzzle_date, entries)
    return entries


def prewarm_cached_daily_entries(
    cache_dir: Path,
    *,
    start_date: date,
    days: int,
    daily_sizes: list[int],
    daily_min_arrows: int,
    verify_time_limit: float,
) -> int:
    created = 0
    for offset in range(max(1, int(days))):
        target = (start_date + timedelta(days=offset)).isoformat()
        if load_cached_daily_entries(cache_dir, target) is not None:
            continue
        entries = generate_daily_entries(
            target,
            daily_sizes=daily_sizes,
            daily_min_arrows=daily_min_arrows,
            verify_time_limit=verify_time_limit,
        )
        save_cached_daily_entries(cache_dir, target, entries)
        created += 1
    return created
