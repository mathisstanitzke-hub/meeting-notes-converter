// Serverless handler: proxies meeting-note extraction to OpenAI's API.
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
    (req.env && req.env.OPENAI_API_KEY) || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: "OPENAI_API_KEY not configured" });
  }

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + apiKey,
    },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content:
            "You analyze meeting notes and return only strict JSON in the exact shape requested. No markdown, no commentary.",
        },
        { role: "user", content: EXTRACTION_PROMPT + notes },
      ],
      response_format: { type: "json_object" },
      temperature: 0.2,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    return res.status(response.status).json({
      error: "OpenAI API error",
      detail: errText.slice(0, 500),
    });
  }

  const data = await response.json();
  const text = (data.choices &&
    data.choices[0] &&
    data.choices[0].message &&
    data.choices[0].message.content) || "";

  try {
    const cleaned = text.replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(cleaned);
    return res.status(200).json(parsed);
  } catch {
    return res.status(502).json({
      error: "Model returned non-JSON output",
      raw: text.slice(0, 500),
    });
  }
}
