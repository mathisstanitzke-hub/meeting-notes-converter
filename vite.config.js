import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Mounts ./api/*.js as serverless-style endpoints during `vite dev`.
// In production (Vercel/Netlify), the files in /api/ are deployed natively
// as serverless functions, so the same code works in both environments.
function apiPlugin(env) {
  return {
    name: "local-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith("/api/")) return next();
        const route = req.url.split("?")[0].replace(/^\/api\//, "");
        try {
          const mod = await server.ssrLoadModule(`/api/${route}.js`);
          const handler = mod.default;
          if (typeof handler !== "function") return next();

          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", async () => {
            const parsedBody = body ? JSON.parse(body) : {};
            const reqLike = { method: req.method, body: parsedBody, env };
            const resLike = {
              statusCode: 200,
              status(code) { this.statusCode = code; return this; },
              json(obj) {
                res.statusCode = this.statusCode;
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(obj));
              },
            };
            try {
              await handler(reqLike, resLike);
            } catch (err) {
              res.statusCode = 500;
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ error: err.message || "Server error" }));
            }
          });
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [react(), apiPlugin(env)],
    server: { port: 5173 },
  };
});
