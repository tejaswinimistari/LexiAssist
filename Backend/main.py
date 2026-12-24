"""LexiAssist — learning-support app (single entrypoint).

Run from the project root:
    venv\\Scripts\\activate
    python -m uvicorn main:app --app-dir Backend --port 8000

The same server serves the API (/notes, /writing, /api/health) and the
static frontend in ../Frontend, so there is exactly one URL to open.
"""
import os
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from auth_backend import router as auth_router
from notes_backend import router as notes_router
from reversals_backend import router as reversals_router
from writing_backend import router as writing_router

app = FastAPI(
    title="LexiAssist — Learning Support API",
    description="Dyslexia-friendly reading support (notes converter) and guided writing practice.",
    version="2.0.0",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # local dev; tighten before any public deployment
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router)
app.include_router(notes_router)
app.include_router(reversals_router)
app.include_router(writing_router)


@app.get("/api/health", tags=["Root"])
async def health():
    return {
        "status": "online",
        "service": "LexiAssist Learning Support",
        "tools": ["notes-converter", "error-detection", "writing-practice"],
    }


FRONTEND_DIR = Path(__file__).resolve().parent.parent / "Frontend"
if FRONTEND_DIR.is_dir():
    # Mounted last so API routes above always win.
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")

if __name__ == "__main__":
    uvicorn.run("main:app", host="127.0.0.1", port=int(os.getenv("PORT", "8000")), reload=True)
