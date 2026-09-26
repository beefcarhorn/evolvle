from __future__ import annotations

import argparse
from datetime import date
from pathlib import Path

from app.app import app
from app.config import load_settings
from app.daily_cache import prewarm_cached_daily_entries


def main() -> None:
    parser = argparse.ArgumentParser(description="Prewarm file-based daily Evolvle puzzle cache.")
    parser.add_argument("--days", type=int, default=3, help="number of consecutive days starting today")
    args = parser.parse_args()

    settings = load_settings()
    days = max(1, int(args.days))

    with app.app_context():
        cache_dir = Path(app.instance_path) / "daily_cache"
        generated_days = prewarm_cached_daily_entries(
            cache_dir,
            start_date=date.today(),
            days=days,
            daily_sizes=settings.daily_sizes,
            daily_min_arrows=settings.daily_min_arrows,
            verify_time_limit=settings.daily_verify_time_limit,
        )
        print(f"[prewarm] done. newly_generated_days={generated_days} requested_days={days} dir={cache_dir}")


if __name__ == "__main__":
    main()
