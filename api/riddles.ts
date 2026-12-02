import { handleRiddles } from "../server/handlers.js";
export default async function handler(req: any, res: any) {
  const u = new URL(req.url, "http://x");
  const r = await handleRiddles(u.searchParams.get("race") ?? "", u.searchParams.get("go") ?? "");
  res.writeHead(r.status, r.headers ?? {}); res.end(r.body);
}
