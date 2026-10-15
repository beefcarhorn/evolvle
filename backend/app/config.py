from __future__ import annotations

import os
from dataclasses import dataclass

from dotenv import load_dotenv


@dataclass
class Settings:
    secret_key: str
    cors_origins: list[str]
    daily_sizes: list[int]
    daily_min_arrows: int
    daily_verify_time_limit: float
    daily_cache_path: str


def load_settings() -> Settings:
    load_dotenv()

    default_daily_cache_path = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "instance", "daily_cache", "daily_cache.json")
    )

    raw_origins = os.getenv(
        "CORS_ORIGIN",
        "http://localhost:5173,http://127.0.0.1:5173",
    )
    cors_origins = [part.strip() for part in raw_origins.split(",") if part.strip()]

    raw_daily_sizes = os.getenv("DAILY_SIZES", "6,8,10")
    parsed_daily_sizes: list[int] = []
    for part in raw_daily_sizes.split(","):
        value = part.strip()
        if not value:
            continue
        try:
            parsed_daily_sizes.append(max(4, int(value)))
        except ValueError:
            continue
    if not parsed_daily_sizes:
        parsed_daily_sizes = [6, 8, 10]

    raw_daily_cache_path = os.getenv("DAILY_CACHE_PATH", "").strip()

    return Settings(
        secret_key=os.getenv("EVOLMINO_SECRET_KEY", "dev-secret-change-me"),
        cors_origins=cors_origins,
        daily_sizes=parsed_daily_sizes,
        daily_min_arrows=int(os.getenv("DAILY_MIN_ARROWS", "2")),
        daily_verify_time_limit=float(os.getenv("DAILY_VERIFY_TIME_LIMIT", "10.0")),
        daily_cache_path=raw_daily_cache_path or default_daily_cache_path,
    )
