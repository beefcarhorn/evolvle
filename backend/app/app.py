from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import base64
import json
import logging
from pathlib import Path
import random
import re
import secrets
import threading
import time
from urllib import parse, request as urlrequest

from flask import Flask, g, redirect, request
from flask_cors import CORS
from sqlalchemy import and_, func, inspect
from sqlalchemy.exc import IntegrityError

from .auth import create_session, destroy_session, require_auth
from .config import load_settings
from .daily_cache import ensure_cached_daily_entries, load_cached_daily_entries
from .evolmino_service import (
    check_submission,
    decode_manual_puzzle_code,
    deserialize_payload,
    deserialize_solution,
    encode_manual_puzzle_code,
    encode_generated_puzzle_code,
    generate_puzzle,
    make_daily_puzzle_id,
    puzzle_to_payload,
    resolve_generated_code_params,
    seed_for_date,
    serialize_payload,
    serialize_solution,
)
from .models import DailyAttempt, DailyChallengeProgress, EmailVerification, PuzzleRecord, PuzzleStart, User, UserStats, db, now_utc


def create_app() -> Flask:
    settings = load_settings()

    logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s %(name)s: %(message)s")
    logger = logging.getLogger("evolmino")

    app = Flask(__name__)
    app.config["SECRET_KEY"] = settings.secret_key
    app.config["SQLALCHEMY_DATABASE_URI"] = settings.database_url
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
    daily_cache_dir = Path(app.instance_path) / "daily_cache"
    daily_cache_dir.mkdir(parents=True, exist_ok=True)

    CORS(
        app,
        resources={
            r"/api/*": {
                "origins": settings.cors_origins,
                "allow_headers": ["Content-Type", "Authorization"],
                "methods": ["GET", "POST", "OPTIONS"],
            }
        },
    )
    db.init_app(app)

    with app.app_context():
        db.create_all()

        inspector = inspect(db.engine)
        user_cols = {col["name"] for col in inspector.get_columns("users")}
        alter_stmts: list[str] = []
        if "auth_method" not in user_cols:
            alter_stmts.append("ALTER TABLE users ADD COLUMN auth_method VARCHAR(24) NOT NULL DEFAULT 'password'")
        if "oauth_provider" not in user_cols:
            alter_stmts.append("ALTER TABLE users ADD COLUMN oauth_provider VARCHAR(24)")
        if "oauth_subject" not in user_cols:
            alter_stmts.append("ALTER TABLE users ADD COLUMN oauth_subject VARCHAR(255)")
        if "username" not in user_cols:
            alter_stmts.append("ALTER TABLE users ADD COLUMN username VARCHAR(80)")
        if "username_changed_at" not in user_cols:
            alter_stmts.append("ALTER TABLE users ADD COLUMN username_changed_at DATETIME")
        if "profile_image_data" not in user_cols:
            alter_stmts.append("ALTER TABLE users ADD COLUMN profile_image_data TEXT")
        if alter_stmts:
            with db.engine.begin() as conn:
                for stmt in alter_stmts:
                    conn.exec_driver_sql(stmt)

        backfill_adjectives = [
            "brisk", "amber", "quiet", "rapid", "silver", "gentle", "curious", "steady", "mellow", "lucky",
            "bold", "fuzzy", "bright", "clever", "happy", "calm", "eager", "spry", "vivid", "golden",
        ]
        backfill_nouns = [
            "meadow", "river", "comet", "forest", "ocean", "panda", "falcon", "maple", "thunder", "breeze",
            "harbor", "sunrise", "willow", "valley", "lantern", "rook", "glacier", "trail", "ember", "canyon",
        ]

        def _legacy_make_username(local_used: set[str]) -> str:
            rng = random.SystemRandom()
            for _ in range(60):
                candidate = f"{rng.choice(backfill_adjectives)}_{rng.choice(backfill_adjectives)}_{rng.choice(backfill_nouns)}"
                if len(candidate) > 16:
                    continue
                lowered = candidate.lower()
                if lowered in local_used:
                    continue
                existing = User.query.filter(func.lower(User.username) == lowered).first()
                if existing is None:
                    local_used.add(lowered)
                    return candidate
            fallback = f"player_{secrets.token_hex(4)}"[:16]
            local_used.add(fallback.lower())
            return fallback

        all_users = User.query.order_by(User.id.asc()).all()
        used_usernames = {
            str(user.username).strip().lower()
            for user in all_users
            if user.username and str(user.username).strip()
        }
        did_backfill = False
        for user in all_users:
            if not user.username:
                user.username = _legacy_make_username(used_usernames)
                did_backfill = True
        if did_backfill:
            db.session.commit()

        with db.engine.begin() as conn:
            conn.exec_driver_sql("CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users(username)")

    inflight_lock = threading.Lock()
    inflight_events: dict[str, threading.Event] = {}
    inflight_daily_dates: set[str] = set()
    oauth_state_lock = threading.Lock()
    oauth_states: dict[str, dict[str, str | float]] = {}

    adjective_words = [
        "brisk", "amber", "quiet", "rapid", "silver", "gentle", "curious", "steady", "mellow", "lucky",
        "bold", "fuzzy", "bright", "clever", "happy", "calm", "eager", "spry", "vivid", "golden",
    ]
    noun_words = [
        "meadow", "river", "comet", "forest", "ocean", "panda", "falcon", "maple", "thunder", "breeze",
        "harbor", "sunrise", "willow", "valley", "lantern", "rook", "glacier", "trail", "ember", "canyon",
    ]
    username_regex = re.compile(r"^[A-Za-z0-9_]{3,16}$")
    username_change_cooldown = timedelta(days=30)

    def sanitize_username(value: str) -> str:
        return str(value or "").strip()[:16]

    def valid_username(value: str) -> bool:
        return bool(username_regex.fullmatch(value))

    def username_next_change_at(user: User) -> datetime | None:
        if user.username_changed_at is None:
            return None
        available_at = as_aware(user.username_changed_at) + username_change_cooldown
        if available_at <= now_utc():
            return None
        return available_at

    def serialize_user(user: User) -> dict[str, object]:
        next_change_at = username_next_change_at(user)
        return {
            "id": user.id,
            "email": user.email,
            "username": display_name_for_user(user),
            "profileImageData": user.profile_image_data,
            "usernameNextChangeAt": next_change_at.isoformat() if next_change_at else None,
        }

    def display_name_for_user(user: User) -> str:
        username = str(user.username or "").strip()
        return username or user.email

    def _dummy_username_candidate() -> str:
        rng = random.SystemRandom()
        return f"{rng.choice(adjective_words)}_{rng.choice(adjective_words)}_{rng.choice(noun_words)}"

    def _make_unique_dummy_username(local_used: set[str] | None = None) -> str:
        if local_used is None:
            local_used = set()
        for _ in range(60):
            candidate = sanitize_username(_dummy_username_candidate())
            if not valid_username(candidate):
                continue
            lowered = candidate.lower()
            if lowered in local_used:
                continue
            existing = User.query.filter(func.lower(User.username) == lowered).first()
            if existing is None:
                local_used.add(lowered)
                return candidate
        fallback = f"player_{secrets.token_hex(4)}"[:16]
        lowered_fallback = fallback.lower()
        local_used.add(lowered_fallback)
        return fallback

    def generate_verification_code() -> str:
        return f"{random.SystemRandom().randrange(100000, 1000000)}"

    def get_or_create_verification(user_id: int) -> EmailVerification:
        row = EmailVerification.query.filter_by(user_id=user_id).first()
        if row is None:
            row = EmailVerification(
                user_id=user_id,
                code=generate_verification_code(),
                expires_at=now_utc() + timedelta(minutes=20),
                verified=False,
            )
            db.session.add(row)
        return row

    def issue_verification_code(user: User) -> EmailVerification:
        row = get_or_create_verification(user.id)
        row.code = generate_verification_code()
        row.expires_at = now_utc() + timedelta(minutes=20)
        row.verified = False
        row.updated_at = now_utc()
        logger.info("[auth] verification code for %s: %s", user.email, row.code)
        return row

    def is_user_verified(user_id: int) -> bool:
        row = EmailVerification.query.filter_by(user_id=user_id).first()
        return bool(row and row.verified)

    def as_aware(dt: datetime) -> datetime:
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt

    def ensure_verified_row(user_id: int) -> None:
        row = EmailVerification.query.filter_by(user_id=user_id).first()
        if row is None:
            row = EmailVerification(
                user_id=user_id,
                code=generate_verification_code(),
                expires_at=now_utc() + timedelta(minutes=20),
                verified=True,
            )
            db.session.add(row)
            return
        row.verified = True
        row.updated_at = now_utc()

    def password_enabled(method: str | None) -> bool:
        return method in ("password", "hybrid")

    def oauth_enabled(method: str | None) -> bool:
        return method in ("oauth", "hybrid")

    def auth_mode_for(user: User) -> tuple[str, list[str]]:
        providers = [user.oauth_provider] if user.oauth_provider == "google" else []
        has_password = password_enabled(user.auth_method)
        if has_password and providers:
            return "oauth_or_password", providers
        if has_password:
            return "password", providers
        if providers:
            return "oauth_only", providers
        return "password", providers

    def frontend_oauth_callback_url(token: str, message: str = "") -> str:
        params = {"token": token}
        if message:
            params["message"] = message
        return f"{settings.frontend_base_url.rstrip('/')}/auth/oauth-callback?{parse.urlencode(params)}"

    def frontend_oauth_error_url(message: str) -> str:
        params = {"error": message}
        return f"{settings.frontend_base_url.rstrip('/')}/auth/oauth-callback?{parse.urlencode(params)}"

    def decode_jwt_payload(token: str) -> dict[str, object]:
        parts = token.split(".")
        if len(parts) < 2:
            return {}
        payload_b64 = parts[1]
        padding = "=" * (-len(payload_b64) % 4)
        try:
            raw = base64.urlsafe_b64decode(payload_b64 + padding)
            value = json.loads(raw.decode("utf-8"))
            return value if isinstance(value, dict) else {}
        except Exception:
            return {}

    def make_oauth_state(provider: str, email_hint: str | None = None) -> str:
        state = secrets.token_urlsafe(24)
        payload: dict[str, str | float] = {
            "provider": provider,
            "created_at": time.time(),
        }
        if email_hint:
            payload["email_hint"] = email_hint
        with oauth_state_lock:
            oauth_states[state] = payload
        return state

    def consume_oauth_state(state: str, provider: str) -> dict[str, str | float] | None:
        with oauth_state_lock:
            record = oauth_states.pop(state, None)
        if not record:
            return None
        created_at = float(record.get("created_at", 0.0))
        if time.time() - created_at > 600:
            return None
        if str(record.get("provider", "")) != provider:
            return None
        return record

    def upsert_oauth_user(provider: str, email: str, subject: str | None = None) -> tuple[User | None, str | None]:
        user = User.query.filter_by(email=email).first()
        if user is None:
            user = User(email=email)
            user.set_password(f"oauth-only-{provider}-{random.SystemRandom().randrange(10**10, 10**11)}")
            user.auth_method = "oauth"
            user.oauth_provider = provider
            user.oauth_subject = subject or f"{provider}:{email}"
            user.username = _make_unique_dummy_username()
            db.session.add(user)
            db.session.flush()
            db.session.add(UserStats(user_id=user.id))
            ensure_verified_row(user.id)
            db.session.commit()
            return user, None

        if user.oauth_provider and user.oauth_provider != provider and not password_enabled(user.auth_method):
            return None, f"This email is linked to {user.oauth_provider.title()} sign-in."

        user.oauth_provider = provider
        user.oauth_subject = subject or user.oauth_subject or f"{provider}:{email}"
        user.auth_method = "hybrid" if password_enabled(user.auth_method) else "oauth"
        ensure_verified_row(user.id)
        db.session.commit()
        return user, None

    def oauth_google_exchange_code(code: str) -> tuple[str | None, str | None, str | None]:
        body = parse.urlencode(
            {
                "code": code,
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "redirect_uri": settings.google_oauth_redirect_uri,
                "grant_type": "authorization_code",
            }
        ).encode("utf-8")
        req = urlrequest.Request(
            "https://oauth2.googleapis.com/token",
            data=body,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        try:
            with urlrequest.urlopen(req, timeout=15) as response:  # noqa: S310
                token_payload = json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            logger.info("[oauth google] token exchange failed: %s", exc)
            return None, None, "Google token exchange failed."

        access_token = str(token_payload.get("access_token", "") or "")
        id_token = str(token_payload.get("id_token", "") or "")
        if not access_token and not id_token:
            return None, None, "Google token response missing access token."

        email = ""
        subject = ""
        if id_token:
            claims = decode_jwt_payload(id_token)
            email = str(claims.get("email", "") or "").strip().lower()
            subject = str(claims.get("sub", "") or "").strip()

        if not email and access_token:
            user_req = urlrequest.Request(
                "https://openidconnect.googleapis.com/v1/userinfo",
                headers={"Authorization": f"Bearer {access_token}"},
                method="GET",
            )
            try:
                with urlrequest.urlopen(user_req, timeout=15) as response:  # noqa: S310
                    user_payload = json.loads(response.read().decode("utf-8"))
                    email = str(user_payload.get("email", "") or "").strip().lower()
                    subject = subject or str(user_payload.get("sub", "") or "").strip()
            except Exception as exc:  # noqa: BLE001
                logger.info("[oauth google] userinfo failed: %s", exc)

        if not email:
            return None, None, "Google account did not return an email."
        return email, subject or None, None

    def daily_stage_specs() -> list[dict[str, int]]:
        sizes = [max(4, int(value)) for value in settings.daily_sizes]
        return [
            {
                "rows": size,
                "cols": size,
                "min_arrows": settings.daily_min_arrows,
            }
            for size in sizes
        ]

    def default_stage_times() -> list[int | None]:
        return [None for _ in daily_stage_specs()]

    def daily_code_puzzles_for_date(puzzle_date: str) -> list[dict] | None:
        return load_cached_daily_entries(daily_cache_dir, puzzle_date)

    def ensure_daily_cache_background(base_date: str, days_ahead: int = 2) -> None:
        try:
            base = date.fromisoformat(base_date)
        except ValueError:
            return

        targets = [
            (base + timedelta(days=offset)).isoformat()
            for offset in range(max(1, days_ahead + 1))
        ]

        with inflight_lock:
            pending = [target for target in targets if target not in inflight_daily_dates]
            for target in pending:
                inflight_daily_dates.add(target)

        if not pending:
            return

        def _worker() -> None:
            try:
                for target in pending:
                    try:
                        ensure_cached_daily_entries(
                            daily_cache_dir,
                            target,
                            daily_sizes=settings.daily_sizes,
                            daily_min_arrows=settings.daily_min_arrows,
                            verify_time_limit=settings.daily_verify_time_limit,
                        )
                        logger.info("[daily-cache %s] ready", target)
                    except Exception as exc:  # noqa: BLE001
                        logger.info("[daily-cache %s] generation failed: %s", target, exc)
            finally:
                with inflight_lock:
                    for target in pending:
                        inflight_daily_dates.discard(target)

        thread = threading.Thread(target=_worker, daemon=True)
        thread.start()

    def load_stage_times(raw: str | None) -> list[int | None]:
        default = default_stage_times()
        if not raw:
            return default
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return default
        if not isinstance(parsed, list):
            return default

        out = default[:]
        for index, value in enumerate(parsed[: len(out)]):
            if value is None:
                out[index] = None
                continue
            try:
                out[index] = max(0, int(value))
            except (TypeError, ValueError):
                out[index] = None
        return out

    def dump_stage_times(values: list[int | None]) -> str:
        return json.dumps([None if value is None else max(0, int(value)) for value in values], separators=(",", ":"))

    def get_or_create_daily_record(puzzle_date: str, *, rows: int, cols: int, min_arrows: int) -> PuzzleRecord:
        puzzle_id = make_daily_puzzle_id(puzzle_date, rows, cols, min_arrows)

        existing = db.session.get(PuzzleRecord, puzzle_id)
        if existing:
            logger.info("[daily %s] cache hit (%s)", puzzle_date, puzzle_id)
            return existing

        is_builder = False
        wait_event: threading.Event | None = None
        with inflight_lock:
            wait_event = inflight_events.get(puzzle_id)
            if wait_event is None:
                wait_event = threading.Event()
                inflight_events[puzzle_id] = wait_event
                is_builder = True

        if not is_builder:
            logger.info("[daily %s] waiting for in-flight generation (%s)", puzzle_date, puzzle_id)
            wait_event.wait(timeout=300)
            existing_after = db.session.get(PuzzleRecord, puzzle_id)
            if existing_after is not None:
                return existing_after
            logger.info("[daily %s] in-flight wait ended without record; retrying generation", puzzle_date)
            with inflight_lock:
                wait_event = inflight_events.get(puzzle_id)
                if wait_event is None:
                    wait_event = threading.Event()
                    inflight_events[puzzle_id] = wait_event
                    is_builder = True

        if not is_builder:
            # Another generator grabbed it between retry windows.
            wait_event.wait(timeout=300)
            final_existing = db.session.get(PuzzleRecord, puzzle_id)
            if final_existing is not None:
                return final_existing
            raise RuntimeError(f"generation coordination failed for {puzzle_id}")

        try:
            logger.info("[daily %s] cache miss; generating puzzle...", puzzle_date)
            daily_seed = seed_for_date(date.fromisoformat(puzzle_date))
            puzzle = generate_puzzle(
                puzzle_date=puzzle_date,
                rows=rows,
                cols=cols,
                min_arrows=min_arrows,
                verify_time_limit=settings.daily_verify_time_limit,
                seed=daily_seed,
                log_prefix=f"[daily {puzzle_date}]",
            )
            payload = puzzle_to_payload(puzzle, puzzle_id=puzzle_id, source="daily")

            record = PuzzleRecord(
                puzzle_id=puzzle_id,
                kind="daily",
                puzzle_date=puzzle_date,
                rows=rows,
                cols=cols,
                min_arrows=min_arrows,
                seed=puzzle.seed,
                payload_json=serialize_payload(payload),
                solution_json=serialize_solution(puzzle.solution_cells),
            )
            db.session.add(record)
            try:
                db.session.commit()
            except IntegrityError:
                db.session.rollback()
                winner = db.session.get(PuzzleRecord, puzzle_id)
                if winner is not None:
                    logger.info("[daily %s] concurrent cache fill detected; using existing record", puzzle_date)
                    return winner
                raise
            logger.info("[daily %s] generated and cached (%s)", puzzle_date, puzzle_id)
            return record
        finally:
            with inflight_lock:
                event = inflight_events.pop(puzzle_id, None)
            if event is not None:
                event.set()

    def get_or_create_daily_records(puzzle_date: str) -> list[PuzzleRecord]:
        records: list[PuzzleRecord] = []
        for spec in daily_stage_specs():
            records.append(
                get_or_create_daily_record(
                    puzzle_date,
                    rows=spec["rows"],
                    cols=spec["cols"],
                    min_arrows=spec["min_arrows"],
                )
            )
        return records

    def prewarm_future_days_async(base_date: str, days_ahead: int = 2) -> None:
        try:
            base = date.fromisoformat(base_date)
        except ValueError:
            return

        def _worker() -> None:
            with app.app_context():
                for offset in range(1, days_ahead + 1):
                    target = (base + timedelta(days=offset)).isoformat()
                    try:
                        get_or_create_daily_records(target)
                        logger.info("[daily %s] prewarmed day +%s (%s)", base_date, offset, target)
                    except Exception as exc:  # noqa: BLE001
                        logger.info("[daily %s] prewarm failed for %s: %s", base_date, target, exc)

        thread = threading.Thread(target=_worker, daemon=True)
        thread.start()

    def get_or_create_daily_challenge_progress(user_id: int, puzzle_date: str) -> DailyChallengeProgress:
        row = DailyChallengeProgress.query.filter_by(user_id=user_id, puzzle_date=puzzle_date).first()
        if row is None:
            row = DailyChallengeProgress(
                user_id=user_id,
                puzzle_date=puzzle_date,
                stage_times_json=dump_stage_times(default_stage_times()),
            )
            db.session.add(row)
            db.session.flush()
        return row

    def get_or_create_stats_row(user_id: int) -> UserStats:
        stats = UserStats.query.filter_by(user_id=user_id).first()
        if stats is None:
            stats = UserStats(user_id=user_id)
            db.session.add(stats)
            db.session.flush()
        return stats

    def record_daily_challenge_win(user_id: int, puzzle_date: str, total_seconds: int) -> UserStats:
        existing = (
            DailyAttempt.query.filter(
                and_(
                    DailyAttempt.user_id == user_id,
                    DailyAttempt.puzzle_date == puzzle_date,
                    DailyAttempt.solved.is_(True),
                )
            )
            .order_by(DailyAttempt.submitted_at.asc())
            .first()
        )
        stats = get_or_create_stats_row(user_id)
        if existing is not None:
            return stats

        db.session.add(
            DailyAttempt(
                user_id=user_id,
                puzzle_date=puzzle_date,
                solved=True,
                solve_seconds=max(0, total_seconds),
            )
        )

        stats.games_played += 1
        stats.games_won += 1
        stats.total_solve_seconds += max(0, total_seconds)
        if stats.last_played_date != puzzle_date:
            stats.current_streak += 1
            stats.max_streak = max(stats.max_streak, stats.current_streak)
        stats.last_played_date = puzzle_date
        return stats

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.post("/api/auth/register")
    def register():
        return {"error": "account/auth endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email", "")).strip().lower()
        password = str(payload.get("password", ""))
        if not email or len(password) < 8:
            return {"error": "email required and password must be at least 8 characters"}, 400

        existing = User.query.filter_by(email=email).first()
        if existing:
            return {"error": "email already exists"}, 409

        user = User(email=email)
        user.set_password(password)
        user.auth_method = "password"
        user.username = _make_unique_dummy_username()
        db.session.add(user)
        db.session.flush()
        db.session.add(UserStats(user_id=user.id))
        issue_verification_code(user)
        db.session.commit()
        return {
            "ok": True,
            "message": "Registration successful. Enter the verification code sent to your email.",
            "needsVerification": True,
            "email": user.email,
        }

    @app.post("/api/auth/login")
    def login():
        return {"error": "account/auth endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email", "")).strip().lower()
        password = str(payload.get("password", ""))

        user = User.query.filter_by(email=email).first()
        if not user:
            return {"error": "invalid credentials"}, 401
        if not password_enabled(user.auth_method):
            provider = user.oauth_provider.title() if user.oauth_provider else "OAuth"
            return {"error": f"This account uses {provider} sign-in. Use OAuth or create a password."}, 409
        if not user.check_password(password):
            return {"error": "invalid credentials"}, 401
        if not is_user_verified(user.id):
            return {"error": "email not verified. Please verify your code first."}, 403

        token = create_session(user)
        return {
            "token": token,
            "user": {"id": user.id, "email": user.email},
            "message": "Login successful.",
        }

    @app.post("/api/auth/email/start")
    def email_start():
        return {"error": "account/auth endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email", "")).strip().lower()
        if not email or "@" not in email:
            return {"error": "valid email is required"}, 400

        user = User.query.filter_by(email=email).first()
        if not user:
            return {
                "ok": True,
                "email": email,
                "mode": "new",
                "providers": [],
                "message": "No account found. Create a password to continue.",
            }

        mode, providers = auth_mode_for(user)
        provider_label = providers[0].title() if providers else "OAuth"
        if mode == "password":
            message = "Account found. Enter your password to continue."
        elif mode == "oauth_only":
            message = f"This email uses {provider_label} sign-in. Continue with OAuth or create a password."
        else:
            message = f"Account found. Continue with password or {provider_label}."

        return {
            "ok": True,
            "email": email,
            "mode": mode,
            "providers": providers,
            "message": message,
        }

    @app.post("/api/auth/email/create-password")
    def email_create_password():
        return {"error": "account/auth endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email", "")).strip().lower()
        password = str(payload.get("password", ""))
        if not email or "@" not in email:
            return {"error": "valid email is required"}, 400
        if len(password) < 8:
            return {"error": "password must be at least 8 characters"}, 400

        user = User.query.filter_by(email=email).first()
        if user is None:
            user = User(email=email)
            user.set_password(password)
            user.auth_method = "password"
            user.username = _make_unique_dummy_username()
            db.session.add(user)
            db.session.flush()
            db.session.add(UserStats(user_id=user.id))
            ensure_verified_row(user.id)
            db.session.commit()
            token = create_session(user)
            return {
                "ok": True,
                "message": "Account created. You are now signed in.",
                "token": token,
                "user": {"id": user.id, "email": user.email},
            }

        user.set_password(password)
        if oauth_enabled(user.auth_method):
            user.auth_method = "hybrid"
        else:
            user.auth_method = "password"
        ensure_verified_row(user.id)
        db.session.commit()
        token = create_session(user)
        return {
            "ok": True,
            "message": "Password saved. You are now signed in.",
            "token": token,
            "user": {"id": user.id, "email": user.email},
        }

    @app.post("/api/auth/oauth/login")
    def oauth_login():
        return {"error": "account/auth endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        provider = str(payload.get("provider", "")).strip().lower()
        email = str(payload.get("email", "")).strip().lower()

        if provider != "google":
            return {"error": "provider must be google"}, 400
        if not email or "@" not in email:
            return {"error": "valid email is required"}, 400

        user, user_error = upsert_oauth_user(provider, email)
        if user_error:
            return {"error": user_error}, 409
        if user is None:
            return {"error": "could not sign in with OAuth"}, 500

        token = create_session(user)
        return {
            "ok": True,
            "message": f"Signed in with {provider.title()}.",
            "token": token,
            "user": {"id": user.id, "email": user.email},
        }

    @app.get("/api/auth/oauth/<provider>/start")
    def oauth_start(provider: str):
        return {"error": "account/auth endpoints removed"}, 410
        provider = provider.strip().lower()
        if provider != "google":
            return redirect(frontend_oauth_error_url("Unsupported OAuth provider."))

        email_hint = str(request.args.get("email", "")).strip().lower()
        if not settings.google_client_id or not settings.google_client_secret:
            return redirect(frontend_oauth_error_url("Google OAuth is not configured on the server."))

        state = make_oauth_state(provider, email_hint if "@" in email_hint else None)
        query = parse.urlencode(
            {
                "client_id": settings.google_client_id,
                "redirect_uri": settings.google_oauth_redirect_uri,
                "response_type": "code",
                "scope": "openid email profile",
                "state": state,
                "prompt": "select_account",
                **({"login_hint": email_hint} if "@" in email_hint else {}),
            }
        )
        return redirect(f"https://accounts.google.com/o/oauth2/v2/auth?{query}")

    @app.route("/api/auth/oauth/<provider>/callback", methods=["GET", "POST"])
    def oauth_callback(provider: str):
        provider = provider.strip().lower()
        if provider != "google":
            return redirect(frontend_oauth_error_url("Invalid OAuth provider."))

        params = request.form if request.method == "POST" else request.args
        if params.get("error"):
            return redirect(frontend_oauth_error_url(str(params.get("error_description") or params.get("error") or "OAuth was cancelled.")))

        state = str(params.get("state", "")).strip()
        code = str(params.get("code", "")).strip()
        if not state or not code:
            return redirect(frontend_oauth_error_url("OAuth callback is missing required fields."))

        state_record = consume_oauth_state(state, provider)
        if not state_record:
            return redirect(frontend_oauth_error_url("OAuth session expired. Please try again."))

        email, subject, oauth_error = oauth_google_exchange_code(code)

        if oauth_error:
            return redirect(frontend_oauth_error_url(oauth_error))
        if not email:
            return redirect(frontend_oauth_error_url("OAuth provider did not return a usable email."))

        hinted_email = str(state_record.get("email_hint", "")).strip().lower()
        if hinted_email and hinted_email != email:
            return redirect(frontend_oauth_error_url(f"Signed in as {email}, but you entered {hinted_email}. Use matching account or edit email."))

        user, user_error = upsert_oauth_user(provider, email, subject)
        if user_error:
            return redirect(frontend_oauth_error_url(user_error))
        if user is None:
            return redirect(frontend_oauth_error_url("Could not finish OAuth sign-in."))

        token = create_session(user)
        return redirect(frontend_oauth_callback_url(token, f"Signed in with {provider.title()}."))

    @app.post("/api/auth/resend-verification")
    def resend_verification():
        return {"error": "account/auth endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email", "")).strip().lower()
        user = User.query.filter_by(email=email).first()
        if not user:
            return {"error": "user not found"}, 404
        row = EmailVerification.query.filter_by(user_id=user.id).first()
        if row and row.verified:
            return {"ok": True, "message": "Email is already verified."}
        issue_verification_code(user)
        db.session.commit()
        return {"ok": True, "message": "Verification code resent."}

    @app.post("/api/auth/verify-email")
    def verify_email():
        return {"error": "account/auth endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email", "")).strip().lower()
        code = str(payload.get("code", "")).strip()

        user = User.query.filter_by(email=email).first()
        if not user:
            return {"error": "user not found"}, 404

        row = EmailVerification.query.filter_by(user_id=user.id).first()
        if not row:
            return {"error": "verification not initialized"}, 400
        if row.verified:
            token = create_session(user)
            return {
                "ok": True,
                "message": "Email already verified.",
                "token": token,
                "user": {"id": user.id, "email": user.email},
            }
        if now_utc() > as_aware(row.expires_at):
            return {"error": "verification code expired; request a new code"}, 400
        if code != row.code:
            return {"error": "invalid verification code"}, 400

        row.verified = True
        row.updated_at = now_utc()
        db.session.commit()

        token = create_session(user)
        return {
            "ok": True,
            "message": "Email verified successfully.",
            "token": token,
            "user": {"id": user.id, "email": user.email},
        }

    @app.post("/api/auth/logout")
    @require_auth
    def logout():
        return {"error": "account/auth endpoints removed"}, 410
        destroy_session(g.auth_token)
        return {"ok": True}

    @app.get("/api/me")
    @require_auth
    def me():
        return {"error": "account/profile endpoints removed"}, 410
        stats = UserStats.query.filter_by(user_id=g.current_user.id).first()
        return {
            "user": serialize_user(g.current_user),
            "stats": _serialize_stats(stats, g.current_user.id),
        }

    @app.post("/api/me/username-suggest")
    @require_auth
    def me_username_suggest():
        return {"error": "account/profile endpoints removed"}, 410
        return {"username": _make_unique_dummy_username()}

    @app.post("/api/me/profile")
    @require_auth
    def me_profile_update():
        return {"error": "account/profile endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        has_username = "username" in payload
        has_profile = "profileImageData" in payload
        requested_username = payload.get("username")
        requested_profile = payload.get("profileImageData")

        if has_username and requested_username is not None:
            requested_value = str(requested_username).strip()
            current_value = str(g.current_user.username or "").strip()
            if requested_value != current_value:
                next_change_at = username_next_change_at(g.current_user)
                if next_change_at is not None:
                    return {
                        "error": "username can only be changed every 30 days",
                        "usernameNextChangeAt": next_change_at.isoformat(),
                    }, 429

                username = sanitize_username(requested_value)
                if not valid_username(username):
                    return {"error": "username must be 3-16 characters using only letters, numbers, and underscores"}, 400
                existing = User.query.filter(func.lower(User.username) == username.lower(), User.id != g.current_user.id).first()
                if existing is not None:
                    return {"error": "username already taken"}, 409
                g.current_user.username = username
                g.current_user.username_changed_at = now_utc()

        if has_profile:
            if requested_profile is None or requested_profile == "":
                g.current_user.profile_image_data = None
            else:
                profile_value = str(requested_profile)
                if not profile_value.startswith("data:image/"):
                    return {"error": "profile image must be an image data URL"}, 400
                if len(profile_value) > 1_500_000:
                    return {"error": "profile image is too large"}, 400
                g.current_user.profile_image_data = profile_value

        db.session.commit()
        return {
            "ok": True,
            "user": serialize_user(g.current_user),
        }

    @app.get("/api/puzzle/today")
    def puzzle_today():
        puzzle_date = request.args.get("date") or date.today().isoformat()
        entries = daily_code_puzzles_for_date(puzzle_date)
        if entries is None:
            ensure_daily_cache_background(puzzle_date, days_ahead=2)
            return {"error": "Daily puzzle is currently being generated, come back soon!"}, 503

        if puzzle_date == date.today().isoformat():
            ensure_daily_cache_background(puzzle_date, days_ahead=2)

        stages = [entry["payload"] for entry in entries]
        return {
            "date": puzzle_date,
            "challengeId": f"daily:{puzzle_date}:triple",
            "stages": stages,
        }

    @app.get("/api/puzzle/by-code/<code>")
    def puzzle_by_code(code: str):
        decoded = decode_manual_puzzle_code(code)
        if decoded is not None:
            return decoded

        params = resolve_generated_code_params(code)
        puzzle = generate_puzzle(
            puzzle_date=None,
            rows=params["rows"],
            cols=params["cols"],
            min_arrows=params["min_arrows"],
            verify_time_limit=settings.daily_verify_time_limit,
            seed=params["seed"],
            log_prefix=f"[code {code}]",
        )
        return puzzle_to_payload(puzzle, puzzle_id=code, source="custom")

    @app.get("/api/puzzle/solution/<code>")
    def puzzle_solution(code: str):
        record = db.session.get(PuzzleRecord, code)
        if record is not None:
            return {
                "puzzleId": record.puzzle_id,
                "filledCells": sorted(deserialize_solution(record.solution_json)),
            }

        decoded = decode_manual_puzzle_code(code)
        if decoded is not None:
            return {"error": "manual encoded puzzles do not include stored solutions"}, 404

        params = resolve_generated_code_params(code)
        puzzle = generate_puzzle(
            puzzle_date=None,
            rows=params["rows"],
            cols=params["cols"],
            min_arrows=params["min_arrows"],
            verify_time_limit=settings.daily_verify_time_limit,
            seed=params["seed"],
            log_prefix=f"[solution {code}]",
        )
        return {
            "puzzleId": code,
            "filledCells": sorted(puzzle.solution_cells),
        }

    @app.post("/api/puzzle/generate")
    def puzzle_generate():
        payload = request.get_json(silent=True) or {}

        size_raw = payload.get("size")
        rows_raw = payload.get("rows")
        cols_raw = payload.get("cols")
        min_arrows = int(payload.get("minArrows") or 2)

        if size_raw not in (None, ""):
            size = int(size_raw)
            rows = size
            cols = size
        else:
            if rows_raw in (None, "") or cols_raw in (None, ""):
                return {"error": "Provide either size, or both rows and cols."}, 400
            rows = int(rows_raw)
            cols = int(cols_raw)

        if rows < 4 or cols < 4:
            return {"error": "rows/cols must be at least 4."}, 400
        if min_arrows < 1:
            return {"error": "minArrows must be >= 1."}, 400

        seed = random.SystemRandom().randrange(2**31)
        puzzle_id = encode_generated_puzzle_code(rows=rows, cols=cols, min_arrows=min_arrows, seed=seed)
        logger.info("[custom %s] requested rows=%s cols=%s min_arrows=%s", puzzle_id, rows, cols, min_arrows)
        puzzle = generate_puzzle(
            puzzle_date=None,
            rows=rows,
            cols=cols,
            min_arrows=min_arrows,
            verify_time_limit=settings.daily_verify_time_limit,
            seed=seed,
            log_prefix=f"[custom {puzzle_id}]",
        )
        return puzzle_to_payload(puzzle, puzzle_id=puzzle_id, source="custom")

    @app.post("/api/puzzle/create-manual")
    def puzzle_create_manual():
        payload = request.get_json(silent=True) or {}

        rows = int(payload.get("rows") or 0)
        cols = int(payload.get("cols") or 0)
        if rows < 4 or cols < 4:
            return {"error": "rows/cols must be at least 4."}, 400

        given_squares = sorted({int(x) for x in payload.get("givenSquares", []) if 0 <= int(x) < rows * cols})
        given_shaded = sorted({int(x) for x in payload.get("givenShaded", []) if 0 <= int(x) < rows * cols})
        has_solution = "solutionCells" in payload and payload.get("solutionCells") is not None
        solution_cells = sorted({int(x) for x in payload.get("solutionCells", []) if 0 <= int(x) < rows * cols})

        if set(given_squares) & set(given_shaded):
            return {"error": "givenSquares and givenShaded cannot overlap."}, 400

        arrow_paths_raw = payload.get("arrowPaths", [])
        arrow_paths: list[list[int]] = []
        for raw_path in arrow_paths_raw:
            path = [int(x) for x in raw_path]
            if len(path) < 2:
                continue
            if any(cell < 0 or cell >= rows * cols for cell in path):
                return {"error": "arrow path contains out-of-bounds cell."}, 400
            arrow_paths.append(path)

        puzzle_id = encode_manual_puzzle_code(
            rows=rows,
            cols=cols,
            given_squares=given_squares,
            given_shaded=given_shaded,
            arrow_paths=arrow_paths,
        )
        out_payload = {
            "puzzleId": puzzle_id,
            "source": "custom",
            "date": None,
            "seed": 0,
            "rows": rows,
            "cols": cols,
            "givenSquares": given_squares,
            "givenShaded": given_shaded,
            "arrowPaths": arrow_paths,
        }

        if has_solution and solution_cells:
            logger.info("[manual %s] client sent solution cells but manual codes are now stateless", puzzle_id)

        logger.info("[manual %s] encoded authored puzzle rows=%s cols=%s arrows=%s (stateless)", puzzle_id, rows, cols, len(arrow_paths))
        return out_payload

    @app.post("/api/puzzle/check")
    def puzzle_check():
        payload = request.get_json(silent=True) or {}
        puzzle_id = str(payload.get("puzzleId") or "").strip()
        filled_cells = [int(x) for x in payload.get("filledCells", [])]

        record = None
        code_driven = bool(puzzle_id) and (
            puzzle_id.startswith("pz1_")
            or puzzle_id.startswith("pg1_")
            or ":" not in puzzle_id
        )
        decoded_payload = decode_manual_puzzle_code(puzzle_id) if code_driven else None
        generated_payload: dict | None = None
        generated_solution_cells: set[int] = set()
        if code_driven and decoded_payload is None and puzzle_id:
            params = resolve_generated_code_params(puzzle_id)
            code_puzzle = generate_puzzle(
                puzzle_date=None,
                rows=params["rows"],
                cols=params["cols"],
                min_arrows=params["min_arrows"],
                verify_time_limit=settings.daily_verify_time_limit,
                seed=params["seed"],
                log_prefix=f"[check {puzzle_id}]",
            )
            generated_payload = puzzle_to_payload(code_puzzle, puzzle_id=puzzle_id, source="custom")
            generated_solution_cells = set(code_puzzle.solution_cells)

        if puzzle_id and decoded_payload is None and generated_payload is None:
            record = db.session.get(PuzzleRecord, puzzle_id)

        if record is None and decoded_payload is None and generated_payload is None:
            # fallback for older clients that only send date
            puzzle_date = str(payload.get("date") or date.today().isoformat())
            fallback_stages = daily_code_puzzles_for_date(puzzle_date)
            if fallback_stages is None:
                ensure_daily_cache_background(puzzle_date, days_ahead=2)
                return {"error": "Daily puzzle is currently being generated, come back soon!"}, 503
            if fallback_stages:
                generated_payload = fallback_stages[min(1, len(fallback_stages) - 1)]["payload"]
                generated_solution_cells = fallback_stages[min(1, len(fallback_stages) - 1)]["solution"]

        if record is None and decoded_payload is None and generated_payload is None:
            return {"error": "puzzle not found"}, 404

        if record is not None:
            puzzle_payload = deserialize_payload(record.payload_json)
            solution_cells = deserialize_solution(record.solution_json)
            uses_rule_only_validation = record.kind in {"custom", "manual"}
        elif generated_payload is not None:
            puzzle_payload = generated_payload
            solution_cells = generated_solution_cells
            uses_rule_only_validation = False
        else:
            puzzle_payload = decoded_payload
            solution_cells = set()
            uses_rule_only_validation = True

        result = check_submission(
            puzzle_payload,
            None if uses_rule_only_validation else solution_cells,
            filled_cells,
        )
        return result

    @app.post("/api/puzzle/submit")
    @require_auth
    def puzzle_submit():
        return {"error": "server-side stats/progress endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        puzzle_id = str(payload.get("puzzleId") or "").strip()
        requested_date = str(payload.get("date") or date.today().isoformat())
        filled_cells = [int(x) for x in payload.get("filledCells", [])]
        fallback_solve_seconds = int(payload.get("solveSeconds") or 0)

        record = db.session.get(PuzzleRecord, puzzle_id) if puzzle_id else None
        if record is None:
            fallback_records = get_or_create_daily_records(requested_date)
            record = fallback_records[min(1, len(fallback_records) - 1)] if fallback_records else None

        if record is None:
            return {"error": "puzzle not found"}, 404

        attempt_date = record.puzzle_date or requested_date

        solution_cells = deserialize_solution(record.solution_json)
        uses_rule_only_validation = record.kind in {"custom", "manual"}
        result = check_submission(
            deserialize_payload(record.payload_json),
            None if uses_rule_only_validation else solution_cells,
            filled_cells,
        )

        solve_seconds: int | None = None
        if result["correct"]:
            start_row = PuzzleStart.query.filter_by(
                user_id=g.current_user.id,
                puzzle_id=record.puzzle_id,
            ).first()
            if start_row is not None:
                solve_seconds = max(0, int((now_utc() - as_aware(start_row.started_at)).total_seconds()))
            else:
                solve_seconds = max(0, fallback_solve_seconds)

        stats = UserStats.query.filter_by(user_id=g.current_user.id).first()
        if not stats:
            stats = UserStats(user_id=g.current_user.id)
            db.session.add(stats)

        attempt = DailyAttempt(
            user_id=g.current_user.id,
            puzzle_date=attempt_date,
            solved=bool(result["correct"]),
            solve_seconds=solve_seconds if result["correct"] else None,
        )
        db.session.add(attempt)

        stats.games_played += 1
        if result["correct"]:
            stats.games_won += 1
            stats.total_solve_seconds += max(0, solve_seconds or 0)
            if stats.last_played_date != attempt_date:
                stats.current_streak += 1
                stats.max_streak = max(stats.max_streak, stats.current_streak)
        else:
            stats.current_streak = 0

        stats.last_played_date = attempt_date
        db.session.commit()

        return {
            "result": result,
            "stats": _serialize_stats(stats, g.current_user.id),
        }

    @app.post("/api/puzzle/start")
    @require_auth
    def puzzle_start():
        return {"error": "server-side stats/progress endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        puzzle_id = str(payload.get("puzzleId") or "").strip()
        if not puzzle_id:
            return {"error": "puzzleId is required"}, 400

        record = db.session.get(PuzzleRecord, puzzle_id)
        if record is None:
            return {"error": "puzzle not found"}, 404

        started = PuzzleStart.query.filter_by(user_id=g.current_user.id, puzzle_id=puzzle_id).first()
        now = now_utc()
        if started is None:
            started = PuzzleStart(user_id=g.current_user.id, puzzle_id=puzzle_id, started_at=now)
            db.session.add(started)
        elif record.kind != "daily":
            started.started_at = now
        db.session.commit()

        return {
            "ok": True,
            "puzzleId": puzzle_id,
            "startedAt": as_aware(started.started_at).isoformat(),
        }

    @app.get("/api/puzzle/start-status")
    @require_auth
    def puzzle_start_status():
        return {"error": "server-side stats/progress endpoints removed"}, 410
        puzzle_id = str(request.args.get("puzzleId") or "").strip()
        if not puzzle_id:
            return {"error": "puzzleId is required"}, 400

        row = PuzzleStart.query.filter_by(user_id=g.current_user.id, puzzle_id=puzzle_id).first()
        if row is None:
            return {"started": False}

        return {
            "started": True,
            "puzzleId": puzzle_id,
            "startedAt": as_aware(row.started_at).isoformat(),
            "serverNow": now_utc().isoformat(),
        }

    @app.get("/api/puzzle/daily-progress")
    @require_auth
    def puzzle_daily_progress():
        return {"error": "server-side stats/progress endpoints removed"}, 410
        puzzle_date = request.args.get("date") or date.today().isoformat()
        records = get_or_create_daily_records(puzzle_date)

        progress = DailyChallengeProgress.query.filter_by(user_id=g.current_user.id, puzzle_date=puzzle_date).first()
        stage_times = load_stage_times(progress.stage_times_json if progress else None)

        solved_stages = sum(1 for value in stage_times if value is not None)
        solved = solved_stages == len(stage_times)
        total_solve_seconds = sum(int(value or 0) for value in stage_times) if solved else None

        stage_solutions: list[list[int] | None] = []
        for index, record in enumerate(records):
            if stage_times[index] is not None:
                stage_solutions.append(sorted(deserialize_solution(record.solution_json)))
            else:
                stage_solutions.append(None)

        return {
            "date": puzzle_date,
            "challengeId": f"daily:{puzzle_date}:triple",
            "stagePuzzleIds": [record.puzzle_id for record in records],
            "started": progress is not None,
            "startedAt": as_aware(progress.started_at).isoformat() if progress else None,
            "serverNow": now_utc().isoformat(),
            "solved": solved,
            "solvedStages": solved_stages,
            "stageSolveSeconds": stage_times,
            "totalSolveSeconds": total_solve_seconds,
            "stageSolutions": stage_solutions,
        }

    @app.post("/api/puzzle/daily/start")
    @require_auth
    def puzzle_daily_start():
        return {"error": "server-side stats/progress endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        puzzle_date = str(payload.get("date") or date.today().isoformat())
        records = get_or_create_daily_records(puzzle_date)

        progress = DailyChallengeProgress.query.filter_by(user_id=g.current_user.id, puzzle_date=puzzle_date).first()
        if progress is None:
            progress = DailyChallengeProgress(
                user_id=g.current_user.id,
                puzzle_date=puzzle_date,
                started_at=now_utc(),
                stage_times_json=dump_stage_times(default_stage_times()),
            )
            db.session.add(progress)
            db.session.commit()

        stage_times = load_stage_times(progress.stage_times_json)
        solved_stages = sum(1 for value in stage_times if value is not None)
        solved = solved_stages == len(stage_times)

        return {
            "ok": True,
            "date": puzzle_date,
            "challengeId": f"daily:{puzzle_date}:triple",
            "stagePuzzleIds": [record.puzzle_id for record in records],
            "startedAt": as_aware(progress.started_at).isoformat(),
            "serverNow": now_utc().isoformat(),
            "solved": solved,
            "solvedStages": solved_stages,
            "stageSolveSeconds": stage_times,
            "totalSolveSeconds": sum(int(value or 0) for value in stage_times) if solved else None,
        }

    @app.post("/api/puzzle/daily/complete-stage")
    @require_auth
    def puzzle_daily_complete_stage():
        return {"error": "server-side stats/progress endpoints removed"}, 410
        payload = request.get_json(silent=True) or {}
        puzzle_date = str(payload.get("date") or date.today().isoformat())
        stage_index = int(payload.get("stageIndex") or 0)
        puzzle_id = str(payload.get("puzzleId") or "").strip()
        filled_cells = [int(x) for x in payload.get("filledCells", [])]
        solve_seconds = max(0, int(payload.get("solveSeconds") or 0))

        records = get_or_create_daily_records(puzzle_date)
        if stage_index < 0 or stage_index >= len(records):
            return {"error": "invalid stage index"}, 400

        record = records[stage_index]
        if puzzle_id and puzzle_id != record.puzzle_id:
            return {"error": "stage puzzle mismatch"}, 400

        result = check_submission(
            deserialize_payload(record.payload_json),
            deserialize_solution(record.solution_json),
            filled_cells,
        )
        if not result["correct"]:
            return {"error": "stage is not solved", "result": result}, 400

        progress = get_or_create_daily_challenge_progress(g.current_user.id, puzzle_date)
        stage_times = load_stage_times(progress.stage_times_json)
        existing = stage_times[stage_index]
        if existing is None or solve_seconds < existing:
            stage_times[stage_index] = solve_seconds
        progress.stage_times_json = dump_stage_times(stage_times)

        solved_stages = sum(1 for value in stage_times if value is not None)
        solved = solved_stages == len(stage_times)
        total_solve_seconds = sum(int(value or 0) for value in stage_times) if solved else None

        stats_payload = _serialize_stats(None, g.current_user.id)
        if solved:
            progress.completed_at = progress.completed_at or now_utc()
            stats = record_daily_challenge_win(g.current_user.id, puzzle_date, total_solve_seconds or 0)
            stats_payload = _serialize_stats(stats, g.current_user.id)

        db.session.commit()

        stage_solutions: list[list[int] | None] = []
        for index, stage_record in enumerate(records):
            if stage_times[index] is not None:
                stage_solutions.append(sorted(deserialize_solution(stage_record.solution_json)))
            else:
                stage_solutions.append(None)

        return {
            "ok": True,
            "date": puzzle_date,
            "challengeId": f"daily:{puzzle_date}:triple",
            "stageSolveSeconds": stage_times,
            "solvedStages": solved_stages,
            "solved": solved,
            "totalSolveSeconds": total_solve_seconds,
            "stageSolutions": stage_solutions,
            "stats": stats_payload,
        }

    return app


def _serialize_stats(stats: UserStats | None, user_id: int | None = None) -> dict:
    if user_id is None and stats is not None:
        user_id = stats.user_id

    recent_rows = []
    stage_times_by_date: dict[str, list[int | None]] = {}
    if user_id is not None:
        recent_rows = (
            db.session.query(
                DailyAttempt.puzzle_date.label("puzzle_date"),
                func.min(DailyAttempt.solve_seconds).label("solve_seconds"),
                func.max(DailyAttempt.submitted_at).label("last_submitted_at"),
            )
            .filter(
                and_(
                    DailyAttempt.user_id == user_id,
                    DailyAttempt.solved.is_(True),
                    DailyAttempt.solve_seconds.isnot(None),
                )
            )
            .group_by(DailyAttempt.puzzle_date)
            .order_by(func.max(DailyAttempt.submitted_at).desc())
            .limit(20)
            .all()
        )
        progress_rows = (
            DailyChallengeProgress.query.filter_by(user_id=user_id)
            .order_by(DailyChallengeProgress.puzzle_date.desc())
            .all()
        )
        for row in progress_rows:
            try:
                parsed = json.loads(row.stage_times_json or "[]")
            except json.JSONDecodeError:
                parsed = []
            if not isinstance(parsed, list):
                continue
            normalized: list[int | None] = []
            for value in parsed:
                if value is None:
                    normalized.append(None)
                else:
                    try:
                        normalized.append(max(0, int(value)))
                    except (TypeError, ValueError):
                        normalized.append(None)
            stage_times_by_date[row.puzzle_date] = normalized

    recent_solve_times = [
        {
            "puzzleDate": row.puzzle_date,
            "solveSeconds": int(row.solve_seconds or 0),
            "challengeTotalSeconds": int(row.solve_seconds or 0),
            "stageSolveSeconds": stage_times_by_date.get(row.puzzle_date),
        }
        for row in recent_rows
    ]

    if not stats:
        return {
            "gamesPlayed": 0,
            "gamesWon": 0,
            "currentStreak": 0,
            "maxStreak": 0,
            "winRate": 0,
            "avgSolveSeconds": None,
            "lastPlayedDate": None,
            "recentSolveTimes": recent_solve_times,
        }

    win_rate = int((stats.games_won / stats.games_played) * 100) if stats.games_played else 0
    avg = int(stats.total_solve_seconds / stats.games_won) if stats.games_won else None
    return {
        "gamesPlayed": stats.games_played,
        "gamesWon": stats.games_won,
        "currentStreak": stats.current_streak,
        "maxStreak": stats.max_streak,
        "winRate": win_rate,
        "avgSolveSeconds": avg,
        "lastPlayedDate": stats.last_played_date,
        "recentSolveTimes": recent_solve_times,
    }


app = create_app()
