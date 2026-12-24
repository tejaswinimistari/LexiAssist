document.addEventListener("DOMContentLoaded", () => {
    const textarea = document.getElementById("textInput");
    const readingText = document.getElementById("readingText");
    const readingArea = document.getElementById("readingArea");
    const ruler = document.getElementById("readingRuler");
    const wordCountDisplay = document.getElementById("wordCount");
    const statusDisplay = document.getElementById("processingStatus");
    const hwInput = document.getElementById("hwInput");
    const pdfInput = document.getElementById("pdfInput");

    let rawWords = [];
    let syllablesList = [];
    let paragraphsData = []; // [{text, words, syllables}] — one Enter = one paragraph
    let isSyllableMode = false;
    let currentSource = "text"; // text | document | handwriting
    let currentRecordId = null;
    let recordedHash = "";
    const synth = window.speechSynthesis;

    /* ---------------- Speech state (word-by-word, always highlighted) ----------------
       Each word is spoken as its own utterance and the next word is queued when
       the previous one ends. This works even on voices/browsers that never fire
       SpeechSynthesisUtterance.onboundary (the old reason highlighting failed). */
    let speechToken = 0;
    let readQueue = null;        // { token, index } while reading the whole text
    let currentUtterance = null; // keep a reference so Chrome doesn't GC it

    function setStatus(msg) {
        if (statusDisplay) statusDisplay.textContent = msg;
    }

    function currentText() {
        return paragraphsData.map(p => p.words.join(" ")).join("\n");
    }

    // Text exactly as it is shown in the reading view (follows Syllable Mode).
    function displayedParagraphs() {
        return paragraphsData.map(p => (isSyllableMode ? p.syllables : p.words).join(" "));
    }

    function displayedText() {
        return displayedParagraphs().join("\n");
    }

    function clearHighlight() {
        document.querySelectorAll(".word.active").forEach(w => w.classList.remove("active"));
    }

    function highlightWord(index) {
        document.querySelectorAll(".word.active").forEach(w => w.classList.remove("active"));
        const el = document.getElementById(`word-${index}`);
        if (!el) return;
        el.classList.add("active");
        // Scroll only as much as needed so the highlighted word stays visible;
        // text never jumps around on screen (BDA-friendly).
        if (typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
    }

    function hardCancel() {
        if (!synth) return;
        // If speech is paused, resume before cancelling so the new speech is
        // not left stuck in a paused state on Chrome/Edge.
        try { if (synth.paused) synth.resume(); } catch (e) { /* ignore */ }
        try { synth.cancel(); } catch (e) { /* ignore */ }
    }

    function cancelSpeech() {
        speechToken++;
        readQueue = null;
        currentUtterance = null;
        hardCancel();
        clearHighlight();
    }

    function isFatalSpeechError(err) {
        return ["synthesis-failed", "language-unavailable", "voice-unavailable", "not-allowed", "audio-hardware"].includes(err);
    }

    function makeUtterance(text) {
        const utt = new SpeechSynthesisUtterance(text);
        utt.rate = parseFloat(document.getElementById("voiceRate")?.value || "1");
        utt.pitch = parseFloat(document.getElementById("voicePitch")?.value || "1");
        return utt;
    }

    function speakNextWord(token) {
        if (token !== speechToken || !readQueue) return;
        const index = readQueue.index;
        if (index >= rawWords.length) {
            readQueue = null;
            currentUtterance = null;
            clearHighlight();
            setStatus("Finished reading. Press ▶ to read again.");
            return;
        }
        highlightWord(index);
        const utt = makeUtterance(rawWords[index]);
        let finished = false;
        const next = () => {
            if (finished || token !== speechToken || !readQueue) return;
            finished = true;
            readQueue.index++;
            speakNextWord(token);
        };
        utt.onend = next;
        utt.onerror = (e) => {
            if (token !== speechToken) return;
            const err = e && e.error;
            if (err === "interrupted" || err === "canceled") return;
            if (isFatalSpeechError(err)) {
                readQueue = null;
                clearHighlight();
                setStatus("Voice is not available in this browser right now.");
                return;
            }
            next();
        };
        currentUtterance = utt;
        synth.speak(utt);
    }

    window.startReading = function () {
        if (!rawWords.length) { setStatus("Add some text first."); return; }
        if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
            setStatus("Read-aloud is not supported in this browser.");
            return;
        }
        // If reading is paused, Play resumes from the same word.
        if (readQueue && synth.paused) {
            synth.resume();
            setStatus("Reading aloud… press ⏸ to pause.");
            return;
        }
        speechToken++;
        const token = speechToken;
        readQueue = { token, index: 0 };
        currentUtterance = null;
        hardCancel();
        clearHighlight();
        setStatus("Reading aloud… click a word to hear just that word.");
        // Small delay after cancel() keeps Safari/Chrome from dropping the first word.
        setTimeout(() => { if (token === speechToken) speakNextWord(token); }, 40);
    };

    window.pauseReading = function () {
        if (!synth) return;
        if (synth.speaking && !synth.paused) {
            synth.pause();
            setStatus("Paused — press ▶ to continue.");
        } else if (synth.paused) {
            synth.resume();
            setStatus("Reading aloud… press ⏸ to pause.");
        }
    };

    window.stopReading = function () {
        cancelSpeech();
        setStatus("Stopped.");
    };

    function playSingleWord(index) {
        const word = rawWords[index];
        if (!word) return;
        if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
            setStatus("Read-aloud is not supported in this browser.");
            return;
        }
        speechToken++;
        const token = speechToken;
        readQueue = null;
        hardCancel();
        clearHighlight();
        highlightWord(index);
        setStatus(`Reading the word: ${word}`);
        const utt = makeUtterance(word);
        const finish = () => {
            if (token !== speechToken) return;
            clearHighlight();
            currentUtterance = null;
            setStatus("Click any word to hear it, or press ▶ to read all.");
        };
        utt.onend = finish;
        utt.onerror = (e) => {
            if (token !== speechToken) return;
            const err = e && e.error;
            if (err === "interrupted" || err === "canceled") return;
            if (isFatalSpeechError(err)) {
                clearHighlight();
                setStatus("Voice is not available in this browser right now.");
                return;
            }
            finish();
        };
        currentUtterance = utt;
        setTimeout(() => { if (token === speechToken) synth.speak(utt); }, 30);
    }

    /* ---------------- Style engine ---------------- */
    function applyStyles() {
        if (!readingText || !readingArea) return;
        const v = (id, fallback) => document.getElementById(id)?.value ?? fallback;
        readingArea.style.backgroundColor = v("bgColor", "#fdfbf7");
        readingText.style.fontSize = v("fontSize", 24) + "px";
        readingText.style.fontWeight = v("fontWeight", 400);
        readingText.style.letterSpacing = v("letterSpacing", 2) + "px";
        readingText.style.lineHeight = v("lineHeight", 1.8);
        readingText.style.color = v("fontColor", "#222222");
        document.querySelectorAll(".word").forEach(w => {
            w.style.marginRight = v("wordSpacing", 8) + "px";
        });
    }
    ["fontSize", "fontWeight", "letterSpacing", "lineHeight", "fontColor", "bgColor", "wordSpacing"]
        .forEach(id => document.getElementById(id)?.addEventListener("input", applyStyles));

    /* ---------------- Rendering (paragraph-preserving) ---------------- */
    function renderWords() {
        if (!readingText) return;
        cancelSpeech();
        readingText.innerHTML = "";
        if (wordCountDisplay) wordCountDisplay.textContent = `Words: ${rawWords.length}`;
        if (!rawWords.length) {
            readingText.textContent = "Your converted text will appear here...";
            return;
        }
        let index = 0;
        paragraphsData.forEach((para, paraIdx) => {
            const paraEl = document.createElement("div");
            paraEl.className = "reading-para";
            paraEl.style.marginBottom = "0.9em";
            const displayWords = isSyllableMode ? para.syllables : para.words;
            displayWords.forEach(word => {
                const span = document.createElement("span");
                span.className = "word";
                span.id = `word-${index}`;
                span.textContent = word;
                const wordIndex = index;
                span.addEventListener("click", () => playSingleWord(wordIndex));
                paraEl.appendChild(span);
                paraEl.appendChild(document.createTextNode(" "));
                index++;
            });
            readingText.appendChild(paraEl);
        });
        applyStyles();
    }

    function renderCurrent() {
        renderWords();
    }

    window.toggleSyllables = function () {
        isSyllableMode = !isSyllableMode;
        const toggleSwitch = document.getElementById("syllableToggle");
        if (toggleSwitch) toggleSwitch.checked = isSyllableMode;
        renderCurrent();
    };
    document.getElementById("syllableToggle")?.addEventListener("change", window.toggleSyllables);

    /* ---------------- API calls (same origin; server serves this page) ---------------- */
    async function postJSON(url, body) {
        const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || `Server error ${res.status}`);
        return data;
    }

    function applyResult(data, options = {}) {
        rawWords = data.words || [];
        syllablesList = data.syllables || [];
        paragraphsData = (data.paragraphs && data.paragraphs.length)
            ? data.paragraphs
            : (rawWords.length ? [{ text: rawWords.join(" "), words: rawWords, syllables: syllablesList }] : []);
        // Typed text: NEVER rewrite the textarea — that resets the cursor and
        // eats the Enter the user just pressed. Only file uploads fill it.
        if (options.setTextarea && textarea && data.extracted_text) {
            textarea.value = data.extracted_text;
        }
        if (options.source) currentSource = options.source;
        renderCurrent();
    }

    function textHash() {
        const t = currentText();
        let h = 0;
        for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
        return String(h) + ":" + t.length;
    }

    // Save this conversion into Conversion History (latest 5 kept server-side).
    async function ensureRecord() {
        const text = currentText();
        if (!text.trim()) return null;
        if (currentRecordId && recordedHash === textHash()) return currentRecordId;
        // Guests can use every tool; Conversion History needs a login. Checking
        // the shared auth state here avoids needless 401 requests.
        const user = window.lexiAuthReady ? await window.lexiAuthReady : window.lexiAuthUser;
        if (!user) return null;
        try {
            const data = await postJSON("/notes/record-conversion", { source: currentSource, text });
            currentRecordId = data.record.id;
            recordedHash = textHash();
            return currentRecordId;
        } catch (err) {
            console.warn("History record failed:", err);
            return null;
        }
    }

    // Typed text -> syllabify (debounced). The textarea is never rewritten,
    // so the caret stays exactly where the learner is typing.
    let debounce = null;
    textarea?.addEventListener("input", () => {
        clearTimeout(debounce);
        debounce = setTimeout(async () => {
            const text = textarea.value;
            if (!text.trim()) {
                rawWords = []; syllablesList = []; paragraphsData = [];
                currentRecordId = null; recordedHash = "";
                renderCurrent();
                return;
            }
            setStatus("Converting…");
            try {
                applyResult(await postJSON("/notes/syllabify", { text }), { setTextarea: false, source: "text" });
                setStatus("Done");
            } catch (err) {
                console.error(err);
                paragraphsData = text.split("\n").filter(l => l.trim()).map(l => ({
                    text: l.trim(),
                    words: l.trim().split(/\s+/),
                    syllables: l.trim().split(/\s+/),
                }));
                rawWords = paragraphsData.flatMap(p => p.words);
                syllablesList = rawWords;
                renderCurrent();
                setStatus("Basic view — could not reach the server.");
            }
        }, 500);
    });

    // Convert an uploaded document / handwriting photo. There is only ONE
    // converted view (the reading view below the tabs); the tab itself only
    // holds the upload control.
    async function handleFileUpload(file, endpoint, labelId, source) {
        if (!file) return;
        const label = document.getElementById(labelId);
        if (label) label.textContent = `📄 ${file.name}`;
        setStatus("Processing…");
        const formData = new FormData();
        formData.append("file", file);
        try {
            const res = await fetch(endpoint, { method: "POST", body: formData });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.status !== "success") {
                throw new Error(data.detail || data.message || `Server error ${res.status}`);
            }
            applyResult(data, { setTextarea: true, source });
            if (textarea) textarea.value = data.extracted_text || "";
            currentRecordId = null; recordedHash = "";
            await ensureRecord();
            setStatus("Done — your converted text is ready in the reading view below. Customize it, then download from the Voice Settings panel.");
            // Stay on the current tab (Document / Handwritten); the single
            // reading view below shows the converted text.
        } catch (err) {
            console.error(err);
            setStatus(err.message);
        }
    }
    pdfInput?.addEventListener("change", e => {
        const file = e.target.files[0];
        if (file) handleFileUpload(file, "/notes/extract-document", "fileName", "document");
        e.target.value = "";
    });
    hwInput?.addEventListener("change", e => {
        const file = e.target.files[0];
        if (file) handleFileUpload(file, "/notes/trocr", "hwFileName", "handwriting");
        e.target.value = "";
    });

    window.showInput = function (sectionId, btn) {
        document.querySelectorAll("section").forEach(s => s.classList.add("hidden"));
        document.getElementById(sectionId)?.classList.remove("hidden");
        document.querySelectorAll(".nav-tabs .nav-link").forEach(nav => nav.classList.remove("active"));
        if (btn) btn.classList.add("active");
    };

    /* ---------------- PDF export (jsPDF + embedded OpenDyslexic font) ----------------
       OpenDyslexic Regular/Bold TTF files live in Frontend/fonts/ and are
       embedded into every generated PDF, so the downloaded document keeps the
       dyslexic-friendly font on every device/PDF viewer. */
    const PDF_FONT_FAMILY = "OpenDyslexic";
    let pdfFontsPromise = null;

    function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        let binary = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    }

    async function fetchFontBase64(url) {
        const res = await fetch(url, { cache: "force-cache" });
        if (!res.ok) throw new Error(`Font request failed (${res.status})`);
        return arrayBufferToBase64(await res.arrayBuffer());
    }

    function loadPdfFonts() {
        if (!pdfFontsPromise) {
            pdfFontsPromise = Promise.all([
                fetchFontBase64("fonts/OpenDyslexic-Regular.ttf"),
                fetchFontBase64("fonts/OpenDyslexic-Bold.ttf"),
            ]).then(([regular, bold]) => ({ regular, bold }))
              .catch((err) => { pdfFontsPromise = null; throw err; });
        }
        return pdfFontsPromise;
    }

    function registerPdfFonts(doc, fonts) {
        doc.addFileToVFS("OpenDyslexic-Regular.ttf", fonts.regular);
        doc.addFont("OpenDyslexic-Regular.ttf", PDF_FONT_FAMILY, "normal");
        doc.addFileToVFS("OpenDyslexic-Bold.ttf", fonts.bold);
        doc.addFont("OpenDyslexic-Bold.ttf", PDF_FONT_FAMILY, "bold");
    }

    function hexToRgb(hex, fallback) {
        const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
        if (!match) return fallback;
        const value = parseInt(match[1], 16);
        return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
    }

    // Text-based A4 PDF that mirrors the customized reading view: same paper
    // and text colours, font size, weight (normal/bold face), letter spacing,
    // word spacing, line spacing, paragraph gaps and Syllable Mode text.
    // OpenDyslexic Regular/Bold are embedded so the font survives everywhere.
    async function buildPdfBlob() {
        const JsPDF = window.jspdf && window.jspdf.jsPDF;
        if (!JsPDF) return null;

        let fonts = null;
        try {
            fonts = await loadPdfFonts();
        } catch (err) {
            console.warn("OpenDyslexic font could not be loaded for the PDF:", err);
        }

        const doc = new JsPDF({ unit: "mm", format: "a4" });
        const family = fonts ? PDF_FONT_FAMILY : "helvetica";
        if (fonts) registerPdfFonts(doc, fonts);

        // Read the exact same controls that style the reading view.
        const styleValue = (id, fallback) => document.getElementById(id)?.value ?? fallback;
        const fontPx = parseFloat(styleValue("fontSize", 24));
        const letterPx = parseFloat(styleValue("letterSpacing", 2));
        const wordPx = parseFloat(styleValue("wordSpacing", 8));
        const lineHeight = parseFloat(styleValue("lineHeight", 2.5));
        const weight = parseInt(styleValue("fontWeight", 400), 10);
        const textRgb = hexToRgb(styleValue("fontColor", "#222222"), [34, 34, 34]);
        const bgRgb = hexToRgb(styleValue("bgColor", "#fdfbf7"), [253, 251, 247]);

        const fontStyle = weight >= 600 ? "bold" : "normal";
        const pageW = 210, pageH = 297, margin = 20, maxW = pageW - margin * 2;
        // Screen pixels -> points (1px = 0.75pt) -> millimetres (1pt = 0.3528mm).
        const bodySize = Math.max(8, Math.min(48, fontPx * 0.75));
        const bodySizeMm = bodySize * 0.352778;
        const charSpaceMm = Math.max(0, letterPx) * 0.75 * 0.352778;
        const wordSpaceMm = Math.max(0, wordPx) * 0.75 * 0.352778;
        const lineStepMm = bodySizeMm * Math.max(1, lineHeight);
        const paraGapMm = bodySizeMm * 0.9; // mirrors .reading-para margin-bottom: 0.9em

        const paintBg = () => {
            doc.setFillColor(bgRgb[0], bgRgb[1], bgRgb[2]);
            doc.rect(0, 0, pageW, pageH, "F");
        };
        const applyTextState = () => {
            doc.setFont(family, fontStyle);
            doc.setFontSize(bodySize);
            doc.setTextColor(textRgb[0], textRgb[1], textRgb[2]);
            doc.setCharSpace(charSpaceMm);
        };

        // Measure at zero character spacing (jsPDF's getTextWidth mixes units
        // when setCharSpace is active), then add spacing manually.
        doc.setCharSpace(0);
        doc.setFont(family, fontStyle);
        doc.setFontSize(bodySize);
        const spaceWidth = doc.getTextWidth(" ");
        const gapWidth = spaceWidth + charSpaceMm + wordSpaceMm;
        // Use the same display tokens as the reading view: every .word span is
        // an unbreakable unit, so a syllable like "Read - ing" stays together
        // and lines wrap exactly like the preview.
        const paragraphs = paragraphsData.length
            ? paragraphsData.map(p => (isSyllableMode ? (p.syllables || p.words) : p.words))
            : (rawWords.length ? [rawWords] : []);

        // Wrap each paragraph with the real OpenDyslexic glyph widths plus the
        // configured letter/word spacing so no line runs outside the margins.
        const layoutParagraphs = paragraphs.map((tokens) => {
            const words = (tokens || []).map(token => String(token ?? "")).filter(Boolean);
            if (!words.length) return [];
            const advance = (word) => doc.getTextWidth(word) + charSpaceMm * word.length;
            const lines = [];
            let line = { words: [], widths: [], width: 0 };
            words.forEach((word) => {
                const w = advance(word);
                const nextWidth = line.words.length ? line.width + gapWidth + w : w;
                if (line.words.length && nextWidth > maxW) {
                    lines.push(line);
                    line = { words: [word], widths: [w], width: w };
                } else {
                    line.words.push(word);
                    line.widths.push(w);
                    line.width = nextWidth;
                }
            });
            if (line.words.length) lines.push(line);
            return lines;
        });

        const firstBaseline = () => margin + bodySizeMm * 0.8;
        // Keep descenders inside the 20 mm bottom margin as well.
        const bottomLimit = pageH - margin - bodySizeMm * 0.25;
        let y = firstBaseline();
        paintBg();
        applyTextState();
        const newPage = () => {
            doc.addPage();
            paintBg();
            applyTextState();
            y = firstBaseline();
        };

        layoutParagraphs.forEach((lines) => {
            if (!lines.length) { y += paraGapMm; return; }
            lines.forEach((line) => {
                if (y > bottomLimit) newPage();
                let x = margin;
                line.words.forEach((word, i) => {
                    doc.text(word, x, y);
                    x += line.widths[i] + gapWidth;
                });
                y += lineStepMm;
            });
            y += paraGapMm;
        });

        doc.setCharSpace(0);
        return doc.output("blob");
    }

    window.exportToPDF = async function () {
        if (!rawWords.length) { setStatus("Add some text first, then save."); return; }
        const JsPDF = window.jspdf && window.jspdf.jsPDF;
        if (!JsPDF) {
            setStatus("PDF library failed to load — check your internet connection and try again.");
            return;
        }
        setStatus("Generating PDF from the customized reading view…");
        const count = (parseInt(localStorage.getItem("pdfCount") || "0", 10) || 0) + 1;
        localStorage.setItem("pdfCount", count);
        const fileName = `exportPDF_${count}.pdf`;
        try {
            const pdfBlob = await buildPdfBlob();
            if (!pdfBlob) { setStatus("PDF could not be created. Please try again."); return; }
            // Download the PDF for the user.
            const url = URL.createObjectURL(pdfBlob);
            const a = document.createElement("a");
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            // Save a copy to the logged-in user's Conversion History.
            const recordId = await ensureRecord();
            if (recordId) {
                const formData = new FormData();
                formData.append("file", pdfBlob, fileName);
                const res = await fetch("/notes/save-pdf", { method: "POST", body: formData });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.status === "success") {
                    await postJSON("/notes/history/attach-pdf", { record_id: recordId, filename: fileName }).catch(() => {});
                    setStatus(`Downloaded ${fileName} (OpenDyslexic font) — also saved in Conversion History on the Home page.`);
                } else {
                    setStatus(`Downloaded ${fileName} (OpenDyslexic font).`);
                }
            } else {
                setStatus(`Downloaded ${fileName} (OpenDyslexic font). Login to keep it in Conversion History.`);
            }
        } catch (err) {
            console.error(err);
            setStatus("Could not create the PDF. The .txt download still works.");
        }
    };

    // Plain-text download of exactly what the reading view shows right now
    // (paragraphs/Enters and Syllable Mode included; .txt cannot carry fonts).
    window.downloadText = async function () {
        if (!rawWords.length) { setStatus("Add some text first, then download."); return; }
        const text = displayedText();
        const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "lexassist-text.txt";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        const recordId = await ensureRecord();
        setStatus(recordId
            ? "Downloaded lexassist-text.txt — saved in Conversion History."
            : "Downloaded lexassist-text.txt. Login to keep it in Conversion History.");
    };

    /* ---------------- Reading ruler ---------------- */
    document.getElementById("rulerToggle")?.addEventListener("change", (e) => {
        if (ruler) ruler.style.display = e.target.checked ? "block" : "none";
    });
    window.addEventListener("mousemove", (e) => {
        if (ruler && ruler.style.display === "block") ruler.style.top = (e.clientY - 25) + "px";
    });

    applyStyles();
});
