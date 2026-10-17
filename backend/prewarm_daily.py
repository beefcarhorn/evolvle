from __future__ import annotations

import argparse

from app.app import app
from app.config import load_settings
from app.daily_cache import cached_daily_dates
from app.daily_cache import prewarm_cached_daily_entries
from app.time_utils import today_et


def main() -> None:
    parser = argparse.ArgumentParser(description="Prewarm persisted daily Evolvle JSON cache.")
    parser.add_argument("--days", type=int, default=3, help="number of consecutive days starting today")
    args = parser.parse_args()

    settings = load_settings()
    days = max(1, int(args.days))

    with app.app_context():
        generated_days = prewarm_cached_daily_entries(
            settings.daily_cache_path,
            start_date=today_et(),
            days=days,
            daily_sizes=settings.daily_sizes,
            daily_min_arrows=settings.daily_min_arrows,
            verify_time_limit=settings.daily_verify_time_limit,
        )
        print(
            f"[prewarm] done. newly_generated_days={generated_days} requested_days={days} "
            f"cache_path={settings.daily_cache_path} cached_dates={cached_daily_dates(settings.daily_cache_path)}"
        )


if __name__ == "__main__":
    main()
