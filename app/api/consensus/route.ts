import { readConsensus } from "../../../lib/consensus.ts";

export async function GET() {
  const reading = await readConsensus();
  return Response.json(reading, { headers: reading.state === "fresh"
    ? { "Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "public, s-maxage=20" } : { "Cache-Control": "no-store" } });
}
