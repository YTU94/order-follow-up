import { retiredActivityError } from "../../../lib/retired-activity.ts";
import { storeMarketData } from "../../../lib/market-storage.ts";
import { readTimeline } from "../../../lib/trader-timeline.ts";

export async function GET(request: Request) {
  if(process.env.NEXT_PUBLIC_TRADER_TIMELINE==="off")return new Response(null,{status:404});
  if(request.url.length>1800)return new Response(null,{status:400});
  try {
    const query = new URL(request.url).searchParams;
    const retired = retiredActivityError(query.get("links"));
    if (retired) return retired;
    const page=await readTimeline(query);
    if(!page)return new Response(null,{status:400});
    return Response.json(storeMarketData(page),{headers:{"Cache-Control":"public, max-age=15","Vercel-CDN-Cache-Control":"public, s-maxage=90"}});
  } catch {
    return new Response(null,{status:503,headers:{"Cache-Control":"no-store"}});
  }
}
