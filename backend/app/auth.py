from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import g, request

from .models import User, UserSession, db


SESSION_DAYS = 30


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _as_aware(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def create_session(user: User) -> str:
    token = secrets.token_urlsafe(32)
    session = UserSession(
        token=token,
        user_id=user.id,
        expires_at=_now() + timedelta(days=SESSION_DAYS),
    )
    db.session.add(session)
    db.session.commit()
    return token


def destroy_session(token: str) -> None:
    row = db.session.get(UserSession, token)
    if row:
        db.session.delete(row)
        db.session.commit()


def get_user_for_token(token: str) -> User | None:
    session = db.session.get(UserSession, token)
    if not session:
        return None
    if _as_aware(session.expires_at) <= _now():
        db.session.delete(session)
        db.session.commit()
        return None
    return db.session.get(User, session.user_id)


def require_auth(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        auth_header = request.headers.get("Authorization", "")
        prefix = "Bearer "
        if not auth_header.startswith(prefix):
            return {"error": "missing bearer token"}, 401
        token = auth_header[len(prefix) :].strip()
        user = get_user_for_token(token)
        if not user:
            return {"error": "invalid or expired token"}, 401
        g.current_user = user
        g.auth_token = token
        return fn(*args, **kwargs)

    return wrapper
