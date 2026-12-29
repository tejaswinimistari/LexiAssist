# LexiAssist — Dyslexia-Friendly Learning Support

A learning-support web app for dyslexic learners. It does **not** diagnose
dyslexia — it helps students read and write more comfortably.

## Features

### 📝 Notes Converter (reading support)
- **One reading view for every input.** Type text, upload a document
  (PDF / DOCX / TXT) or upload a handwritten photo — each tab holds only its
  input control, and the converted text always appears in the single reading
  view below. Document text is extracted locally (PyMuPDF for PDF,
  standard-library XML parsing for DOCX); handwritten photos use Gemini vision
  OCR plus the dataset-trained local correction (needs `GEMINI_API_KEY`).
- **Style Customizer (live preview):** font size, weight, letter/word/line
  spacing, text colour and paper colour.
- **Syllable Mode** toggle, **Reading Ruler**, click-any-word read-aloud, and
  full-text read-aloud with **real-time word highlighting** (Web Speech API).
  Each spoken word is highlighted as it is read using a calm BDA-style marker
  (navy background, white text, no movement or scaling); the highlight clears
  when reading finishes or stops.
- **Downloads sit under Voice Settings** (below Play / Pause / Stop):
  - **Save as PDF** exports what the reading view shows: the displayed text
    (including Syllable Mode), paper and text colours, font size, normal or
    bold OpenDyslexic face, letter/word/line spacing and paragraph gaps, with
    automatic A4 pagination. There is no fixed header or hard-coded styling —
    only your text in the style you chose. OpenDyslexic Regular and Bold are
    embedded from local TTFs (`Frontend/fonts/`), so the font travels with the
    PDF and the text stays selectable. Logged-in users also get the PDF saved
    in Conversion History.
  - **Download .txt** exports the displayed reading-view text with paragraph
    breaks (Syllable Mode included). Plain `.txt` files cannot embed fonts, so
    use **Save as PDF** when the document must keep the OpenDyslexic typeface.
- **Conversion History** on Home keeps the latest 5 outputs per logged-in user
  (a 6th permanently deletes the oldest record and its saved PDF, if any).

### 🔍 Identify & Correct Errors (Error Detection)
- Upload a photo of handwriting → shows **what you wrote**, the **corrected text**
  in an easy-reading view, and a gentle **words-to-practise list** (found →
  corrected, with the kind of mistake, e.g. letter reversal)
- Handwriting is read by the pretrained Gemini vision model when a key is set;
  results are verified by the local dataset-trained correction model
  (`Backend/correction_model.py`: a frequency-ordered wordlist dataset →
  synthetic reversal/missing-letter/swap corruptions are learned at startup →
  ranked corrections at inference)
- Corrected text supports **read-aloud with real-time word highlighting**,
  click-a-word read-aloud, and **Syllable Mode**
- **Download Report (.txt)** → a plain-text correction report (what you wrote,
  corrected text, words to practise). There is **no PDF download** on this page.

### ✍️ Writing Practice (training mode)
- Animated stroke-by-stroke letter/word tracing guides (A–Z, a–z) with GSAP,
  letter-by-letter or whole-word granularity, Train mode (guided) and Test mode
  (blank canvas), selected-letter sound, stroke weight & animation speed controls
- Three animation modes (switching updates the current guide immediately):
  - **Reveal** — solid navy stroke draws on along the path.
  - **Ghost** — a faint dashed guide (`26 22` dash) is shown, while a red dot
    travels along each stroke and leaves a faint navy ghost trail. The dot
    follows the true path geometry and hides when the animation finishes.
  - **Glow** — strokes are drawn in a warm golden colour (`#f59e0b`) with a
    pulsing CSS glow (`drop-shadow`) so the stroke appears to shine as it draws.
- **Analyze My Writing** → server scores smoothness, hesitations, speed and
  stroke direction (SQLite); **Heatmap** colours strokes by speed
- **Downloads:** my writing as PNG (`Download My Writing`) and session JSON

### BDA (British Dyslexia Association) styling — applied to every output
OpenDyslexic font, left-aligned text only (never justified), line spacing ≥ 1.5
(default 2.5), generous letter/word spacing, sentence-case headings, cream
(non-glare) paper `#fdfbf7` by default, dark text (`#222222` default, navy
`#000080` for headings) on a light background, **bold** for emphasis (never
underline/italics), and no red/green colour coding for mistakes.

## Tech stack
- **Backend:** Python · FastAPI · Uvicorn · SQLite · PyMuPDF · pyphen · Pillow
- **Frontend:** HTML/CSS/JS · Bootstrap 5 · GSAP · jsPDF 2.5.1 (CDN) · Web Speech API
- **Fonts:** OpenDyslexic Regular & Bold, bundled locally in `Frontend/fonts/`
- Optional: Google Gemini (`google-genai`) for handwritten-note OCR

## Run it (one server serves API + frontend)

```powershell
# from the project root — using the bundled virtualenv
venv\Scripts\activate
python -m uvicorn main:app --app-dir Backend --port 8000
```

Then open **http://127.0.0.1:8000**

Fresh setup instead of the bundled venv:

```powershell
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
python -m uvicorn main:app --app-dir Backend --port 8000
```

## Accounts (optional, self-hosted)
Sign up with name, username, email, country code + mobile number, date of birth,
gender and password. The sign-up form shows a country-code selector and a
numeric mobile field limited to **exactly 10 local digits**; the same rule is
validated on the backend (`COUNTRY_CODES` in `Backend/auth_backend.py`). The
mobile number is stored in display form (`+91 9876543210`) plus a normalized
form (`countrycode + 10 digits`).

**Uniqueness rules:** username, email, mobile number (normalized) and password
must each be unique across accounts. Name, gender and date of birth may repeat.
If a password matches another account's password, the API returns HTTP 409 with
a clear message. The password-reuse check uses a keyed HMAC-SHA256 fingerprint
(`password_fp`, derived from `SECRET_KEY`), never the plaintext; passwords are
stored as PBKDF2-HMAC-SHA256 hashes with a per-user salt.

Login accepts **username, email or mobile number** + password. A full number
with country code (e.g. `+91 9876543210`) or the bare 10-digit number works; if
the same 10-digit number exists under more than one country code, include the
country code. Sessions are HS256-signed HttpOnly cookies with a 7-day expiry;
5 failed logins lock an identifier for 5 minutes. **Forgot password** is
verified with the account's date of birth, rejects password reuse, and
invalidates all old sessions.

Logged-in pages show a face icon next to the user's first name; clicking it
opens a dropdown with **Logout**.

Set a strong `SECRET_KEY` locally (`.env`) and in your hosting provider's
environment (e.g. Render) before any public deployment (see Configuration and
Deploying on Render below; a development fallback is used when it is unset,
which also changes the password fingerprint key).

## Where data is stored
- **SQLite database:** `Backend/lexassist.db`
  - `users` — accounts (hashed passwords, normalized contact fields, uniqueness)
  - `writing_data` — raw writing stroke points
  - `writing_analysis` — writing analysis scores
- **Conversion History:** `Backend/data/history.json` (latest 5 records per user)
- **Exported PDFs saved to history:** `Backend/data/pdfs/`
- Guest tools work without an account; guest results are not saved to Conversion History.

## Configuration
Copy `.env.example` to `.env` in the project root for local development; the
backend loads it automatically for every service (including authentication
secrets at import time). Real environment variables still take precedence.

- `SECRET_KEY` — signs session cookies and keys the password-uniqueness
  fingerprints. Set a long random value before any public deployment, e.g.
  `python -c "import secrets; print(secrets.token_urlsafe(48))"`.
  `AUTH_SECRET` is accepted as an alias; if neither is set, a development
  fallback is used (changing the key resets all logged-in sessions).
- `GEMINI_API_KEY` — needed for the handwritten-photo features: **Identify &
  Correct Errors** and **Notes Converter → Scan Handwriting (Photo)**. Without
  it those requests return HTTP 503 ("Handwriting checking is unavailable
  right now…") and the server log shows a `GEMINI_API_KEY is not set` warning.
  The rest of the app (typed text, PDF/DOCX/TXT upload, writing practice,
  accounts) works without it.

## Deploying on Render

`.env` is git-ignored and is **not** uploaded to GitHub or Render, so a local
`.env` alone is not enough for the live site. On Render, open the Web Service →
**Settings / Environment** and configure:

| Setting | Value |
|---|---|
| Build Command | `pip install -r requirements.txt` |
| Start Command | `uvicorn main:app --app-dir Backend --host 0.0.0.0 --port $PORT` |
| Health Check Path | `/api/health` |

Add these environment variables (exact names, case-sensitive):

- `SECRET_KEY` — a long random value, kept stable across deploys so sessions
  and password-reuse fingerprints stay valid.
- `GEMINI_API_KEY` — paste the key value from your local `.env` (or a Google AI
  Studio key). This enables photo uploads on **Identify & Correct Errors** and
  **Notes Converter → Scan Handwriting (Photo)**. Without it the pages still
  load and every other feature works, but uploading a handwritten photo shows
  "Handwriting checking is unavailable right now. Please try again later, or
  type your text in the Notes Converter."

After saving the environment variables, Render redeploys automatically; wait
until the deploy is **Live**, then hard-refresh the page and upload a photo
again. Never commit `.env` or paste secrets into source files.

Notes for the free tier:
- Render restarts/rebuilds wipe the local filesystem, so accounts, Conversion
  History and saved PDFs created on Render are not permanent and are not shared
  with your laptop's `Backend/lexassist.db` / `Backend/data/`. Attach a Render
  persistent disk or use an external database/storage if you need them to
  persist.
- A service showing "This service has been suspended by its owner" (HTTP 503)
  must be resumed from the Render dashboard before the URL will open.

## Project structure
```
Backend/
  main.py              # app entrypoint: mounts API routers + serves Frontend/
  auth_backend.py      # /api/auth/* signup, login, logout, me, forgot-password, SQLite users table
  notes_backend.py     # /notes/*  syllabify, extract PDF/DOCX/TXT, OCR, save/list PDFs, history
  reversals_backend.py # /reversals/* handwriting error detection + corrections
  correction_model.py  # dataset-trained spelling/reversal correction model
  writing_backend.py   # /writing/* stroke save/analyze/analytics (SQLite)
  lexassist.db         # SQLite database (auto-created, git-ignored)
  data/
    history.json       # Conversion History store (auto-created, git-ignored)
    pdfs/              # exported PDFs saved to history (auto-created, git-ignored)
Frontend/
  index.html           # home + Conversion History (latest 5 outputs)
  about.html
  notes_convertor.html # reading support UI
  reversed_letters.html # identify & correct errors UI (TXT report only)
  writing_practice.html # guided writing with Reveal / Ghost / Glow modes
  login.html · signup.html · forgot-password.html
  favicon.svg
  fonts/               # OpenDyslexic-Regular.ttf · OpenDyslexic-Bold.ttf
  script/
    auth.js            # login state, face-icon account menu + Logout
    notes_converter.js # single reading view, voice + highlight, WYSIWYG PDF export
    reversed_letters.js # error detection view, voice + highlight, TXT report
    writing_logic.js   # stroke path data + GSAP tracing engine (Ghost/Glow/Reveal)
```

## API
| Method | Route | Description |
|---|---|---|
| GET | `/api/health` | Health check |
| POST | `/notes/syllabify` | `{text}` → words + syllables |
| POST | `/notes/extract-document` | Upload `.pdf`/`.docx`/`.txt` → extracted text + syllables |
| POST | `/notes/trocr` | Upload handwriting photo → text (needs Gemini key) |
| POST | `/notes/save-pdf` | Save exported reading-view PDF |
| POST | `/notes/record-conversion` · `/notes/history/attach-pdf` | Add output to Conversion History (max 5 per user) |
| GET | `/notes/history` | Latest 5 conversion outputs for the logged-in user |
| GET | `/notes/get-notes` · `/notes/pdf/{name}` | List / download saved PDFs |
| POST | `/api/auth/signup` | Register (name, username, email, `country_code`, 10-digit `contact`, DOB, gender, password) |
| POST | `/api/auth/login` | Login with username, email or mobile + password |
| POST | `/api/auth/logout` | Logout (clears session cookie) |
| GET | `/api/auth/me` | Current logged-in user (401 for guests) |
| POST | `/api/auth/forgot-password` | Reset password after verifying date of birth |
| POST | `/reversals/detect-errors` | Upload handwriting photo → original + corrected text + mistakes |
| POST | `/writing/save-writing` | Save raw stroke points |
| POST | `/writing/analyze` | Stroke points → smoothness/hesitation/speed feedback |
| GET | `/writing/analytics` | Past analysis results |
| GET | `/writing/guide/{letter}` | Reference stroke guide for a letter |
