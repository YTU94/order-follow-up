import { parseArgs } from "node:util";
import { summarizePositions } from "../lib/consensus.ts";
import { beijingMidnight } from "../lib/beijing-day.ts";
import { profiles } from "../lib/catalog.ts";
import { observationEvents } from "../lib/telegram/events.ts";
import { dailyMessage, positionMessage, sendChannelMessage, validChannelId } from "../lib/telegram/channel-message.ts";

const { values } = parseArgs({ options: { send: { type: "boolean" }, "dry-run": { type: "boolean" }, channel: { type: "string" } } });
const id = values.channel, token = process.env.TELEGRAM_BOT_TOKEN;
if (values.send && (values["dry-run"] || !id || !validChannelId(id) || !token || id.toLowerCase() === process.env.TG_CHANNEL_ID?.toLowerCase())) {
  throw Error("Use --send --channel @test_channel with TELEGRAM_BOT_TOKEN and a separate test channel.");
}
process.env.NEXT_PUBLIC_APP_URL ||= "https://linyi798.xyz";
process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME ||= "positionWatchUp_bot";
const now = Date.now(), at = new Date(now).toISOString(), source = "币安公开组合";
const profile = profiles.find(p => p.key === "shuangfantian");
const previous = { source, at: new Date(now - 60000).toISOString(), holdings: [] };
const holdings = [{ instrument: "ANTUSDT", quantity: 280, unit: "ANT", side: "short",
  metrics: { currency: "USDT", entry: 5, price: 4.9, margin: 140, pnl: 28, roi: .2, leverage: 10 } }];
const alert = observationEvents(profile, previous, { source, at, holdings });
const position = positionMessage(alert, { source, closed30d: { wins: 16, total: 25 }, performance: { days: 30, state: "fresh", rate: .125 } });
const sample = (time, side) => ({ state: "fresh", source, updatedAt: time, checkedAt: time,
  positions: [["BTC","long"],["ETH","short"],["SOL",side]].map(([instrument, side]) => ({ instrument, side, quantity: 1 })) });
const close = new Date(beijingMidnight(now) - 60000).toISOString();
const summary = summarizePositions({ "aoying-binance": sample(at, "short"), btc_xingchen: sample(at, "long") }, now,
  { "aoying-binance": sample(close, "long"), btc_xingchen: sample(close, "long") });
const daily = dailyMessage(summary.current);
delete daily.photo; // Never mix live rankings with a simulated report.
const messages = [position, daily].map(m => ({ ...m, text: "【模拟测试】" + m.text }));
if (!values.send) console.log(JSON.stringify(messages, null, 2));
else {
  for (const message of messages) {
    const result = await sendChannelMessage(token, id, message, process.env.TG_CHANNEL_ID?.trim()).catch(() => undefined);
    if (!result?.ok) throw Error("Test delivery stopped. Telegram status " + (result?.error_code ?? "unknown"));
    console.log("Test message sent");
    if (message === messages[0]) await new Promise(resolve => setTimeout(resolve, 1100));
  }
}
