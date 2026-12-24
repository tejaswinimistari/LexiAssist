document.addEventListener("DOMContentLoaded", () => {
    const input = document.getElementById("hwInput");
    const dropArea = document.getElementById("dropArea");
    const fileName = document.getElementById("fileName");
    const status = document.getElementById("processingStatus");
    const readingText = document.getElementById("readingText");
    const readingArea = document.getElementById("readingArea");
    const ruler = document.getElementById("readingRuler");
    const wordCountDisplay = document.getElementById("wordCount");

    let lastResult = null;
    let paragraphsData = [];
    let rawWords = [];
    let isSyllableMode = false;
    const synth = window.speechSynthesis;

    /* ---------------- Speech state (word-by-word, always highlighted) ----------------
       Every word is its own utterance and the next word is queued when the
       previous finishes, so highlighting stays in sync even on voices that
       never fire onboundary. */
    let speechToken = 0;
    let readQueue = null;        // { token, index } while reading the whole text
    let currentUtterance = null; // keep a reference so Chrome doesn't GC it

    function setStatus(msg) {
        if (status) status.textContent = msg;
    }

    function clearHighlight() {
        document.querySelectorAll(".word.active").forEach(w => w.classList.remove("active"));
    }

    function highlightWord(index) {
        document.querySelectorAll(".word.active").forEach(w => w.classList.remove("active"));
        const el = document.getElementById(`word-${index}`);
        if (!el) return;
        el.classList.add("active");
        if (typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
    }

    function hardCancel() {
        if (!synth) return;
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
        if (!rawWords.length) { setStatus("Upload a handwriting photo first."); return; }
        if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
            setStatus("Read-aloud is not supported in this browser.");
            return;
        }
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

    dropArea?.addEventListener("click", () => input?.click());

    /* ---------- Style engine (same sliders as Notes Converter) ---------- */
    function applyStyles() {
        if (!readingText || !readingArea) return;
        const v = (id, fallback) => document.getElementById(id)?.value ?? fallback;
        readingArea.style.backgroundColor = v("bgColor", "#fdfbf7");
        readingText.style.fontSize = v("fontSize", 24) + "px";
        readingText.style.fontWeight = v("fontWeight", 400);
        readingText.style.letterSpacing = v("letterSpacing", 2) + "px";
        readingText.style.lineHeight = v("lineHeight", 2.2);
        readingText.style.color = v("fontColor", "#1a1a2e");
        document.querySelectorAll(".word").forEach(w => {
            w.style.marginRight = v("wordSpacing", 8) + "px";
        });
    }
    ["fontSize", "fontWeight", "letterSpacing", "lineHeight", "fontColor", "bgColor", "wordSpacing"]
        .forEach(id => document.getElementById(id)?.addEventListener("input", applyStyles));

    /* ---------- Reading render (paragraphs + clickable words) ---------- */
    function renderReading() {
        if (!readingText) return;
        cancelSpeech();
        readingText.innerHTML = "";
        if (wordCountDisplay) wordCountDisplay.textContent = `Words: ${rawWords.length}`;
        if (!rawWords.length) {
            readingText.textContent = "Your corrected text will appear here...";
            return;
        }
        let index = 0;
        paragraphsData.forEach(para => {
            const paraEl = document.createElement("div");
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

    window.toggleSyllables = function () {
        isSyllableMode = !isSyllableMode;
        const toggleSwitch = document.getElementById("syllableToggle");
        if (toggleSwitch) toggleSwitch.checked = isSyllableMode;
        renderReading();
    };
    document.getElementById("syllableToggle")?.addEventListener("change", window.toggleSyllables);

    /* ---------- Reading ruler ---------- */
    document.getElementById("rulerToggle")?.addEventListener("change", (e) => {
        if (ruler) ruler.style.display = e.target.checked ? "block" : "none";
    });
    window.addEventListener("mousemove", (e) => {
        if (ruler && ruler.style.display === "block") ruler.style.top = (e.clientY - 25) + "px";
    });

    /* ---------- Upload + report ---------- */
    input?.addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (fileName) fileName.textContent = `📄 ${file.name}`;
        if (status) status.textContent = "Reading your handwriting…";
        document.getElementById("reportSection")?.classList.add("hidden");

        const formData = new FormData();
        formData.append("file", file);

        try {
            const res = await fetch("/reversals/detect-errors", { method: "POST", body: formData });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.status !== "success") {
                throw new Error(data.detail || "Something went wrong. Please try again.");
            }
            lastResult = data;
            await renderReport(data);
            // Keep this output in Conversion History (latest 5, server-side)
            // for logged-in users; guests can still check handwriting freely.
            Promise.resolve(window.lexiAuthReady).then((user) => {
                if (!user) return;
                fetch("/notes/record-conversion", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ source: "error-check", text: data.corrected_text || data.original_text || "" }),
                }).catch(() => {});
            });
            if (status) status.textContent = "Done — your corrected text is below. Use the style and voice controls to read it your way.";
        } catch (err) {
            console.error(err);
            if (status) status.textContent = err.message;
        }
    });

    async function renderReport(data) {
        const originalEl = document.getElementById("originalText");
        if (originalEl) originalEl.textContent = data.original_text || "—";

        // Syllable-split the corrected text via the same API the Notes
        // Converter uses, so Syllable Mode works here too.
        const corrected = data.corrected_text || "";
        try {
            const res = await fetch("/notes/syllabify", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text: corrected }),
            });
            const syl = await res.json();
            paragraphsData = syl.paragraphs && syl.paragraphs.length
                ? syl.paragraphs
                : [{ text: corrected, words: corrected.split(/\s+/).filter(Boolean), syllables: corrected.split(/\s+/).filter(Boolean) }];
            rawWords = syl.words || paragraphsData.flatMap(p => p.words);
        } catch (err) {
            paragraphsData = [{ text: corrected, words: corrected.split(/\s+/).filter(Boolean), syllables: corrected.split(/\s+/).filter(Boolean) }];
            rawWords = paragraphsData[0].words;
        }
        renderReading();

        const mistakesEl = document.getElementById("mistakesList");
        if (mistakesEl) {
            mistakesEl.innerHTML = "";
            const mistakes = data.mistakes || [];
            if (!mistakes.length) {
                const p = document.createElement("p");
                p.className = "mb-0";
                p.textContent = "No mistakes found. Well done!";
                mistakesEl.appendChild(p);
            } else {
                mistakes.forEach((m) => {
                    const item = document.createElement("div");
                    item.className = "mistake-item";
                    const found = document.createElement("strong");
                    found.textContent = `“${m.found}”`;
                    const fixed = document.createElement("strong");
                    fixed.textContent = `“${m.corrected}”`;
                    item.append(found, document.createTextNode(" should be "), fixed,
                        document.createTextNode(`. ${m.explanation || ""}`));
                    mistakesEl.appendChild(item);
                });
            }
        }
        document.getElementById("reportSection")?.classList.remove("hidden");
    }

    /* ---------- Downloads (text report only; PDF removed from this page) ---------- */
    function reportLines() {
        const lines = [
            "LexiAssist — Handwriting Correction Report",
            "",
            "What you wrote:",
            lastResult.original_text || "",
            "",
            "Corrected text:",
            lastResult.corrected_text || "",
            "",
            "Words to practise:",
        ];
        (lastResult.mistakes || []).forEach((m) => {
            lines.push(`- "${m.found}" should be "${m.corrected}". ${m.explanation || ""}`.trim());
        });
        if (!(lastResult.mistakes || []).length) lines.push("- No mistakes found. Well done!");
        return lines;
    }

    window.downloadReportTXT = function () {
        if (!lastResult) return;
        const blob = new Blob([reportLines().join("\n")], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "lexassist-correction-report.txt";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    };

    applyStyles();
});
