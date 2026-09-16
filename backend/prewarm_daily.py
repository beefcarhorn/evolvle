from __future__ import annotations

import argparse
from datetime import date, timedelta

from app.app import app
from app.config import load_settings
from app.evolmino_service import (
    generate_puzzle,
    make_daily_puzzle_id,
    puzzle_to_payload,
    seed_for_date,
    serialize_payload,
    serialize_solution,
)
from app.models import PuzzleRecord, db


def ensure_daily_for(target: date) -> int:
    settings = load_settings()
    min_arrows = settings.daily_min_arrows
    daily_sizes = [max(4, int(value)) for value in settings.daily_sizes]

    target_str = target.isoformat()
    generated = 0
    for stage_index, size in enumerate(daily_sizes):
        rows = size
        cols = size
        puzzle_id = make_daily_puzzle_id(target_str, rows, cols, min_arrows)
        existing = db.session.get(PuzzleRecord, puzzle_id)
        if existing is not None:
            print(f"[prewarm] exists: {puzzle_id}")
            continue

        base_seed = seed_for_date(target)
        puzzle = generate_puzzle(
            puzzle_date=target_str,
            rows=rows,
            cols=cols,
            min_arrows=min_arrows,
            verify_time_limit=settings.daily_verify_time_limit,
            seed=base_seed + (stage_index * 1_000_003),
            log_prefix=f"[prewarm {target_str} {rows}x{cols}]",
        )
        payload = puzzle_to_payload(puzzle, puzzle_id=puzzle_id, source="daily")
        record = PuzzleRecord(
            puzzle_id=puzzle_id,
            kind="daily",
            puzzle_date=target_str,
            rows=rows,
            cols=cols,
            min_arrows=min_arrows,
            seed=puzzle.seed,
            payload_json=serialize_payload(payload),
            solution_json=serialize_solution(puzzle.solution_cells),
        )
        db.session.add(record)
        db.session.commit()
        generated += 1
        print(f"[prewarm] generated: {puzzle_id}")

    return generated


def main() -> None:
    parser = argparse.ArgumentParser(description="Prewarm daily Evolvle puzzles into puzzle_records.")
    parser.add_argument("--days", type=int, default=3, help="number of consecutive days starting today")
    args = parser.parse_args()

    with app.app_context():
        today = date.today()
        generated = 0
        for offset in range(max(1, args.days)):
            target = today + timedelta(days=offset)
            generated += ensure_daily_for(target)
        print(f"[prewarm] done. generated={generated} puzzles days={max(1, args.days)}")


if __name__ == "__main__":
    main()
