import { readConsensus } from "../../../lib/consensus.ts";

export async function GET() {
  return Response.json(await readConsensus(), { headers: { "Cache-Control": "no-store" } });
}
