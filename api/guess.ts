import { handleGuess } from "../server/handlers.js";
export default async function handler(req: any, res: any) {
  const u = new URL(req.url, "http://x");
  const r = await handleGuess(u.searchParams.get("race") ?? "", u.searchParams.get("go") ?? "", u.searchParams.get("i") ?? "", u.searchParams.get("g") ?? "");
  res.writeHead(r.status, r.headers ?? {}); res.end(r.body);
}
