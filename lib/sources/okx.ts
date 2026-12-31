import { type Feed, type Reading } from "../model.ts";
import { okxPaths, positionsFromOkx } from "../okx.ts";
import { json } from "./http.ts";

export async function fromOkx(code: string, feed: Feed, cursor?: string): Promise<Reading> {
  const query = new URLSearchParams({ instType: "SWAP", uniqueCode: code, limit: "100" });
  if (cursor) query.set("after", cursor);
  const raw = await json(`https://www.okx.com/api/v5/copytrading/${okxPaths[feed]}?${query}`, feed === "current" ? 0 : 180, 3500);
  const positions = positionsFromOkx(raw, feed, code);
  const nextCursor = feed === "history" && positions.length === 100 ? `okx:${positions.at(-1)?.id}` : undefined;
  return { state: "fresh", snapshot: { source: "OKX 公开接口", updatedAt: new Date().toISOString(), positions, nextCursor } };
}
