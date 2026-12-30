import { createHash } from "node:crypto";
import type { Consensus } from "../consensus.ts";
import { telegramPost } from "./api.ts";
import { channelHtml, channelLink, channelTime, resolveChannel } from "./channel-message.ts";
import { escapeHtml } from "./events.ts";
import { appLink } from "./targets.ts";

type Summary = Consensus["current"];
export type BoardState = {
  tg_pinned_consensus_message_id?: number;
  tg_pinned_consensus_hash?: string;
  checkedMinute?: number;
  updatedAt?: string;
  pinPending?: boolean;
  error?: string;
};

export function boardMessage(current: Summary) {
  const lines = current.instruments.filter(i => i.kind === "long" || i.kind === "short" || i.kind === "split")
    .slice(0, 6).map(({ instrument, kind, long, short }) => {
      const label = `<b>${escapeHtml(instrument)}</b>：`;
      if (kind === "split") return `⚔️ ${label}<code>${long} 多 vs ${short} 空</code> · <b>多空分歧</b>`;
      const side = kind === "long" ? "多" : "空";
      return `${long ? "🟢" : "🔴"} ${label}<code>${long || short} 人做${side}</code> · 推荐：<b>看${side}</b>`;
    });
  const core = [
    "📌 <b>全站实时多空共识看板</b>",
    `<i>覆盖 ${current.included}/${current.accounts.length} 个监控账户 · 每 15 分钟自动更新</i>\n`,
    `<blockquote>${lines.join("\n") || "暂无多人同向或多空分歧"}</blockquote>\n`,
  ].join("\n");
  const footer = `💡 点击消息内 <code>#币种</code> 或 <code>#交易员</code> 可速查历史异动 · ${channelLink}`;
  const reply_markup = { inline_keyboard: [[
    { text: "🌐 打开完整看板 ↗", url: appLink("/") },
    { text: "🔔 定制私人推送 ↗", url: appLink("/notifications") },
  ]] };
  const hash = createHash("sha256").update(JSON.stringify([core, footer, reply_markup])).digest("hex");
  const text = `${core}\n🕒 更新时间：<code>${channelTime(current.asOf)} (UTC+8)</code>\n${footer}`;
  return { hash, body: { ...channelHtml, text, reply_markup } };
}

// Runs under the channel's existing lease. Never retry a failed pin by sending another copy.
export async function syncBoard(state: BoardState, { token, id }: { token: string; id: string }, current: Summary, scheduledTime: number) {
  const minute = Math.floor(scheduledTime / 60000);
  if (state.checkedMinute != null && minute - state.checkedMinute < 15) return;
  state.checkedMinute = minute;
  let step = "resolve";
  function failed(reason: string) {
    state.error = step + "_" + reason;
    console.warn({ event: "tg_pinned_board_failed", step, reason, ...(step === "pin" && { required: "can_edit_messages" }) });
  }
  try {
    if (!current.included) {
      state.error = "no_fresh_accounts";
      return;
    }
    const { hash, body } = boardMessage(current);
    let message_id = state.tg_pinned_consensus_message_id;
    const edit = !message_id || !state.updatedAt || hash !== state.tg_pinned_consensus_hash ||
      minute - Math.floor(Date.parse(state.updatedAt) / 60000) >= 30;
    if (message_id && !edit && !state.pinPending) {
      delete state.error;
      return;
    }
    const chat_id = await resolveChannel(token, id);
    if (typeof chat_id !== "number") return failed(String(chat_id.error_code ?? "unknown"));
    if (message_id && edit) {
      step = "edit";
      const result = await telegramPost(token, "editMessageText", { chat_id, message_id, ...body });
      if (!result.ok && /message to edit not found/i.test(result.description ?? "")) {
        delete state.tg_pinned_consensus_message_id;
        message_id = undefined;
      } else if (!result.ok && !/message is not modified/i.test(result.description ?? "")) {
        return failed(String(result.error_code ?? "unknown"));
      }
    }
    if (!message_id) {
      step = "send";
      const result = await telegramPost(token, "sendMessage", { chat_id, ...body, disable_notification: true });
      message_id = result.result?.message_id;
      if (!result.ok || !message_id || !Number.isSafeInteger(message_id) || message_id < 1) return failed(String(result.error_code ?? "unknown"));
      state.tg_pinned_consensus_message_id = message_id;
      state.pinPending = true;
    }
    if (edit) {
      state.tg_pinned_consensus_hash = hash;
      state.updatedAt = new Date(current.asOf).toISOString();
    }
    if (state.pinPending) {
      step = "pin";
      const result = await telegramPost(token, "pinChatMessage", { chat_id, message_id, disable_notification: true });
      if (!result.ok) return failed(String(result.error_code ?? "unknown"));
      delete state.pinPending;
    }
    delete state.error;
  } catch {
    failed("unconfirmed");
  }
}
