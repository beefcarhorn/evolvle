from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo


EASTERN_TZ = ZoneInfo("America/New_York")


def today_et() -> date:
    return datetime.now(EASTERN_TZ).date()


def today_et_iso() -> str:
    return today_et().isoformat()

