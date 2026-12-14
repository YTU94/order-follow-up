import { publicFollowCounts } from "../../../../lib/follows/store.ts";

export async function GET() {
  try {
    const { counts, expiresAt } = await publicFollowCounts();
    const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
    return Response.json({ counts }, { headers: {
      "Cache-Control": "public, max-age=0, must-revalidate", "Vercel-CDN-Cache-Control": `public, s-maxage=${maxAge}`,
    } });
  } catch {
    return Response.json({ error: "service_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
