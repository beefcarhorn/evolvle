from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import base64
import json
import logging
import random
import secrets
import threading
import time
from urllib import parse, request as urlrequest

from flask import Flask, g, redirect, request
from flask_cors import CORS
from sqlalchemy import and_, inspect, or_
from sqlalchemy.exc import IntegrityError

from .auth import create_session, destroy_session, require_auth
from .config import load_settings
from .evolmino_service import (
    check_submission,
    deserialize_payload,
    deserialize_solution,
    generate_puzzle,
    make_custom_puzzle_id,
    make_daily_puzzle_id,
    puzzle_to_payload,
    seed_for_date,
    serialize_payload,
    serialize_solution,
)
from .models import DailyAttempt, EmailVerification, Friendship, PuzzleRecord, PuzzleStart, User, UserStats, db, now_utc


def create_app() -> Flask:
    settings = load_settings()

    logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s %(name)s: %(message)s")
    logger = logging.getLogger("evolmino")

    app = Flask(__name__)
    app.config["SECRET_KEY"] = settings.secret_key
    app.config["SQLALCHEMY_DATABASE_URI"] = settings.database_url
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False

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
        if alter_stmts:
            with db.engine.begin() as conn:
                for stmt in alter_stmts:
                    conn.exec_driver_sql(stmt)

    inflight_lock = threading.Lock()
    inflight_events: dict[str, threading.Event] = {}
    oauth_state_lock = threading.Lock()
    oauth_states: dict[str, dict[str, str | float]] = {}

    def friendship_pair(a: int, b: int) -> tuple[int, int]:
        return (a, b) if a < b else (b, a)

    def friend_ids_for_user(user_id: int) -> list[int]:
        rows = Friendship.query.filter(
            or_(Friendship.user_id == user_id, Friendship.friend_id == user_id)
        ).all()
        ids = []
        for row in rows:
            ids.append(row.friend_id if row.user_id == user_id else row.user_id)
        return ids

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

    def get_or_create_daily_record(puzzle_date: str) -> PuzzleRecord:
        rows = settings.daily_size
        cols = settings.daily_size
        min_arrows = settings.daily_min_arrows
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
                        get_or_create_daily_record(target)
                        logger.info("[daily %s] prewarmed day +%s (%s)", base_date, offset, target)
                    except Exception as exc:  # noqa: BLE001
                        logger.info("[daily %s] prewarm failed for %s: %s", base_date, target, exc)

        thread = threading.Thread(target=_worker, daemon=True)
        thread.start()

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.post("/api/auth/register")
    def register():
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
        destroy_session(g.auth_token)
        return {"ok": True}

    @app.get("/api/me")
    @require_auth
    def me():
        stats = UserStats.query.filter_by(user_id=g.current_user.id).first()
        return {
            "user": {
                "id": g.current_user.id,
                "email": g.current_user.email,
            },
            "stats": _serialize_stats(stats),
        }

    @app.get("/api/puzzle/today")
    def puzzle_today():
        puzzle_date = request.args.get("date") or date.today().isoformat()
        t0 = time.perf_counter()
        record = get_or_create_daily_record(puzzle_date)
        payload = deserialize_payload(record.payload_json)
        logger.info("[daily %s] served in %.2fs (%s)", puzzle_date, time.perf_counter() - t0, record.puzzle_id)
        if puzzle_date == date.today().isoformat():
            prewarm_future_days_async(puzzle_date, days_ahead=2)
        return payload

    @app.get("/api/puzzle/by-code/<code>")
    def puzzle_by_code(code: str):
        record = db.session.get(PuzzleRecord, code)
        if record is None:
            return {"error": "puzzle code not found"}, 404
        return deserialize_payload(record.payload_json)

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
        puzzle_id = make_custom_puzzle_id(rows, cols, min_arrows)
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
        out_payload = puzzle_to_payload(puzzle, puzzle_id=puzzle_id, source="custom")
        record = PuzzleRecord(
            puzzle_id=puzzle_id,
            kind="custom",
            puzzle_date=None,
            rows=rows,
            cols=cols,
            min_arrows=min_arrows,
            seed=puzzle.seed,
            payload_json=serialize_payload(out_payload),
            solution_json=serialize_solution(puzzle.solution_cells),
        )
        db.session.add(record)
        db.session.commit()
        logger.info("[custom %s] generated and stored", puzzle_id)
        return out_payload

    @app.post("/api/puzzle/create-manual")
    def puzzle_create_manual():
        payload = request.get_json(silent=True) or {}

        rows = int(payload.get("rows") or 0)
        cols = int(payload.get("cols") or 0)
        if rows < 4 or cols < 4:
            return {"error": "rows/cols must be at least 4."}, 400

        given_squares = sorted({int(x) for x in payload.get("givenSquares", []) if 0 <= int(x) < rows * cols})
        given_shaded = sorted({int(x) for x in payload.get("givenShaded", []) if 0 <= int(x) < rows * cols})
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

        puzzle_id = make_custom_puzzle_id(rows, cols, max(1, len(arrow_paths)))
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

        record = PuzzleRecord(
            puzzle_id=puzzle_id,
            kind="manual",
            puzzle_date=None,
            rows=rows,
            cols=cols,
            min_arrows=max(1, len(arrow_paths)),
            seed=0,
            payload_json=serialize_payload(out_payload),
            solution_json=serialize_solution(set(solution_cells)),
        )
        db.session.add(record)
        db.session.commit()
        logger.info("[manual %s] stored authored puzzle rows=%s cols=%s arrows=%s", puzzle_id, rows, cols, len(arrow_paths))
        return out_payload

    @app.post("/api/puzzle/check")
    def puzzle_check():
        payload = request.get_json(silent=True) or {}
        puzzle_id = str(payload.get("puzzleId") or "").strip()
        filled_cells = [int(x) for x in payload.get("filledCells", [])]

        record = None
        if puzzle_id:
            record = db.session.get(PuzzleRecord, puzzle_id)
        if record is None:
            # fallback for older clients that only send date
            puzzle_date = str(payload.get("date") or date.today().isoformat())
            record = get_or_create_daily_record(puzzle_date)

        if record is None:
            return {"error": "puzzle not found"}, 404

        result = check_submission(
            deserialize_payload(record.payload_json),
            deserialize_solution(record.solution_json),
            filled_cells,
        )
        return result

    @app.post("/api/puzzle/submit")
    @require_auth
    def puzzle_submit():
        payload = request.get_json(silent=True) or {}
        puzzle_id = str(payload.get("puzzleId") or "").strip()
        puzzle_date = str(payload.get("date") or date.today().isoformat())
        filled_cells = [int(x) for x in payload.get("filledCells", [])]
        fallback_solve_seconds = int(payload.get("solveSeconds") or 0)

        record = db.session.get(PuzzleRecord, puzzle_id) if puzzle_id else None
        if record is None:
            record = get_or_create_daily_record(puzzle_date)

        result = check_submission(
            deserialize_payload(record.payload_json),
            deserialize_solution(record.solution_json),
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
            elif fallback_solve_seconds > 0:
                solve_seconds = fallback_solve_seconds

        stats = UserStats.query.filter_by(user_id=g.current_user.id).first()
        if not stats:
            stats = UserStats(user_id=g.current_user.id)
            db.session.add(stats)

        attempt = DailyAttempt(
            user_id=g.current_user.id,
            puzzle_date=record.puzzle_date or puzzle_date,
            solved=bool(result["correct"]),
            solve_seconds=solve_seconds if result["correct"] else None,
        )
        db.session.add(attempt)

        stats.games_played += 1
        if result["correct"]:
            stats.games_won += 1
            stats.total_solve_seconds += max(0, solve_seconds or 0)
            if stats.last_played_date != puzzle_date:
                stats.current_streak += 1
                stats.max_streak = max(stats.max_streak, stats.current_streak)
        else:
            stats.current_streak = 0

        stats.last_played_date = puzzle_date
        db.session.commit()

        return {
            "result": result,
            "stats": _serialize_stats(stats),
        }

    @app.post("/api/puzzle/start")
    @require_auth
    def puzzle_start():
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
        puzzle_date = request.args.get("date") or date.today().isoformat()
        record = get_or_create_daily_record(puzzle_date)

        start_row = PuzzleStart.query.filter_by(user_id=g.current_user.id, puzzle_id=record.puzzle_id).first()
        started = start_row is not None

        best_attempt = (
            DailyAttempt.query.filter(
                and_(
                    DailyAttempt.user_id == g.current_user.id,
                    DailyAttempt.puzzle_date == puzzle_date,
                    DailyAttempt.solved.is_(True),
                )
            )
            .order_by(DailyAttempt.solve_seconds.asc(), DailyAttempt.submitted_at.asc())
            .first()
        )

        solved = best_attempt is not None and best_attempt.solve_seconds is not None
        solution_cells: list[int] | None = None
        if solved:
            solution_cells = sorted(deserialize_solution(record.solution_json))

        return {
            "date": puzzle_date,
            "puzzleId": record.puzzle_id,
            "started": started,
            "startedAt": as_aware(start_row.started_at).isoformat() if start_row else None,
            "serverNow": now_utc().isoformat(),
            "solved": solved,
            "bestSolveSeconds": int(best_attempt.solve_seconds) if solved else None,
            "solutionCells": solution_cells,
        }

    @app.post("/api/friends/add")
    @require_auth
    def add_friend():
        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email") or "").strip().lower()
        if not email:
            return {"error": "email is required"}, 400

        friend = User.query.filter_by(email=email).first()
        if friend is None:
            return {"error": "user not found"}, 404
        if friend.id == g.current_user.id:
            return {"error": "you cannot friend yourself"}, 400

        a, b = friendship_pair(g.current_user.id, friend.id)
        existing = Friendship.query.filter_by(user_id=a, friend_id=b).first()
        if existing is None:
            db.session.add(Friendship(user_id=a, friend_id=b))
            db.session.commit()

        return {
            "ok": True,
            "friend": {"id": friend.id, "email": friend.email},
        }

    @app.get("/api/friends/list")
    @require_auth
    def friends_list():
        ids = friend_ids_for_user(g.current_user.id)
        if not ids:
            return {"friends": []}
        users = User.query.filter(User.id.in_(ids)).order_by(User.email.asc()).all()
        return {
            "friends": [{"id": user.id, "email": user.email} for user in users]
        }

    @app.get("/api/friends/daily")
    @require_auth
    def friends_daily():
        puzzle_date = request.args.get("date") or date.today().isoformat()

        ids = set(friend_ids_for_user(g.current_user.id))
        ids.add(g.current_user.id)

        users = User.query.filter(User.id.in_(ids)).all()
        email_by_id = {u.id: u.email for u in users}

        attempts = (
            DailyAttempt.query.filter(
                and_(DailyAttempt.puzzle_date == puzzle_date, DailyAttempt.user_id.in_(ids), DailyAttempt.solved.is_(True))
            )
            .order_by(DailyAttempt.solve_seconds.asc(), DailyAttempt.submitted_at.asc())
            .all()
        )

        best: dict[int, int] = {}
        for attempt in attempts:
            if attempt.solve_seconds is None:
                continue
            if attempt.user_id not in best:
                best[attempt.user_id] = attempt.solve_seconds

        leaderboard = sorted(
            (
                {
                    "userId": uid,
                    "email": email_by_id.get(uid, f"user-{uid}"),
                    "solveSeconds": secs,
                    "isYou": uid == g.current_user.id,
                }
                for uid, secs in best.items()
            ),
            key=lambda row: row["solveSeconds"],
        )

        return {
            "date": puzzle_date,
            "leaderboard": leaderboard,
        }

    return app


def _serialize_stats(stats: UserStats | None) -> dict:
    if not stats:
        return {
            "gamesPlayed": 0,
            "gamesWon": 0,
            "currentStreak": 0,
            "maxStreak": 0,
            "winRate": 0,
            "avgSolveSeconds": None,
            "lastPlayedDate": None,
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
    }


app = create_app()
