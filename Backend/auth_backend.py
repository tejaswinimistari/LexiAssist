"""Authentication (Option A: self-hosted, free, no external service).

- Passwords: PBKDF2-HMAC-SHA256 (stdlib hashlib) with a per-user random salt.
  Passwords must be unique across accounts (checked via a keyed fingerprint,
  never by storing the password itself).
- Sessions: HS256-signed token in an HttpOnly cookie (7-day expiry). The
  token carries a per-user token_version; a password reset bumps it, which
  invalidates every old session.
- Login identifier: username OR email OR mobile number + password.
- Mobile number: separate country code (e.g. +91) + exactly 10 local digits.
- Uniqueness: username, email, mobile number and password are unique across
  users. Name, gender and date of birth may repeat.
- Lockout: 5 failed attempts for an identifier locks it for 5 minutes.
- Forgot password: verified with the account's date of birth (works offline,
  no email server needed). Resetting bumps token_version (logs out old sessions).
"""
import base64
import hashlib
import hmac
import json
import os
import re
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

# Load the project-root .env before reading SECRET_KEY so the configured key is
# actually used (real environment variables still take precedence).
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

DB_PATH = Path(__file__).resolve().parent / "lexassist.db"
COOKIE_NAME = "lexassist_token"
TOKEN_TTL_SECONDS = 7 * 24 * 3600
PBKDF2_ITERATIONS = 600_000
SECRET = os.getenv("SECRET_KEY") or os.getenv("AUTH_SECRET", "lexassist-dev-secret-change-in-production")

USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,20}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
GENDERS = {"Female", "Male", "Other", "Prefer not to say"}

# Country dial codes offered on the Sign Up page. The mobile number itself
# must always be exactly 10 digits (without the country code).
COUNTRY_CODES = {
    "+91": "India",
    "+1": "USA / Canada",
    "+44": "United Kingdom",
    "+61": "Australia",
    "+971": "UAE",
    "+65": "Singapore",
    "+81": "Japan",
    "+49": "Germany",
    "+33": "France",
    "+92": "Pakistan",
    "+880": "Bangladesh",
    "+977": "Nepal",
    "+94": "Sri Lanka",
}

# identifier -> (failed_count, lock_until_epoch)
_attempts = {}


def _connect():
    return sqlite3.connect(DB_PATH)


def init_auth_db():
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                username TEXT NOT NULL,
                username_norm TEXT NOT NULL UNIQUE,
                email TEXT NOT NULL,
                email_norm TEXT NOT NULL UNIQUE,
                contact TEXT NOT NULL,
                contact_norm TEXT NOT NULL UNIQUE,
                country_code TEXT NOT NULL DEFAULT '+91',
                contact_local TEXT,
                password_hash TEXT NOT NULL,
                salt TEXT NOT NULL,
                password_fp TEXT,
                dob TEXT NOT NULL,
                gender TEXT NOT NULL,
                token_version INTEGER NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        # Migrate databases created before country_code / contact_local /
        # password_fp existed (keeps existing accounts and history intact).
        cols = {row[1] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "country_code" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN country_code TEXT NOT NULL DEFAULT '+91'")
        if "contact_local" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN contact_local TEXT")
        if "password_fp" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN password_fp TEXT")
        legacy_rows = conn.execute(
            "SELECT id, contact, contact_norm FROM users WHERE contact_local IS NULL OR contact_local = ''"
        ).fetchall()
        for uid, contact, contact_norm in legacy_rows:
            digits = re.sub(r"\D", "", contact_norm or contact or "")
            if len(digits) == 10:
                # Old rows stored only the local mobile number -> assume +91.
                conn.execute(
                    "UPDATE users SET country_code = '+91', contact = ?, contact_norm = ?, contact_local = ? WHERE id = ?",
                    (f"+91 {digits}", "91" + digits, digits, uid),
                )
            elif len(digits) > 10:
                conn.execute(
                    "UPDATE users SET contact_local = ? WHERE id = ?",
                    (digits[-10:], uid),
                )
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_password_fp ON users(password_fp)")
        conn.commit()


init_auth_db()


def _hash_password(password: str, salt_hex: str) -> str:
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode(), bytes.fromhex(salt_hex), PBKDF2_ITERATIONS
    )
    return digest.hex()


def _password_fingerprint(password: str) -> str:
    """Deterministic keyed fingerprint used only to enforce 'no two accounts
    share the same password'. The plain password is never stored."""
    return hmac.new(SECRET.encode(), ("lexassist-password:" + password).encode(), hashlib.sha256).hexdigest()


def _new_salt() -> str:
    return os.urandom(16).hex()


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(data: str) -> bytes:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))


def _make_token(user) -> str:
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = _b64(json.dumps({
        "sub": user["id"],
        "username": user["username"],
        "exp": int(time.time()) + TOKEN_TTL_SECONDS,
        "ver": user["token_version"],
    }).encode())
    signing_input = f"{header}.{payload}"
    signature = _b64(hmac.new(SECRET.encode(), signing_input.encode(), hashlib.sha256).digest())
    return f"{signing_input}.{signature}"


def _verify_token(token: str):
    try:
        header, payload, signature = token.split(".")
        expected = _b64(hmac.new(SECRET.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(expected, signature):
            return None
        data = json.loads(_unb64(payload))
        if data.get("exp", 0) < time.time():
            return None
        return data
    except Exception:
        return None


def _public_user(row) -> dict:
    data = dict(row)
    return {
        "id": data["id"],
        "name": data["name"],
        "username": data["username"],
        "email": data["email"],
        "contact": data["contact"],
        "country_code": data.get("country_code") or "+91",
        "dob": data["dob"],
        "gender": data["gender"],
    }


def _find_by_identifier(identifier: str):
    ident = identifier.strip()
    norm = ident.lower()
    digits = re.sub(r"\D", "", ident)
    phone_like = bool(re.fullmatch(r"[+0-9\s\-()]+", ident))
    local = digits if phone_like and len(digits) == 10 else ""
    with _connect() as conn:
        conn.row_factory = sqlite3.Row
        # Username / email first, then full international number, then the
        # 10-digit local number (so either "+91 98765 43210" or "9876543210" works).
        row = conn.execute(
            "SELECT * FROM users WHERE username_norm = ? OR email_norm = ?",
            (norm, norm),
        ).fetchone()
        if row is None and digits:
            row = conn.execute("SELECT * FROM users WHERE contact_norm = ?", (digits,)).fetchone()
        if row is None and local:
            # Bare 10-digit local number (works for the legacy +91 format too).
            rows = conn.execute("SELECT * FROM users WHERE contact_local = ?", (local,)).fetchall()
            if len(rows) > 1:
                raise HTTPException(
                    status_code=400,
                    detail="This mobile number matches more than one account. Please login with your country code (for example +91 9876543210) or with your username/email.",
                )
            row = rows[0] if rows else None
    return dict(row) if row else None


def _find_conflict(conn, username_norm=None, email_norm=None, contact_norm=None,
                   password_fp=None, exclude_id=None):
    """Return a friendly message if one of the unique values is already used."""
    exclude_sql = " AND id != ?" if exclude_id is not None else ""

    def exists(column, value):
        if not value:
            return False
        params = [value] + ([exclude_id] if exclude_id is not None else [])
        return conn.execute(
            f"SELECT 1 FROM users WHERE {column} = ?{exclude_sql}", params
        ).fetchone() is not None

    if exists("username_norm", username_norm):
        return "This username is already taken. Please choose a different username."
    if exists("email_norm", email_norm):
        return "This email is already registered. Please login instead."
    if exists("contact_norm", contact_norm):
        return "This mobile number is already registered. Please login instead."
    if exists("password_fp", password_fp):
        return "This password is already used by another account. Please choose a different password."
    return None


def get_optional_user(request: Request) -> Optional[dict]:
    """Return the logged-in user (public fields) or None. Never raises."""
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        auth = request.headers.get("Authorization", "")
        if auth.lower().startswith("bearer "):
            token = auth[7:]
    if not token:
        return None
    data = _verify_token(token)
    if not data:
        return None
    with _connect() as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM users WHERE id = ?", (data["sub"],)).fetchone()
    if not row or row["token_version"] != data.get("ver"):
        return None
    return _public_user(row)


def require_user(request: Request) -> dict:
    user = get_optional_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Please login first.")
    return user


def _check_lockout(key: str):
    count, lock_until = _attempts.get(key, (0, 0))
    if lock_until > time.time():
        raise HTTPException(status_code=429, detail="Too many failed attempts. Please wait 5 minutes and try again.")
    if lock_until and lock_until <= time.time():
        _attempts.pop(key, None)


def _register_failure(key: str):
    count, _ = _attempts.get(key, (0, 0))
    count += 1
    lock_until = time.time() + 300 if count >= 5 else 0
    _attempts[key] = (count, lock_until)
    if lock_until:
        _attempts[key] = (0, lock_until)


def _set_cookie(response: Response, user_row):
    response.set_cookie(
        COOKIE_NAME, _make_token(user_row),
        max_age=TOKEN_TTL_SECONDS, httponly=True, samesite="lax", path="/",
    )


class SignupRequest(BaseModel):
    name: str
    username: str
    email: str
    contact: str
    password: str
    confirm_password: str
    dob: str  # YYYY-MM-DD
    gender: str
    country_code: str = "+91"


class LoginRequest(BaseModel):
    identifier: str
    password: str


class ForgotRequest(BaseModel):
    identifier: str
    dob: str
    new_password: str
    confirm_password: str


def _validate_password(password: str, confirm: str):
    if len(password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters long.")
    if password != confirm:
        raise HTTPException(status_code=400, detail="Passwords do not match.")


@router.post("/signup")
async def signup(req: SignupRequest, response: Response):
    name = req.name.strip()
    username = req.username.strip()
    email = req.email.strip()
    country_code = req.country_code.strip()
    if country_code and not country_code.startswith("+"):
        country_code = "+" + country_code
    contact_input = req.contact.strip()
    contact_local = re.sub(r"[\s\-]", "", contact_input)

    if len(name) < 2:
        raise HTTPException(status_code=400, detail="Please enter your full name.")
    if not USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="Username must be 3–20 letters, numbers or underscores.")
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    if country_code not in COUNTRY_CODES:
        raise HTTPException(status_code=400, detail="Please select a valid country code.")
    if not re.fullmatch(r"[0-9\s\-]+", contact_input) or not re.fullmatch(r"\d{10}", contact_local):
        raise HTTPException(
            status_code=400,
            detail="Mobile number must be exactly 10 digits (without the country code).",
        )
    if req.gender not in GENDERS:
        raise HTTPException(status_code=400, detail="Please select a gender.")
    try:
        dob = datetime.strptime(req.dob, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="Please enter your date of birth.")
    age = (datetime.now().date() - dob).days // 365
    if age < 5 or age > 100:
        raise HTTPException(status_code=400, detail="Please enter a valid date of birth.")
    _validate_password(req.password, req.confirm_password)

    contact_norm = country_code.lstrip("+") + contact_local
    contact_display = f"{country_code} {contact_local}"
    password_fp = _password_fingerprint(req.password)
    salt = _new_salt()
    password_hash = _hash_password(req.password, salt)

    try:
        with _connect() as conn:
            conn.row_factory = sqlite3.Row
            conflict = _find_conflict(
                conn,
                username_norm=username.lower(),
                email_norm=email.lower(),
                contact_norm=contact_norm,
                password_fp=password_fp,
            )
            if conflict:
                raise HTTPException(status_code=409, detail=conflict)
            cursor = conn.execute(
                """INSERT INTO users
                   (name, username, username_norm, email, email_norm, contact, contact_norm,
                    country_code, contact_local, password_hash, salt, password_fp, dob, gender)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (name, username, username.lower(), email, email.lower(), contact_display, contact_norm,
                 country_code, contact_local, password_hash, salt, password_fp, req.dob, req.gender),
            )
            conn.commit()
            user_id = cursor.lastrowid
    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="One of these details (username, email, mobile number or password) is already in use. Please change it and try again.",
        )

    user_row = {"id": user_id, "username": username, "token_version": 0}
    _set_cookie(response, user_row)
    return {
        "status": "success",
        "user": {
            "id": user_id, "name": name, "username": username, "email": email,
            "contact": contact_display, "country_code": country_code,
            "dob": req.dob, "gender": req.gender,
        },
    }


@router.post("/login")
async def login(req: LoginRequest, response: Response):
    key = req.identifier.strip().lower()
    _check_lockout(key)
    user = _find_by_identifier(req.identifier)
    ok = user is not None and hmac.compare_digest(
        _hash_password(req.password, user["salt"]), user["password_hash"]
    )
    if not ok:
        _register_failure(key)
        raise HTTPException(status_code=401, detail="Incorrect username/email/mobile number or password. Please try again.")
    _attempts.pop(key, None)
    # Backfill the password fingerprint for accounts created before it existed
    # (so their password is also protected by the uniqueness rule).
    if not user.get("password_fp"):
        try:
            with _connect() as conn:
                conn.execute(
                    "UPDATE users SET password_fp = ? WHERE id = ? AND (password_fp IS NULL OR password_fp = '')",
                    (_password_fingerprint(req.password), user["id"]),
                )
                conn.commit()
        except sqlite3.IntegrityError:
            pass
    _set_cookie(response, user)
    return {"status": "success", "user": _public_user(user)}


@router.post("/logout")
async def logout(response: Response):
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"status": "success"}


@router.get("/me")
async def me(request: Request):
    user = get_optional_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Not logged in.")
    return {"status": "success", "user": user}


@router.post("/forgot-password")
async def forgot_password(req: ForgotRequest):
    key = req.identifier.strip().lower()
    _check_lockout(key)
    _validate_password(req.new_password, req.confirm_password)
    user = _find_by_identifier(req.identifier)
    if not user or user["dob"] != req.dob.strip():
        _register_failure(key)
        raise HTTPException(status_code=400, detail="Details do not match. Please check your username/email/mobile number and date of birth.")
    new_fp = _password_fingerprint(req.new_password)
    salt = _new_salt()
    with _connect() as conn:
        conn.row_factory = sqlite3.Row
        conflict = _find_conflict(conn, password_fp=new_fp, exclude_id=user["id"])
        if conflict:
            raise HTTPException(status_code=409, detail="This password is already used by another account. Please choose a different password.")
        conn.execute(
            "UPDATE users SET password_hash = ?, salt = ?, password_fp = ?, token_version = token_version + 1 WHERE id = ?",
            (_hash_password(req.new_password, salt), salt, new_fp, user["id"]),
        )
        conn.commit()
    _attempts.pop(key, None)
    return {"status": "success", "message": "Password changed successfully. Please login with your new password."}
