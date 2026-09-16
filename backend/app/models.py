from __future__ import annotations

from datetime import datetime, timezone

from flask_sqlalchemy import SQLAlchemy
from werkzeug.security import check_password_hash, generate_password_hash


db = SQLAlchemy()


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


class User(db.Model):
    __tablename__ = "users"

    id = db.Column(db.Integer, primary_key=True)
    email = db.Column(db.String(255), unique=True, nullable=False)
    password_hash = db.Column(db.String(255), nullable=False)
    auth_method = db.Column(db.String(24), nullable=False, default="password")
    oauth_provider = db.Column(db.String(24), nullable=True)
    oauth_subject = db.Column(db.String(255), nullable=True)
    username = db.Column(db.String(80), unique=True, nullable=False)
    username_changed_at = db.Column(db.DateTime(timezone=True), nullable=True)
    profile_image_data = db.Column(db.Text, nullable=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=now_utc)

    stats = db.relationship("UserStats", back_populates="user", uselist=False, cascade="all, delete-orphan")
    sessions = db.relationship("UserSession", back_populates="user", cascade="all, delete-orphan")

    def set_password(self, raw_password: str) -> None:
        self.password_hash = generate_password_hash(raw_password)

    def check_password(self, raw_password: str) -> bool:
        return check_password_hash(self.password_hash, raw_password)


class UserStats(db.Model):
    __tablename__ = "user_stats"

    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), primary_key=True)
    games_played = db.Column(db.Integer, nullable=False, default=0)
    games_won = db.Column(db.Integer, nullable=False, default=0)
    current_streak = db.Column(db.Integer, nullable=False, default=0)
    max_streak = db.Column(db.Integer, nullable=False, default=0)
    last_played_date = db.Column(db.String(10), nullable=True)
    total_solve_seconds = db.Column(db.Integer, nullable=False, default=0)

    user = db.relationship("User", back_populates="stats")


class UserSession(db.Model):
    __tablename__ = "user_sessions"

    token = db.Column(db.String(128), primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=now_utc)
    expires_at = db.Column(db.DateTime(timezone=True), nullable=False)

    user = db.relationship("User", back_populates="sessions")


class DailyAttempt(db.Model):
    __tablename__ = "daily_attempts"

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), nullable=False)
    puzzle_date = db.Column(db.String(10), nullable=False)
    solved = db.Column(db.Boolean, nullable=False, default=False)
    solve_seconds = db.Column(db.Integer, nullable=True)
    submitted_at = db.Column(db.DateTime(timezone=True), nullable=False, default=now_utc)


class DailyChallengeProgress(db.Model):
    __tablename__ = "daily_challenge_progress"
    __table_args__ = (db.UniqueConstraint("user_id", "puzzle_date", name="uq_daily_challenge_user_date"),)

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), nullable=False)
    puzzle_date = db.Column(db.String(10), nullable=False)
    started_at = db.Column(db.DateTime(timezone=True), nullable=False, default=now_utc)
    stage_times_json = db.Column(db.Text, nullable=False, default="[]")
    completed_at = db.Column(db.DateTime(timezone=True), nullable=True)


class PuzzleRecord(db.Model):
    __tablename__ = "puzzle_records"

    puzzle_id = db.Column(db.String(80), primary_key=True)
    kind = db.Column(db.String(16), nullable=False)  # daily | custom
    puzzle_date = db.Column(db.String(10), nullable=True)
    rows = db.Column(db.Integer, nullable=False)
    cols = db.Column(db.Integer, nullable=False)
    min_arrows = db.Column(db.Integer, nullable=False)
    seed = db.Column(db.Integer, nullable=False)
    payload_json = db.Column(db.Text, nullable=False)
    solution_json = db.Column(db.Text, nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=now_utc)


class PuzzleStart(db.Model):
    __tablename__ = "puzzle_starts"

    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), primary_key=True)
    puzzle_id = db.Column(db.String(80), primary_key=True)
    started_at = db.Column(db.DateTime(timezone=True), nullable=False, default=now_utc)


class EmailVerification(db.Model):
    __tablename__ = "email_verifications"

    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), primary_key=True)
    code = db.Column(db.String(16), nullable=False)
    expires_at = db.Column(db.DateTime(timezone=True), nullable=False)
    verified = db.Column(db.Boolean, nullable=False, default=False)
    updated_at = db.Column(db.DateTime(timezone=True), nullable=False, default=now_utc)
