import React, { useState, useRef } from "react";

// ============================================================================
//  Meeting Notes -> Action Items Converter
//  AI Applications for Business - Group Project
//
//  Pipeline:
//   1. Input: paste text OR upload a PDF (parsed in-browser via pdf.js)
//   2. Analyze: server-side AI call (/api/extract) -> structured JSON
//      Fallback: rule-based parser (runs in-browser if AI unavailable)
//   3. Split into: Action Items (per owner), Key Decisions, Open Questions
//   4. Edit inline, check off, export to PDF
// ============================================================================

const SAMPLE_NOTES = `Weekly Team Sync

Sarah walked through last quarter's results. Conversion on the landing page is down and we think the hero section is too cluttered. Decided to simplify the hero to a single headline and one call-to-action.

David will redesign the landing page hero by Thursday and share a draft in the channel for review.

Anna raised that the new onboarding flow has high drop-off on step 3. Still not sure if it's a copy problem or a UX problem - need to look at the session recordings before deciding.

We agreed to pause the paid social campaign for now since the cost per signup is too high.

Action: Anna to pull the funnel data segmented by traffic source and send to David by end of week.

Open question: do we need a separate pricing page for enterprise customers, or can we reuse the existing one?

Sarah will schedule the customer interview with the top three accounts for early next week. High priority - they asked twice already.

David also needs to update the weekly metrics dashboard before Friday's review.`;

// ---------------------------------------------------------------------------
//  PRIMARY ENGINE - server-proxied AI call
// ---------------------------------------------------------------------------
async function extractWithAI(notes) {
  const response = await fetch("/api/extract", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "AI request failed: " + response.status);
  }
  const parsed = await response.json();
  return normalize(parsed);
}

function normalize(parsed) {
  return {
    actionItems: (parsed.actionItems || []).map((a) => ({
      task: a.task || "",
      owner: (a.owner && a.owner.trim()) || "Unassigned",
      dueDate: a.dueDate || "",
      priority: ["High", "Medium", "Low"].includes(a.priority) ? a.priority : "Medium",
      source: a.source || "",
      done: false,
    })),
    decisions: (parsed.decisions || []).filter(Boolean),
    openQuestions: (parsed.openQuestions || []).filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
//  FALLBACK ENGINE - rule-based parser (no network needed)
//  Each sentence is scored against all three categories; the strongest
//  match wins, so a single sentence is never double-counted.
// ---------------------------------------------------------------------------
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DATE_CUES = [
  ...WEEKDAYS,
  "today", "tomorrow", "tonight",
  "end of week", "eow", "next week", "this week",
  "end of month", "eom", "next month",
  "end of quarter", "eoq",
];
const ACTION_VERBS = [
  "will", "to", "needs to", "need to", "should", "must",
  "is going to", "going to", "let's", "let us", "responsible for",
  "owns", "to own", "to drive", "to lead", "to follow up", "to send",
  "to share", "to update", "to rewrite", "to pull", "to book",
  "to schedule", "to review", "to draft", "to prepare", "to investigate",
];
const ACTION_PREFIX = /^(action|todo|to[- ]do|task|next step)\s*[:\-]\s*/i;
const QUESTION_PREFIX = /^(open question|question|tbd|q)\s*[:\-]\s*/i;
const DECISION_PREFIX = /^(decision|conclusion|outcome|agreed)\s*[:\-]\s*/i;
const DECISION_CUES = [
  "decided to", "we decided", "decided that", "agreed to", "we agreed",
  "agreed that", "we'll go with", "going with", "settled on", "chose to",
  "conclusion is", "the team decided", "we will go with",
];
const QUESTION_CUES = [
  "unclear", "not sure", "tbd", "to be decided", "need to decide",
  "still need to figure out", "still figuring out", "open item",
];

function splitSentences(text) {
  // Split on sentence boundaries OR newlines (meeting notes often use bullet/line breaks).
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/^[-*•●\s]+/, "").trim())
    .filter((s) => s.length > 0);
}

function detectOwner(sentence) {
  // Pattern 1: "Name will/needs/to..." at the start.
  let m = sentence.match(/^([A-Z][a-zA-Z]+)(?:\s+(?:and|&)\s+[A-Z][a-zA-Z]+)?\s+(?:will|to|should|needs?|is going|also|owns|drives|leads)/);
  if (m) return m[1];
  // Pattern 2: "Action: Name to..." style.
  m = sentence.match(/(?:^|\s)([A-Z][a-zA-Z]+)\s+to\s+(?:pull|send|share|update|book|schedule|draft|prepare|review|follow|own|drive|lead|rewrite|investigate)/);
  if (m) return m[1];
  // Pattern 3: any capitalized name token (skip sentence-start common words).
  const skip = new Set(["The", "We", "I", "It", "This", "That", "There", "Open", "Action", "Decision", "Question", "Task"]);
  const tokens = sentence.match(/\b[A-Z][a-z]{2,}\b/g) || [];
  for (const t of tokens) if (!skip.has(t)) return t;
  return "Unassigned";
}

function detectDueDate(sentence) {
  const lower = sentence.toLowerCase();
  // Multi-word cues first (longest match wins).
  const sorted = [...DATE_CUES].sort((a, b) => b.length - a.length);
  for (const cue of sorted) {
    const idx = lower.indexOf(cue);
    if (idx === -1) continue;
    // Look back for "by " or "before " to anchor the phrase.
    const before = lower.slice(Math.max(0, idx - 8), idx);
    const prefix = /\b(by|before|on|until)\s$/.test(before) ? "" : "";
    const phrase = sentence.slice(idx, idx + cue.length);
    return prefix + phrase.charAt(0).toUpperCase() + phrase.slice(1);
  }
  // Numeric date forms: "May 25", "5/25", "25.05.", "2026-05-25"
  const dateMatch = sentence.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[\/.]\d{1,2}(?:[\/.]\d{2,4})?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2})\b/);
  if (dateMatch) return dateMatch[0];
  return "";
}

function detectPriority(sentence) {
  const lower = sentence.toLowerCase();
  if (/(high priority|urgent|asap|critical|asked twice|blocker|p0|p1)/.test(lower)) return "High";
  if (/(low priority|whenever|no rush|eventually|nice to have|p3)/.test(lower)) return "Low";
  return "Medium";
}

// Score how strongly a sentence looks like an action item / decision / question.
function classify(sentence) {
  const lower = sentence.toLowerCase().trim();
  let action = 0, decision = 0, question = 0;

  // Explicit prefixes are strongest signals.
  if (ACTION_PREFIX.test(sentence)) action += 10;
  if (DECISION_PREFIX.test(sentence)) decision += 10;
  if (QUESTION_PREFIX.test(sentence)) question += 10;

  // Question: ends with "?" or has interrogative cues.
  if (lower.endsWith("?")) question += 6;
  if (/\b(do we|should we|can we|are we|will we|how do|how should|what about|what if)\b/.test(lower)) question += 4;
  for (const cue of QUESTION_CUES) if (lower.includes(cue)) question += 2;

  // Decision cues.
  for (const cue of DECISION_CUES) if (lower.includes(cue)) decision += 4;

  // Action: a person + future-tense verb, or imperative "to X" form.
  if (/^[A-Z][a-zA-Z]+\s+(will|to|needs?|should|must|is going to|owns|drives|leads)/.test(sentence)) action += 5;
  for (const v of ACTION_VERBS) {
    if (lower.includes(" " + v + " ") || lower.startsWith(v + " ")) { action += 1; break; }
  }
  // "by <date>" implies an action with a deadline.
  if (/\bby\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|end of|next |this )/i.test(sentence)) action += 3;

  return { action, decision, question };
}

function cleanTaskText(sentence) {
  return sentence
    .replace(ACTION_PREFIX, "")
    .replace(/^(also,?\s+)/i, "")
    .trim();
}

function extractWithRules(notes) {
  const sentences = splitSentences(notes);
  const actionItems = [], decisions = [], openQuestions = [];

  for (const s of sentences) {
    if (s.length < 4) continue; // skip junk
    const scores = classify(s);
    const max = Math.max(scores.action, scores.decision, scores.question);
    if (max < 2) continue; // not classifiable -> skip rather than mis-bin

    if (scores.question === max) {
      openQuestions.push(s.replace(QUESTION_PREFIX, "").trim());
    } else if (scores.decision === max) {
      decisions.push(s.replace(DECISION_PREFIX, "").trim());
    } else {
      const task = cleanTaskText(s);
      actionItems.push({
        task,
        owner: detectOwner(s),
        dueDate: detectDueDate(s),
        priority: detectPriority(s),
        source: s,
        done: false,
      });
    }
  }
  return { actionItems, decisions, openQuestions };
}

// ---------------------------------------------------------------------------
//  PDF parsing (in-browser, via pdf.js from CDN)
// ---------------------------------------------------------------------------
function loadPdfJs() {
  return new Promise((resolve, reject) => {
    if (window.pdfjsLib) return resolve(window.pdfjsLib);
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
    s.onload = () => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      resolve(window.pdfjsLib);
    };
    s.onerror = () => reject(new Error("Could not load PDF library"));
    document.body.appendChild(s);
  });
}
async function extractPdfText(file) {
  const pdfjsLib = await loadPdfJs();
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  let out = "";
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    out += content.items.map((it) => it.str).join(" ") + "\n";
  }
  return out.trim();
}

// ---------------------------------------------------------------------------
//  Drag & drop helpers
// ---------------------------------------------------------------------------
// Pure reducer: given the current result, a drag source, and a drop target,
// produce the next result. Used by handleDrop in the main component.
function applyDrop(r, src, target) {
  const actionItems = [...r.actionItems];
  const decisions = [...r.decisions];
  const openQuestions = [...r.openQuestions];

  let payload;
  if (src.kind === "action") payload = actionItems.splice(src.index, 1)[0];
  else if (src.kind === "decision") payload = decisions.splice(src.index, 1)[0];
  else if (src.kind === "question") payload = openQuestions.splice(src.index, 1)[0];
  if (payload === undefined) return r;

  const asText = (p) => (typeof p === "string" ? p : p.task || "");

  if (target.kind === "owner") {
    if (src.kind === "action") {
      actionItems.push({ ...payload, owner: target.owner });
    } else {
      actionItems.push({
        task: asText(payload),
        owner: target.owner,
        dueDate: "",
        priority: "Medium",
        source: asText(payload),
        done: false,
      });
    }
  } else if (target.kind === "decisions") {
    decisions.push(asText(payload));
  } else if (target.kind === "questions") {
    openQuestions.push(asText(payload));
  } else {
    return r;
  }

  return { actionItems, decisions, openQuestions };
}

// ---------------------------------------------------------------------------
//  EXPORT helpers
// ---------------------------------------------------------------------------
function groupByOwner(items) {
  const groups = {};
  items.forEach((a) => {
    const k = a.owner || "Unassigned";
    (groups[k] = groups[k] || []).push(a);
  });
  return Object.entries(groups).sort(([a], [b]) =>
    a === "Unassigned" ? 1 : b === "Unassigned" ? -1 : a.localeCompare(b)
  );
}
function exportPDF(result) {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  let body = "<h1>Meeting Summary</h1><h2>Action Items</h2>";
  groupByOwner(result.actionItems).forEach(([owner, items]) => {
    body += "<h3>" + esc(owner) + "</h3><ul>";
    items.forEach((a) => {
      body += "<li>" + (a.done ? "&#9745; " : "&#9744; ") + esc(a.task) +
        (a.dueDate ? ' <span class="due">(due: ' + esc(a.dueDate) + ")</span>" : "") +
        ' <span class="pri ' + a.priority + '">' + esc(a.priority) + "</span></li>";
    });
    body += "</ul>";
  });
  body += "<h2>Key Decisions</h2><ul>";
  result.decisions.forEach((d) => (body += "<li>" + esc(d) + "</li>"));
  body += "</ul><h2>Open Questions</h2><ul>";
  result.openQuestions.forEach((q) => (body += "<li>" + esc(q) + "</li>"));
  body += "</ul>";
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Meeting Summary</title>' +
    "<style>" +
    "body{font-family:Georgia,serif;color:#2A2722;max-width:720px;margin:40px auto;padding:0 24px;line-height:1.5}" +
    "h1{font-size:28px;border-bottom:3px solid #E0532E;padding-bottom:8px}" +
    "h2{font-size:20px;color:#1F3A5F;margin-top:28px}" +
    "h3{font-size:15px;color:#B07A4F;margin-bottom:4px;font-family:system-ui,sans-serif}" +
    "ul{margin:6px 0 16px}li{margin:4px 0}" +
    ".due{color:#777;font-style:italic}" +
    ".pri{font-family:system-ui,sans-serif;font-size:11px;font-weight:700;padding:1px 7px;border-radius:999px;margin-left:4px}" +
    ".High{background:#FBE0DA;color:#B23A1E}.Medium{background:#FCEFD8;color:#9A6B12}.Low{background:#E1EAF2;color:#3F5D78}" +
    "</style></head><body>" + body +
    "<scr" + "ipt>window.onload=function(){window.print();}</scr" + "ipt></body></html>";
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.write(html); w.document.close();
  return true;
}

// ---------------------------------------------------------------------------
//  Calendar (.ics) export
//  Parses free-form due-date strings ("Thursday", "End of week", "May 25",
//  "2026-05-25", "5/25", etc.) into real Date objects, then emits a standard
//  iCalendar file that Apple Calendar / Outlook / Google Calendar can open.
// ---------------------------------------------------------------------------
function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
function nextWeekday(from, targetDay) {
  const r = new Date(from);
  let diff = (targetDay - r.getDay() + 7) % 7;
  if (diff === 0) diff = 7; // never "today" for a weekday name
  r.setDate(r.getDate() + diff);
  return r;
}
const MONTHS_3 = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function parseDueDate(input, base = new Date()) {
  if (!input) return null;
  const s = String(input).trim().toLowerCase();
  if (!s) return null;
  const today = new Date(base.getFullYear(), base.getMonth(), base.getDate());

  if (s === "today" || s === "tonight" || s === "eod") return today;
  if (s === "tomorrow") return addDays(today, 1);
  if (s.startsWith("end of week") || s === "eow" || s.startsWith("this week")) return nextWeekday(today, 5);
  if (s.startsWith("next week")) return nextWeekday(addDays(today, 7 - today.getDay() || 7), 1);
  if (s.startsWith("end of month") || s === "eom") return new Date(today.getFullYear(), today.getMonth() + 1, 0);
  if (s.startsWith("next month")) return new Date(today.getFullYear(), today.getMonth() + 1, today.getDate());
  if (s.startsWith("end of quarter") || s === "eoq") {
    const q = Math.floor(today.getMonth() / 3);
    return new Date(today.getFullYear(), (q + 1) * 3, 0);
  }

  for (let i = 0; i < WEEKDAY_NAMES.length; i++) {
    if (s.includes(WEEKDAY_NAMES[i])) return nextWeekday(today, i);
  }

  const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return new Date(+iso[1], +iso[2] - 1, +iso[3]);

  const eu = s.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/);
  if (eu) {
    const yr = eu[3] ? +eu[3] : today.getFullYear();
    return new Date(yr < 100 ? 2000 + yr : yr, +eu[2] - 1, +eu[1]);
  }

  const us = s.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (us) {
    const yr = us[3] ? +us[3] : today.getFullYear();
    return new Date(yr < 100 ? 2000 + yr : yr, +us[1] - 1, +us[2]);
  }

  const monthMatch = s.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:[,\s]+(\d{4}))?/);
  if (monthMatch) {
    const mKey = monthMatch[1].slice(0, 3);
    const month = MONTHS_3.indexOf(mKey);
    if (month >= 0) {
      const year = monthMatch[3] ? +monthMatch[3] : today.getFullYear();
      const d = new Date(year, month, +monthMatch[2]);
      // If parsed date is in the past (e.g. "May 25" said in late May), assume next year.
      if (!monthMatch[3] && d < today) d.setFullYear(d.getFullYear() + 1);
      return d;
    }
  }

  return null;
}

function icsPad(n) { return String(n).padStart(2, "0"); }
function icsDate(d) { return d.getFullYear() + icsPad(d.getMonth() + 1) + icsPad(d.getDate()); }
function icsDateTime(d) {
  return d.getUTCFullYear() + icsPad(d.getUTCMonth() + 1) + icsPad(d.getUTCDate()) +
    "T" + icsPad(d.getUTCHours()) + icsPad(d.getUTCMinutes()) + icsPad(d.getUTCSeconds()) + "Z";
}
function icsEscape(s) {
  return String(s || "").replace(/\\/g, "\\\\").replace(/[;,]/g, (c) => "\\" + c).replace(/\n/g, "\\n");
}
function buildIcs(events) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Meeting Notes Converter//EN", "CALSCALE:GREGORIAN"];
  const stamp = icsDateTime(new Date());
  events.forEach((e, i) => {
    lines.push("BEGIN:VEVENT");
    lines.push("UID:" + Date.now() + "-" + i + "@meeting-notes-converter");
    lines.push("DTSTAMP:" + stamp);
    lines.push("DTSTART;VALUE=DATE:" + icsDate(e.date));
    lines.push("DTEND;VALUE=DATE:" + icsDate(addDays(e.date, 1)));
    lines.push("SUMMARY:" + icsEscape(e.title));
    if (e.description) lines.push("DESCRIPTION:" + icsEscape(e.description));
    if (e.priority === "High") lines.push("PRIORITY:1");
    else if (e.priority === "Low") lines.push("PRIORITY:9");
    lines.push("END:VEVENT");
  });
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}
function downloadFile(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 100);
}
function slugify(s) {
  return String(s || "task").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task";
}
function exportActionIcs(action) {
  const d = parseDueDate(action.dueDate);
  if (!d) return false;
  const ics = buildIcs([{ date: d, title: action.task, description: action.source, priority: action.priority }]);
  downloadFile(ics, slugify(action.task) + ".ics", "text/calendar;charset=utf-8");
  return true;
}
function exportAllActionsIcs(actionItems) {
  const events = actionItems
    .map((a) => ({ date: parseDueDate(a.dueDate), title: a.task, description: a.source, priority: a.priority }))
    .filter((e) => e.date instanceof Date && !isNaN(e.date));
  if (events.length === 0) return 0;
  downloadFile(buildIcs(events), "meeting-action-items.ics", "text/calendar;charset=utf-8");
  return events.length;
}

// ---------------------------------------------------------------------------
//  UI helpers
// ---------------------------------------------------------------------------
const PRIORITY_STYLES = {
  High: { bg: "#FBE0DA", fg: "#B23A1E", dot: "#E0532E" },
  Medium: { bg: "#FCEFD8", fg: "#9A6B12", dot: "#E0A82E" },
  Low: { bg: "#E1EAF2", fg: "#3F5D78", dot: "#6E8DAA" },
};
function PriorityBadge({ value, onChange }) {
  const cycle = () => { const o = ["High", "Medium", "Low"]; onChange(o[(o.indexOf(value) + 1) % 3]); };
  const s = PRIORITY_STYLES[value] || PRIORITY_STYLES.Medium;
  return (
    <button onClick={cycle} title="Click to change priority" style={{
      display: "inline-flex", alignItems: "center", gap: 6, border: "none", background: s.bg, color: s.fg,
      fontWeight: 700, fontSize: 11, letterSpacing: ".04em", textTransform: "uppercase", padding: "4px 10px",
      borderRadius: 999, cursor: "pointer", fontFamily: "system-ui, sans-serif",
    }}>
      <span style={{ width: 7, height: 7, borderRadius: "50%", background: s.dot }} />{value}
    </button>
  );
}
function Editable({ value, placeholder, onChange, style, multiline }) {
  return React.createElement(multiline ? "div" : "span", {
    contentEditable: true, suppressContentEditableWarning: true,
    onBlur: (e) => onChange(e.currentTarget.textContent),
    onFocus: (e) => (e.currentTarget.style.borderBottom = "1px dashed #C9B7A8"),
    onBlurCapture: (e) => (e.currentTarget.style.borderBottom = "1px dashed transparent"),
    style: { outline: "none", cursor: "text", borderBottom: "1px dashed transparent", ...style },
    "data-placeholder": placeholder,
    dangerouslySetInnerHTML: { __html: value || "" },
  });
}

// ---------------------------------------------------------------------------
//  Main component
// ---------------------------------------------------------------------------
export default function App() {
  const [notes, setNotes] = useState(SAMPLE_NOTES);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [engine, setEngine] = useState(null);
  const [error, setError] = useState("");
  const [pdfStatus, setPdfStatus] = useState("");
  const fileRef = useRef(null);

  const run = async () => {
    if (!notes.trim()) return;
    setLoading(true); setError(""); setResult(null);
    try {
      setResult(await extractWithAI(notes)); setEngine("AI");
    } catch {
      setResult(extractWithRules(notes)); setEngine("fallback");
    } finally { setLoading(false); }
  };

  const onPdf = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.type !== "application/pdf") { setError("Please upload a PDF file."); return; }
    setError(""); setPdfStatus("Reading “" + file.name + "”…");
    try {
      const text = await extractPdfText(file);
      if (!text) { setPdfStatus(""); setError("No selectable text found in that PDF (it may be scanned images)."); return; }
      setNotes(text); setResult(null);
      setPdfStatus("Loaded “" + file.name + "” — " + text.length.toLocaleString() + " characters.");
    } catch (err) {
      setPdfStatus(""); setError(err.message || "Couldn't read that PDF.");
    } finally { if (fileRef.current) fileRef.current.value = ""; }
  };

  const updateAction = (i, field, val) => setResult((r) => {
    const a = [...r.actionItems]; a[i] = { ...a[i], [field]: val }; return { ...r, actionItems: a };
  });
  const updateList = (key, i, val) => setResult((r) => {
    const l = [...r[key]]; l[i] = val; return { ...r, [key]: l };
  });

  // ---- drag & drop --------------------------------------------------------
  // Drag any card to any column or any owner group to reorganize.
  // Cross-column drags convert between formats (action.task <-> string).
  const [dragOver, setDragOver] = useState(null);
  const dragRef = useRef(null);

  const onDragStart = (kind, index) => (e) => {
    dragRef.current = { kind, index };
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify({ kind, index }));
  };
  const onDragEnd = () => { dragRef.current = null; setDragOver(null); };
  const allowDrop = (key) => (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOver !== key) setDragOver(key);
  };
  const onDragLeave = (e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(null);
  };
  const handleDrop = (target) => (e) => {
    e.preventDefault();
    let src = dragRef.current;
    if (!src) {
      try { src = JSON.parse(e.dataTransfer.getData("text/plain")); } catch { return; }
    }
    if (!src) return;
    setResult((r) => applyDrop(r, src, target));
    setDragOver(null);
  };

  const grouped = result ? groupByOwner(result.actionItems) : [];

  const doExport = () => {
    if (!result) return;
    if (!exportPDF(result)) setError("Pop-up blocked - allow pop-ups to export PDF.");
  };

  return (
    <div style={{ minHeight: "100vh", background: "linear-gradient(180deg,#FBF7F2 0%,#F3EDE4 100%)", fontFamily: "'Georgia','Times New Roman',serif", color: "#2A2722", padding: "0 0 80px" }}>
      <style>{`
        [contenteditable][data-placeholder]:empty:before{content:attr(data-placeholder);color:#B6ABA0;}
        @keyframes spin{to{transform:rotate(360deg)}}
        @keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
        .card{animation:rise .4s ease both}
        textarea::placeholder{color:#B6ABA0}
      `}</style>

      <header style={{ padding: "44px 40px 30px", maxWidth: 1180, margin: "0 auto" }}>
        <div style={{ fontSize: 12, letterSpacing: ".22em", textTransform: "uppercase", color: "#B07A4F", fontFamily: "system-ui,sans-serif", fontWeight: 600 }}>AI Applications for Business</div>
        <h1 style={{ fontSize: 46, margin: "12px 0 6px", fontWeight: 400, letterSpacing: "-.02em", lineHeight: 1.05 }}>
          Meeting Notes <span style={{ color: "#E0532E" }}>&rarr;</span> Action Items
        </h1>
        <p style={{ margin: 0, fontSize: 17, color: "#6A6259", maxWidth: 640, fontStyle: "italic" }}>
          Paste notes or upload a PDF. The app analyzes the content and splits it into per-person action items, key decisions, and open questions.
        </p>
      </header>

      <main style={{ maxWidth: 1180, margin: "0 auto", padding: "0 40px" }}>
        <section style={{ background: "#fff", borderRadius: 18, padding: 22, boxShadow: "0 1px 0 #EADFD2,0 18px 40px -28px rgba(80,50,20,.35)", border: "1px solid #EFE6DA" }}>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Paste your meeting notes or transcript here..."
            style={{ width: "100%", minHeight: 170, border: "none", outline: "none", resize: "vertical", fontFamily: "'Georgia',serif", fontSize: 15.5, lineHeight: 1.6, color: "#3A352E", background: "transparent" }} />

          <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 12, flexWrap: "wrap" }}>
            <button onClick={run} disabled={loading} style={{ background: loading ? "#C9602F" : "#E0532E", color: "#fff", border: "none", padding: "12px 26px", borderRadius: 11, fontSize: 15, fontWeight: 700, cursor: "pointer", fontFamily: "system-ui,sans-serif", boxShadow: "0 8px 18px -8px rgba(224,83,46,.7)", display: "inline-flex", alignItems: "center", gap: 9 }}>
              {loading && <span style={{ width: 14, height: 14, border: "2px solid rgba(255,255,255,.5)", borderTopColor: "#fff", borderRadius: "50%", animation: "spin .7s linear infinite" }} />}
              {loading ? "Analyzing..." : "Analyze & split"}
            </button>

            <button onClick={() => fileRef.current && fileRef.current.click()} style={{ background: "#fff", border: "1px solid #DCD0C1", color: "#6A6259", padding: "11px 18px", borderRadius: 11, fontSize: 14, cursor: "pointer", fontFamily: "system-ui,sans-serif", display: "inline-flex", alignItems: "center", gap: 8 }}>
              &#128196; Upload PDF
            </button>
            <input ref={fileRef} type="file" accept="application/pdf" onChange={onPdf} style={{ display: "none" }} />

            <button onClick={() => { setNotes(SAMPLE_NOTES); setResult(null); setPdfStatus(""); }} style={{ background: "transparent", border: "1px solid #DCD0C1", color: "#6A6259", padding: "11px 18px", borderRadius: 11, fontSize: 14, cursor: "pointer", fontFamily: "system-ui,sans-serif" }}>Load sample</button>
            <button onClick={() => { setNotes(""); setResult(null); setPdfStatus(""); }} style={{ background: "transparent", border: "none", color: "#A89B8C", padding: "11px 6px", fontSize: 14, cursor: "pointer", fontFamily: "system-ui,sans-serif" }}>Clear</button>
          </div>
          {pdfStatus && <div style={{ marginTop: 10, fontSize: 13, color: "#6A8A5E", fontFamily: "system-ui,sans-serif" }}>{pdfStatus}</div>}
        </section>

        {engine === "fallback" && <Notice tone="warn">&#9889; AI engine unavailable - showing results from the built-in rule-based parser. Add an OPENAI_API_KEY to .env for full AI analysis.</Notice>}
        {error && <Notice tone="error">{error}</Notice>}

        {result && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "30px 0 16px", flexWrap: "wrap", gap: 12 }}>
              <div style={{ fontSize: 13, color: "#9A8E7F", fontFamily: "system-ui,sans-serif", display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span style={{ background: engine === "AI" ? "#DFF0E4" : "#FCEFD8", color: engine === "AI" ? "#2E7D46" : "#8A6313", padding: "3px 10px", borderRadius: 999, fontWeight: 700, fontSize: 11, letterSpacing: ".05em", textTransform: "uppercase" }}>
                  {engine === "AI" ? "AI analysis" : "Rule-based"}
                </span>
                Click any field to edit. Drag any card to reorganize.
              </div>

              <div style={{ display: "inline-flex", gap: 8 }}>
                <button
                  onClick={() => {
                    const n = exportAllActionsIcs(result.actionItems);
                    if (n === 0) setError("No action items with parseable due dates to export.");
                  }}
                  title="Download all action items with due dates as a .ics calendar file"
                  style={{ background: "#fff", border: "1px solid #DCD0C1", color: "#544B41", padding: "10px 16px", borderRadius: 10, fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "system-ui,sans-serif", display: "inline-flex", alignItems: "center", gap: 8 }}
                >
                  &#128197; Add all to calendar
                </button>
                <button onClick={doExport} style={{ background: "#2A2722", color: "#fff", border: "none", padding: "10px 20px", borderRadius: 10, fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "system-ui,sans-serif", display: "inline-flex", alignItems: "center", gap: 8 }}>
                  &#11015; Export PDF
                </button>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1.5fr 1fr 1fr", gap: 18, alignItems: "start" }}>
              <Panel title="Action Items" count={result.actionItems.length} accent="#E0532E">
                {result.actionItems.length === 0 && (
                  <div
                    onDragOver={allowDrop("owner:Unassigned")}
                    onDragLeave={onDragLeave}
                    onDrop={handleDrop({ kind: "owner", owner: "Unassigned" })}
                    style={{
                      padding: "20px 12px",
                      border: "2px dashed " + (dragOver === "owner:Unassigned" ? "#E0532E" : "#EEE4D7"),
                      borderRadius: 12,
                      color: "#B6ABA0",
                      fontStyle: "italic",
                      fontSize: 13.5,
                      textAlign: "center",
                      fontFamily: "system-ui,sans-serif",
                    }}
                  >
                    No action items. Drag a decision or question here to convert it.
                  </div>
                )}
                {grouped.map(([owner, items]) => (
                  <div
                    key={owner}
                    onDragOver={allowDrop("owner:" + owner)}
                    onDragLeave={onDragLeave}
                    onDrop={handleDrop({ kind: "owner", owner })}
                    style={{
                      marginBottom: 14,
                      padding: 6,
                      border: "2px dashed " + (dragOver === "owner:" + owner ? "#E0532E" : "transparent"),
                      borderRadius: 12,
                      transition: "border-color .15s, background .15s",
                      background: dragOver === "owner:" + owner ? "#FFF5F0" : "transparent",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "0 0 9px" }}>
                      <span style={{ width: 26, height: 26, borderRadius: "50%", background: owner === "Unassigned" ? "#D9CDBD" : "#1F3A5F", color: "#fff", fontSize: 12, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center", fontFamily: "system-ui,sans-serif" }}>
                        {owner === "Unassigned" ? "?" : owner[0].toUpperCase()}
                      </span>
                      <span style={{ fontFamily: "system-ui,sans-serif", fontSize: 13.5, fontWeight: 700, color: "#544B41", letterSpacing: ".01em" }}>{owner}</span>
                      <span style={{ fontFamily: "system-ui,sans-serif", fontSize: 11, color: "#A89B8C" }}>&middot; {items.length}</span>
                    </div>
                    {items.map((a) => {
                      const i = result.actionItems.indexOf(a);
                      return (
                        <div
                          key={i}
                          className="card"
                          draggable
                          onDragStart={onDragStart("action", i)}
                          onDragEnd={onDragEnd}
                          style={{ background: a.done ? "#F4F0EA" : "#fff", border: "1px solid #EEE4D7", borderRadius: 13, padding: "13px 14px", marginBottom: 10, marginLeft: 6, opacity: a.done ? 0.62 : 1, cursor: "grab" }}
                        >
                          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                            <span title="Drag to reorganize" style={{ color: "#C9B7A8", fontSize: 14, marginTop: 2, userSelect: "none", lineHeight: 1, letterSpacing: "-2px" }}>⋮⋮</span>
                            <input type="checkbox" checked={a.done} onChange={(e) => updateAction(i, "done", e.target.checked)} style={{ marginTop: 4, width: 16, height: 16, accentColor: "#E0532E", cursor: "pointer" }} />
                            <div style={{ flex: 1 }}>
                              <Editable value={a.task} placeholder="Task..." onChange={(v) => updateAction(i, "task", v)} multiline style={{ fontSize: 15.5, lineHeight: 1.45, display: "block", textDecoration: a.done ? "line-through" : "none", cursor: "text" }} />
                              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, flexWrap: "wrap", fontFamily: "system-ui,sans-serif" }}>
                                <span style={{ fontSize: 12.5, color: "#7C7065", background: "#F4EEE5", padding: "4px 10px", borderRadius: 999 }}>&#128197; <Editable value={a.dueDate} placeholder="No date" onChange={(v) => updateAction(i, "dueDate", v)} style={{ color: "#544B41" }} /></span>
                                <PriorityBadge value={a.priority} onChange={(v) => updateAction(i, "priority", v)} />
                                {parseDueDate(a.dueDate) && (
                                  <button
                                    onClick={() => exportActionIcs(a)}
                                    title={"Add to calendar (" + parseDueDate(a.dueDate).toDateString() + ")"}
                                    style={{ background: "transparent", border: "1px solid #DCD0C1", color: "#6A6259", padding: "3px 9px", borderRadius: 999, fontSize: 11, cursor: "pointer", fontFamily: "system-ui,sans-serif", display: "inline-flex", alignItems: "center", gap: 4 }}
                                  >
                                    &#128197;&#65039; Add to calendar
                                  </button>
                                )}
                              </div>
                              {a.source && <div style={{ marginTop: 9, fontSize: 12, color: "#A89B8C", fontStyle: "italic", borderLeft: "2px solid #EADFCF", paddingLeft: 9, lineHeight: 1.4 }}>{a.source}</div>}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </Panel>

              <Panel title="Key Decisions" count={result.decisions.length} accent="#2E7D46">
                <div
                  onDragOver={allowDrop("decisions")}
                  onDragLeave={onDragLeave}
                  onDrop={handleDrop({ kind: "decisions" })}
                  style={{
                    minHeight: 80,
                    padding: 6,
                    border: "2px dashed " + (dragOver === "decisions" ? "#2E7D46" : "transparent"),
                    borderRadius: 12,
                    transition: "border-color .15s, background .15s",
                    background: dragOver === "decisions" ? "#EEF8F1" : "transparent",
                  }}
                >
                  {result.decisions.length === 0 && <Empty>No decisions detected. Drag a card here to convert it.</Empty>}
                  {result.decisions.map((d, i) => (
                    <div
                      key={i}
                      className="card"
                      draggable
                      onDragStart={onDragStart("decision", i)}
                      onDragEnd={onDragEnd}
                      style={{ background: "#fff", border: "1px solid #EEE4D7", borderRadius: 13, padding: "12px 14px", marginBottom: 10, display: "flex", gap: 9, cursor: "grab" }}
                    >
                      <span title="Drag to reorganize" style={{ color: "#C9B7A8", fontSize: 14, userSelect: "none", lineHeight: 1.4, letterSpacing: "-2px" }}>⋮⋮</span>
                      <span style={{ color: "#2E7D46", fontWeight: 700, lineHeight: 1.4 }}>&#10003;</span>
                      <Editable value={d} placeholder="Decision..." onChange={(v) => updateList("decisions", i, v)} multiline style={{ fontSize: 14.5, lineHeight: 1.45, flex: 1, cursor: "text" }} />
                    </div>
                  ))}
                </div>
              </Panel>

              <Panel title="Open Questions" count={result.openQuestions.length} accent="#B07A4F">
                <div
                  onDragOver={allowDrop("questions")}
                  onDragLeave={onDragLeave}
                  onDrop={handleDrop({ kind: "questions" })}
                  style={{
                    minHeight: 80,
                    padding: 6,
                    border: "2px dashed " + (dragOver === "questions" ? "#B07A4F" : "transparent"),
                    borderRadius: 12,
                    transition: "border-color .15s, background .15s",
                    background: dragOver === "questions" ? "#FAF3EA" : "transparent",
                  }}
                >
                  {result.openQuestions.length === 0 && <Empty>No open questions detected. Drag a card here to convert it.</Empty>}
                  {result.openQuestions.map((q, i) => (
                    <div
                      key={i}
                      className="card"
                      draggable
                      onDragStart={onDragStart("question", i)}
                      onDragEnd={onDragEnd}
                      style={{ background: "#fff", border: "1px solid #EEE4D7", borderRadius: 13, padding: "12px 14px", marginBottom: 10, display: "flex", gap: 9, cursor: "grab" }}
                    >
                      <span title="Drag to reorganize" style={{ color: "#C9B7A8", fontSize: 14, userSelect: "none", lineHeight: 1.3, letterSpacing: "-2px" }}>⋮⋮</span>
                      <span style={{ color: "#B07A4F", fontWeight: 700, lineHeight: 1.3 }}>?</span>
                      <Editable value={q} placeholder="Question..." onChange={(v) => updateList("openQuestions", i, v)} multiline style={{ fontSize: 14.5, lineHeight: 1.45, flex: 1, cursor: "text" }} />
                    </div>
                  ))}
                </div>
              </Panel>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function Panel({ title, count, accent, children }) {
  return (
    <section>
      <div style={{ display: "flex", alignItems: "baseline", gap: 9, marginBottom: 13 }}>
        <h2 style={{ fontSize: 19, margin: 0, fontWeight: 600, color: "#2A2722" }}>{title}</h2>
        <span style={{ fontSize: 12, fontWeight: 700, color: "#fff", background: accent, borderRadius: 999, padding: "1px 8px", fontFamily: "system-ui,sans-serif" }}>{count}</span>
      </div>
      {children}
    </section>
  );
}
function Empty({ children }) { return <div style={{ fontSize: 13.5, color: "#B6ABA0", fontStyle: "italic", padding: "8px 2px" }}>{children}</div>; }
function Notice({ tone, children }) {
  const map = { warn: ["#FCEFD8", "#EAD09A", "#8A6313"], error: ["#FBE0DA", "#E4A18C", "#A33A1E"] };
  const c = map[tone] || map.warn;
  return <div style={{ marginTop: 16, background: c[0], border: "1px solid " + c[1], color: c[2], padding: "10px 16px", borderRadius: 10, fontSize: 13.5, fontFamily: "system-ui,sans-serif" }}>{children}</div>;
}
