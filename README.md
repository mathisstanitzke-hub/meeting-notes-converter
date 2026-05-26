# Meeting Notes → Action Items Converter

AI Applications for Business — Group Project Prototype.

Paste meeting notes (or upload a PDF) and the app analyzes the content and splits it into:
1. **Action Items** (grouped per person, with owner, due date, priority, source sentence)
2. **Key Decisions**
3. **Open Questions**

Everything is inline-editable and exports to PDF.

## Run locally

```bash
npm install
npm run dev
```

Opens at http://localhost:5173.

## Enable the live AI engine

Without an API key the app uses the rule-based fallback (basic but functional).
To enable real AI analysis:

```bash
cp .env.example .env
# paste your key into .env
ANTHROPIC_API_KEY=sk-ant-...
npm run dev
```

The key stays server-side — the browser calls `/api/extract`, which proxies to Anthropic.

## Architecture

- `src/App.jsx` — UI + rule-based fallback parser
- `api/extract.js` — serverless handler that proxies to Anthropic
- `vite.config.js` — mounts `/api/*.js` as endpoints during `vite dev`
  (in production these deploy as native serverless functions on Vercel)
# meeting-notes-converter
