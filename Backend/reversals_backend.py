"""Error Detection / Correction routes (learning support, not diagnosis).

Upload a photo of handwriting -> the learner sees:
  1. what they wrote (original text),
  2. the corrected text in an easy-reading view,
  3. a gentle list of the mistakes with corrections.

Handwriting is read by a pretrained vision model (Gemini) when
GEMINI_API_KEY is configured; every result is then verified/improved by the
dataset-trained local correction model (correction_model.py). Without a key
the endpoint returns a clear 503 instead of crashing.
"""
import io
import json
import logging
import os
import re

from dotenv import load_dotenv
from fastapi import APIRouter, File, HTTPException, UploadFile
from PIL import Image

from correction_model import correct_text

load_dotenv()

router = APIRouter(prefix="/reversals", tags=["Error Detection"])
logger = logging.getLogger(__name__)


def _gemini_client():
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        logger.warning(
            "GEMINI_API_KEY is not set; handwriting error detection is unavailable. "
            "Set it in the environment (or Render dashboard) to enable it."
        )
        return None
    from google import genai

    return genai.Client(api_key=key)


PROMPT = """You are helping a dyslexic learner check their handwriting kindly.
Look at the image and answer with ONLY a JSON object (no markdown, no extra text):
{
  "original_text": "the text exactly as written, keeping any mistakes",
  "corrected_text": "the same text with spelling corrected, sentence case preserved",
  "mistakes": [
    {"found": "word as written", "corrected": "correct word",
     "explanation": "short kind sentence, e.g. Letter reversal: 'b' and 'd' are flipped."}
  ]
}
List one entry per mistaken word. If there are no mistakes, mistakes is an empty list.
Never invent text that is not in the image."""


def _parse_gemini_json(text):
    text = (text or "").strip()
    text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.MULTILINE).strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        return None
    try:
        data = json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict) or "original_text" not in data:
        return None
    return data


@router.post("/detect-errors")
async def detect_errors(file: UploadFile = File(...)):
    img_bytes = await file.read()
    if not img_bytes:
        raise HTTPException(status_code=400, detail="Empty image file.")
    if file.content_type and not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="Please upload an image of your handwriting.")
    try:
        image = Image.open(io.BytesIO(img_bytes)).convert("RGB")
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid or corrupted image.")

    client = _gemini_client()
    if client is None:
        raise HTTPException(
            status_code=503,
            detail="Handwriting checking is unavailable right now. Please try again later, "
            "or type your text in the Notes Converter.",
        )

    try:
        response = client.models.generate_content(model="gemini-2.5-flash", contents=[PROMPT, image])
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Handwriting check failed: {e}")

    data = _parse_gemini_json(response.text if response else "")
    if data is None:
        raise HTTPException(status_code=502, detail="The AI could not read this handwriting. Try a clearer photo.")

    original = str(data.get("original_text", "")).strip()
    if not original:
        raise HTTPException(status_code=400, detail="No writing detected in this image. Try a clearer photo.")

    # Verify with the dataset-trained local model: apply any corrections it
    # is confident about that the vision model may have missed.
    local_corrected, local_mistakes = correct_text(original)
    corrected = str(data.get("corrected_text", "")).strip() or local_corrected
    mistakes = [m for m in data.get("mistakes", []) if isinstance(m, dict) and m.get("found")]
    known = {m["found"].lower() for m in mistakes}
    for m in local_mistakes:
        if m["found"].lower() not in known and m["found"].lower() in corrected.lower():
            mistakes.append(m)
    if local_mistakes and not mistakes:
        corrected = local_corrected
        mistakes = local_mistakes

    return {
        "status": "success",
        "original_text": original,
        "corrected_text": corrected,
        "mistakes": [
            {
                "found": str(m.get("found", "")),
                "corrected": str(m.get("corrected", "")),
                "explanation": str(m.get("explanation", "Spelling mistake.")),
            }
            for m in mistakes
        ],
    }
