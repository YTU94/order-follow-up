import type { Activity } from "./model.ts";

// Keep the source text off the public preview packet, including its daily copies.
const originals = new WeakMap<Activity,{text:string;forwarded:boolean}>();
export function rememberStatement(item:Activity, text:string, forwarded:boolean) {
  originals.set(item,{text,forwarded});
}
export function statementFrom(channel:string,item:Activity,backfill=false) {
  const owner=channel==="btc7875" && item.author==="@btc7875" ? "btc_xingchen" :
    (channel==="x" && item.author==="@thankUcrypto") ||
    (channel==="statements" && /^Allincrypto\s+熬鹰资本(?:\(有事找助理去\))?$/.test(item.author)) ? "aoying" : null;
  if(!owner || !item.id || !Number.isFinite(item.postedAt) || !/^https:\/\/(?:x\.com|(?:www\.)?qwer22\.com)\//.test(item.url))return;
  const raw=originals.get(item);
  if(!raw && !backfill)return;
  const text=(raw?.text ?? item.preview).replaceAll("\0","").trim();
  if(!text)return;
  const excerpt=(!raw && text.endsWith("…")) || text.length>6000;
  const forwarded=raw?.forwarded || /(?:^RT\s+@|转发来源|轉發來源|转述|转发自|引用自)/iu.test(text);
  return {channel,post_id:item.id,trader:owner,author:item.author,body:text.slice(0,6000),excerpt,
    linkable:!excerpt && !forwarded && (!!raw || channel!=="statements"),
    url:item.url,posted_at:new Date(item.postedAt).toISOString()};
}
