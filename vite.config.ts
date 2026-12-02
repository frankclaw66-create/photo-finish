import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// In development the two API routes run inside Vite; on Vercel they're the functions in api/.
function api(): Plugin {
  return {
    name: "photo-finish-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const u = new URL(req.url ?? "/", "http://x");
        if (!u.pathname.startsWith("/api/")) return next();
        const h = await server.ssrLoadModule("/server/handlers.ts");
        const r = u.pathname === "/api/riddles"
          ? await h.handleRiddles(u.searchParams.get("race") ?? "", u.searchParams.get("go") ?? "")
          : u.pathname === "/api/guess"
            ? await h.handleGuess(u.searchParams.get("race") ?? "", u.searchParams.get("go") ?? "", u.searchParams.get("i") ?? "", u.searchParams.get("g") ?? "")
          : u.pathname === "/api/bots" && req.method === "POST"
            ? await h.handleBots(u.searchParams.get("race") ?? "", u.searchParams.get("action") ?? "")
            : { status: 404, body: "not found" };
        res.writeHead(r.status, r.headers ?? {}); res.end(r.body);
      });
    },
  };
}

export default defineConfig({ plugins: [react(), api()], server: { port: 5188 } });
