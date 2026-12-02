import { handleBots } from "../server/handlers.js";
export const config = { maxDuration: 60 };
export default async function handler(req: any, res: any) {
  const u = new URL(req.url, "http://x");
  if (req.method !== "POST") { res.writeHead(405); res.end("POST"); return; }
  const r = await handleBots(u.searchParams.get("race") ?? "", u.searchParams.get("action") ?? "");
  res.writeHead(r.status, r.headers ?? {}); res.end(r.body);
}
