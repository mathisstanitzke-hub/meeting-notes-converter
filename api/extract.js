// Serverless handler: proxies meeting-note extraction to Anthropic's API.
// Used both by `vite dev` (via the local-api plugin) and by Vercel/Netlify
// in production. Keeps the API key on the server, never in the browser.

const EXTRACTION_PROMPT = `You are an assistant that analyzes messy meeting notes and splits them into clean, digestible pieces.

Carefully read the meeting notes below and extract THREE things:

1. "actionItems": concrete tasks someone needs to do. For each, return:
   - "task": the action, phrased clearly and concisely (start with a verb)
   - "owner": the person responsible (use their name exactly as written if stated; otherwise "Unassigned")
   - "dueDate": the deadline if stated or clearly inferable (e.g. "Thursday", "End of week", "Next week"), otherwise ""
   - "priority": "High", "Medium", or "Low" - infer from urgency cues (e.g. "high priority", "asked twice", "urgent" => High), default to "Medium"
   - "source": the exact sentence from the notes this task came from

2. "decisions": clear choices the meeting actually settled (things the group agreed or decided). Each is a single concise string.

3. "openQuestions": unresolved items, uncertainties, or questions that still need an answer or follow-up. Each is a single concise string.

Rules:
- Every distinct task is its own action item, even if one person owns several.
- Do NOT invent tasks, owners, or dates that aren't supported by the notes.
- If something is both a decision and implies a task, put the task in actionItems and the decision in decisions.

Return ONLY valid JSON, no markdown fences, no commentary, in exactly this shape:
{"actionItems":[{"task":"","owner":"","dueDate":"","priority":"","source":""}],"decisions":[""],"openQuestions":[""]}

Meeting notes:
`;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const notes = (req.body && req.body.notes) || "";
  if (!notes.trim()) return res.status(400).json({ error: "No notes provided" });

  const apiKey =
    (req.env && req.env.ANTHROPIC_API_KEY) || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: "ANTHROPIC_API_KEY not configured" });
  }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-5",
      max_tokens: 2000,
      messages: [{ role: "user", content: EXTRACTION_PROMPT + notes }],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    return res.status(response.status).json({
      error: "Anthropic API error",
      detail: errText.slice(0, 500),
    });
  }

  const data = await response.json();
  const text = data.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .replace(/```json|```/g, "")
    .trim();

  try {
    const parsed = JSON.parse(text);
    return res.status(200).json(parsed);
  } catch {
    return res.status(502).json({
      error: "Model returned non-JSON output",
      raw: text.slice(0, 500),
    });
  }
}
