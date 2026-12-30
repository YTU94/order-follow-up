import { channels, profiles, traderSlug } from "../../../lib/catalog.ts";
import { readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";
import { topics, topicPath } from "../../../lib/topics.ts";

const paths = new Set(["/", "/history", "/activity", "/sources", "/notifications", "/my-follows",
  ...channels.map(channel => "/activity/" + channel.key), ...topics.map(topicPath)]);
const traders = new Set(profiles.map(traderSlug));

function valid(data: Record<string, unknown>) {
  const { event, path, lang, trader, symbol, exchange, location, source, method, action } = data;
  if (typeof path !== "string" || !paths.has(path) || (lang !== "zh" && lang !== "en")) return false;
  if (trader !== undefined && (typeof trader !== "string" || !traders.has(trader))) return false;
  if (symbol !== undefined && (typeof symbol !== "string" || !/^[A-Z0-9_\p{Script=Han}-]{1,48}$/u.test(symbol))) return false;
  if (exchange !== undefined && exchange !== "binance" && exchange !== "okx") return false;
  const only = (...keys: string[]) => Object.keys(data).every(key =>
    key === "event" || key === "path" || key === "lang" || keys.includes(key));
  switch (event) {
    case "donate_modal_open":
      return typeof source === "string" && ["sidebar", "mobile_menu", "register_card", "report_toast", "notify_toast"].includes(source) && only("source");
    case "donate_method_switch":
      return (method === "binance_pay" || method === "okx_pay" || method === "usdt_chain") && only("method");
    case "donate_action":
      if (method === "usdt_chain") return action === "copy_address" && only("method", "action");
      return (method === "binance_pay" || method === "okx_pay") &&
        (action === "save_qr" || action === "zoom_qr" || action === "copy_id") && only("method", "action");
    case "switch_trader":
      return trader !== undefined && only("trader", "exchange");
    case "consensus_drilldown":
    case "copy_consensus_summary":
      return symbol !== undefined && only("symbol");
    case "generate_report":
      if (location === "consensus_card") return only("location");
      if (location === "consensus_modal") return symbol !== undefined && only("location", "symbol");
      if (location === "account_positions" || location === "account_performance")
        return trader !== undefined && only("location", "trader");
      return (location === "position_row" || location === "change_row") &&
        trader !== undefined && symbol !== undefined && only("location", "trader", "symbol");
    case "cta_exchange_click":
      return exchange !== undefined && trader !== undefined &&
        (location === "register_card" || (location === "position_row" && symbol !== undefined)) &&
        only("location", "exchange", "trader", "symbol");
    case "copy_ref_code":
      return exchange !== undefined && trader !== undefined && location === "register_card" && only("exchange", "trader", "location");
    case "tg_subscribe_click":
      if (location === "empty_position") return trader !== undefined && only("location", "trader");
      return typeof location === "string" && ["hero", "hero_alerts", "consensus_card", "sidebar", "notifications_channel", "notifications_bot", "sources"].includes(location) &&
        only("location");
    default:
      return false;
  }
}

export async function POST(request: Request) {
  if (process.env.PRODUCT_ANALYTICS !== "off" && sameOrigin(request)) {
    const data = await readNotificationInput(request, 1024);
    if (data && valid(data)) console.log({ logType: "ux_event", ...data });
  }
  return new Response(null, { status: 204 });
}
