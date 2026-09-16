from __future__ import annotations

import os
from dataclasses import dataclass

from dotenv import load_dotenv


@dataclass
class Settings:
    secret_key: str
    database_url: str
    cors_origins: list[str]
    daily_size: int
    daily_sizes: list[int]
    daily_min_arrows: int
    daily_verify_time_limit: float
    frontend_base_url: str
    google_client_id: str
    google_client_secret: str
    google_oauth_redirect_uri: str


def load_settings() -> Settings:
    load_dotenv()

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

    return Settings(
        secret_key=os.getenv("EVOLMINO_SECRET_KEY", "dev-secret-change-me"),
        database_url=os.getenv("DATABASE_URL", "sqlite:///evolmino.db"),
        cors_origins=cors_origins,
        daily_size=int(os.getenv("DAILY_SIZE", "8")),
        daily_sizes=parsed_daily_sizes,
        daily_min_arrows=int(os.getenv("DAILY_MIN_ARROWS", "2")),
        daily_verify_time_limit=float(os.getenv("DAILY_VERIFY_TIME_LIMIT", "10.0")),
        frontend_base_url=os.getenv("FRONTEND_BASE_URL", "http://localhost:5173"),
        google_client_id=os.getenv("GOOGLE_CLIENT_ID", ""),
        google_client_secret=os.getenv("GOOGLE_CLIENT_SECRET", ""),
        google_oauth_redirect_uri=os.getenv("GOOGLE_OAUTH_REDIRECT_URI", "http://localhost:8000/api/auth/oauth/google/callback"),
    )
