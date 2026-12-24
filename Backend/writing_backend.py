"""Writing Practice routes: save traced strokes and analyse stroke behaviour.

The tracing/ animation itself happens in the browser (GSAP + canvas); this
module only stores stroke points and returns simple practice feedback
(smoothness, hesitations, speed, direction) in SQLite.
"""
import json
import math
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

router = APIRouter(prefix="/writing", tags=["Writing Practice"])

DB_PATH = Path(__file__).resolve().parent / "lexassist.db"
LOCAL_USER = "local-user"  # no login system in this learning-support build


def _connect():
    return sqlite3.connect(DB_PATH)


def init_db():
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS writing_data (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_email TEXT,
                letter TEXT,
                mode TEXT,
                points_json TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS writing_analysis (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_email TEXT,
                letter TEXT,
                mode TEXT,
                smoothness REAL,
                hesitation INTEGER,
                duration INTEGER,
                avg_speed REAL,
                mirror_flag TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        conn.commit()


init_db()


class Point(BaseModel):
    x: float
    y: float
    t: int  # epoch milliseconds from the browser


class WritingPayload(BaseModel):
    letter: str
    mode: str
    points: List[Point]


class AnalyzePayload(BaseModel):
    points: List[Point]
    mode: str = "train"
    granularity: str = "letter"
    letter: Optional[str] = "unknown"


def analyze_strokes(points: List[Point]):
    if len(points) < 2:
        return {"smoothness": 0, "hesitation": 0, "duration": 0,
                "avg_speed": 0, "mirror_flag": "LOW"}

    total_distance, hesitation = 0.0, 0
    for prev, cur in zip(points, points[1:]):
        total_distance += math.hypot(cur.x - prev.x, cur.y - prev.y)
        if cur.t - prev.t > 200:  # >200ms gap while drawing = hesitation
            hesitation += 1

    duration = points[-1].t - points[0].t
    return {
        "smoothness": round(max(0, 100 - hesitation * 8), 2),
        "hesitation": hesitation,
        "duration": duration,
        "avg_speed": round(total_distance / duration, 4) if duration > 0 else 0,
        "mirror_flag": "HIGH" if (points[-1].x - points[0].x) < -10 else "LOW",
    }


def _owner_email(request) -> str:
    """Logged-in user's email, or the shared local-user bucket for guests."""
    try:
        from auth_backend import get_optional_user

        user = get_optional_user(request)
        return user["email"] if user else LOCAL_USER
    except Exception:
        return LOCAL_USER


@router.post("/save-writing")
async def save_writing(payload: WritingPayload, request: Request):
    try:
        with _connect() as conn:
            conn.execute(
                "INSERT INTO writing_data (user_email, letter, mode, points_json) VALUES (?, ?, ?, ?)",
                (_owner_email(request), payload.letter, payload.mode,
                 json.dumps([p.model_dump() for p in payload.points])),
            )
            conn.commit()
    except sqlite3.Error as e:
        raise HTTPException(status_code=500, detail=f"Database error: {e}")
    return {"status": "saved", "timestamp": datetime.now(timezone.utc).isoformat()}


@router.post("/analyze")
async def analyze(payload: AnalyzePayload, request: Request):
    analysis = analyze_strokes(payload.points)
    try:
        with _connect() as conn:
            conn.execute(
                """INSERT INTO writing_analysis
                   (user_email, letter, mode, smoothness, hesitation, duration, avg_speed, mirror_flag)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (_owner_email(request), payload.letter, payload.mode, analysis["smoothness"],
                 analysis["hesitation"], analysis["duration"],
                 analysis["avg_speed"], analysis["mirror_flag"]),
            )
            conn.commit()
    except sqlite3.Error as e:
        raise HTTPException(status_code=500, detail=f"Database error: {e}")
    return {"status": "success", "analysis": analysis}


@router.get("/analytics")
async def get_analytics(request: Request):
    with _connect() as conn:
        rows = conn.execute(
            """SELECT letter, smoothness, hesitation, avg_speed, mirror_flag, created_at
               FROM writing_analysis WHERE user_email = ? ORDER BY created_at DESC LIMIT 100""",
            (_owner_email(request),),
        ).fetchall()
    return [
        {"letter": r[0], "smoothness": r[1], "hesitation": r[2],
         "speed": r[3], "mirror": r[4], "date": r[5]}
        for r in rows
    ]


@router.get("/guide/{letter}")
async def get_guide(letter: str):
    guides = {
        "A": [{"x": 200, "y": 400}, {"x": 300, "y": 100}, {"x": 400, "y": 400}],
        "B": [{"x": 200, "y": 100}, {"x": 200, "y": 400}, {"x": 350, "y": 250}, {"x": 200, "y": 400}],
    }
    return {"letter": letter, "strokes": guides.get(letter.upper(), [])}
