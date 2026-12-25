import { siteName } from "../site-config.ts";
import { number } from "../numbers.ts";
import { telegramConversion } from "../analytics/server.ts";
import { db } from "../db.ts";
import { d1, statement as st } from "../d1.ts";
import { authorizeFollowBinding, prepareFollowConfirmation } from "../follows/identity.ts";
import { authorizeNotificationLogin } from "../notifications/auth.ts";
import { telegramCommands } from "./commands.ts";
import { answerInlineQuery } from "./inline.ts";
import { prepareTelegramNotifications } from "./notification-mode.ts";
import { allTradersTarget, appLink, deepLink, subscriptionTargetIds, subscriptionTargets, targetById, targetLink } from "./targets.ts";

type Chat = { id?: number; type?: string };
type User = { id?: number; username?: string; is_bot?: boolean };
export type Update = { update_id?: number; message?: { chat?: Chat; from?: User; text?: string };
  inline_query?: Parameters<typeof answerInlineQuery>[0];
  callback_query?: { id?: string; from?: User; data?: string; message?: { chat?: Chat } } };
type Button = { text: string; url?: string; callback_data?: string; switch_inline_query?: string };
type Command = typeof telegramCommands[number]["command"] | "sub" | "unsub" | "threshold" | "help";

export function parseAction(input: string, callback: boolean) {
  const text = input.trim().replace(/^(\/[a-z_]+)@([a-z0-9_]+)(?=\s|$)/i,
    (full, command, username) => !callback && username.toLowerCase() === process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.toLowerCase() ? command : full);
  const match = callback ? /^(unsub|threshold)_([a-z0-9_]+?)(?:_(10|20))?$/.exec(text) : /^\/start\s+sub_([a-z0-9_]+)$/.exec(text);
  const target = match && targetById(match[callback ? 2 : 1]);
  if (target && (!callback || (match[1] === "threshold") === Boolean(match[3]))) {
    return { cmd: (callback ? match[1] : "sub") as Command, target, threshold: Number(match[3] ?? 5) };
  }
  const command = callback ? undefined : telegramCommands.find(({ command }) => text === "/" + command);
  const cmd: Command = command?.command ?? "help";
  return { cmd, target: undefined, threshold: 5 };
}
export async function processUpdate(update: Update) {
  if (!Number.isSafeInteger(update.update_id)) return {};
  if (update.inline_query) return { reply: await answerInlineQuery(update.inline_query) };
  const cb = update.callback_query, chat = cb ? cb.message?.chat : update.message?.chat, from = cb ? cb.from : update.message?.from;
  if (chat?.type !== "private" || !Number.isSafeInteger(chat.id) ||
    !from || from.is_bot || from.id !== chat.id || (cb && typeof cb.id !== "string")) return {};
  const input = cb?.data ?? update.message?.text;
  const textInput = typeof input === "string" ? input.slice(0,220).trim() : "";
  const id = String(chat.id);
  if (!cb && textInput === "/start from_channel") {
    const buttons = subscriptionTargets.flatMap(({ slug, name }) => {
      const url = deepLink(slug);
      return url ? [{ text: name, url }] : [];
    });
    const keyboard = [];
    for (let i = 0; i < buttons.length; i += 2) keyboard.push(buttons.slice(i, i + 2));
    if (keyboard.length) return { reply: { method: "sendMessage", chat_id: id,
      text: "选择交易员或标的，按提示订阅专属提醒。发送 /list 管理已有订阅。", reply_markup: { inline_keyboard: keyboard } } };
  }
  const followBinding = !cb && /^\/start\s+bind_([\w-]{32})$/.exec(textInput);
  if (followBinding && chat.id! > 0) {
    const pending = await prepareFollowConfirmation(followBinding[1], id);
    return { reply: { method: "sendMessage", chat_id: id, text: pending ?
      `确认码 ${pending.code}。确认后，发起操作的浏览器可以访问此 Telegram 账号的模拟跟单记录。请只确认自己从「我的跟单」网页发起、且确认码一致的请求。` :
      "此绑定链接已失效。请从自己的跟单页面重新发起绑定。", ...(pending ? {
        reply_markup: { inline_keyboard: [[{ text: "确认绑定或找回", callback_data: pending.callback }]] },
      } : {}) } };
  }
  const followConfirmation = cb && /^fbind_([\w-]{32})\.([\w-]{22})$/.exec(textInput);
  if (cb && followConfirmation && chat.id! > 0) {
    const result = await authorizeFollowBinding(followConfirmation[1], followConfirmation[2], id, from.username);
    return { wake: result?.wake, reply: { method: "answerCallbackQuery", callback_query_id: cb.id, show_alert: true, text: result ?
      "跟单账号已关联。回到发起绑定的网页，即可查看记录。" : "此授权已失效。请从自己的跟单页面重新发起绑定。" } };
  }
  const login = !cb && /^\/start\s+hooks_([\w-]{1,58})$/.exec(textInput);
  if (login && chat.id! > 0) {
    const authorized = await authorizeNotificationLogin(login[1], id);
    return { reply: { method: "sendMessage", chat_id: id, text: authorized ?
      "已授权。请回到原来的网页，点击「完成授权，继续」。" : "这次授权已失效。请在网站重新生成登录链接。" } };
  }
  const tagged = !cb && /^\/start\s+sub_([a-z0-9_]+)-([0-9a-f-]{36})$/.exec(textInput);
  const { cmd, target, threshold } = parseAction(tagged ? "/start sub_"+tagged[1] : textInput, Boolean(cb));
  await prepareTelegramNotifications();
  const targetId = target?.slug ?? "";
  const mode = cmd === "open_notif" ? "all" : cmd === "close_notif" ? "off" : null;
  const username = typeof from.username === "string" ? from.username.slice(0,64) : null;
  const sqlite = d1();
  let results;
  if (sqlite) {
    const updateId = String(update.update_id);
    const queries = [
      st`INSERT INTO telegram_subscribers(chat_id,username) SELECT ${id},${username}
        WHERE NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${updateId})
        ON CONFLICT(chat_id) DO UPDATE SET username=excluded.username,is_active=1,updated_at=excluded.updated_at`,
    ];
    if (cmd === "sub") queries.push(st`INSERT INTO trader_subscriptions(chat_id,target_id) SELECT ${id},${targetId}
      WHERE NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${updateId}) ON CONFLICT DO NOTHING RETURNING target_id`);
    if (mode || cmd === "sub") {
      const nextMode = mode ?? "selected";
      queries.push(st`UPDATE telegram_subscribers SET notification_mode=${nextMode},notifications_since=strftime('%Y-%m-%dT%H:%M:%f000Z')
        WHERE chat_id=${id} AND notification_mode<>${nextMode} AND (${mode !== null} OR notification_mode='off')
          AND NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${updateId})`);
    }
    if (cmd === "open_notif") queries.push(st`INSERT INTO trader_subscriptions(chat_id,target_id,min_change_pct,cooldown_minutes)
      SELECT ${id},${allTradersTarget},'0',0 WHERE NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${updateId}) ON CONFLICT DO NOTHING`);
    if (cmd === "unsub") queries.push(st`DELETE FROM trader_subscriptions WHERE chat_id=${id} AND target_id=${targetId}
      AND NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${updateId})`);
    if (cmd === "threshold") queries.push(st`UPDATE trader_subscriptions SET min_change_pct=${String(threshold)} WHERE chat_id=${id}
      AND target_id=${targetId} AND NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${updateId})`);
    queries.push(st`INSERT INTO telegram_updates(update_id) VALUES (${updateId}) ON CONFLICT DO NOTHING RETURNING update_id`,
      st`SELECT u.notification_mode,s.target_id,s.min_change_pct,s.cooldown_minutes FROM telegram_subscribers u
        LEFT JOIN trader_subscriptions s ON s.chat_id=u.chat_id AND s.target_id IN (SELECT value FROM json_each(${JSON.stringify(subscriptionTargetIds)}))
        WHERE u.chat_id=${id} ORDER BY s.created_at,s.id`);
    results = (await sqlite.batch(queries)).map(result => result.results);
  } else {
    const sql = db();
    // Serialize actions from the same chat; Telegram can retry a previously handled update.
    const queries = [
      sql`SELECT pg_advisory_xact_lock(${id}::bigint)`,
      sql`INSERT INTO telegram_subscribers(chat_id,username)
        SELECT ${id}::bigint, ${username} WHERE NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${update.update_id})
        ON CONFLICT(chat_id) DO UPDATE SET username=EXCLUDED.username,is_active=true,updated_at=now()`,
    ];
    if (cmd === "sub") queries.push(sql`INSERT INTO trader_subscriptions(chat_id,target_id) SELECT ${id}::bigint,${targetId}
      WHERE NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${update.update_id}) ON CONFLICT DO NOTHING RETURNING target_id`);
    if (mode || cmd === "sub") {
      const nextMode = mode ?? "selected";
      queries.push(sql`UPDATE telegram_subscribers SET notification_mode=${nextMode}, notifications_since=now()
        WHERE chat_id=${id} AND notification_mode<>${nextMode} AND (${mode !== null} OR notification_mode='off')
        AND NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${update.update_id})`);
    }
    if (cmd === "open_notif") queries.push(sql`INSERT INTO trader_subscriptions(chat_id,target_id,min_change_pct,cooldown_minutes)
      SELECT ${id}::bigint,${allTradersTarget},0,0 WHERE NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${update.update_id})
      ON CONFLICT DO NOTHING`);
    if (cmd === "unsub") queries.push(sql`DELETE FROM trader_subscriptions WHERE chat_id=${id} AND target_id=${targetId}
      AND NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${update.update_id})`);
    if (cmd === "threshold") queries.push(sql`UPDATE trader_subscriptions SET min_change_pct=${threshold} WHERE chat_id=${id} AND target_id=${targetId}
      AND NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${update.update_id})`);
    queries.push(sql`INSERT INTO telegram_updates(update_id) VALUES(${update.update_id}) ON CONFLICT DO NOTHING RETURNING update_id`,
      sql`SELECT u.notification_mode,s.target_id,s.min_change_pct,s.cooldown_minutes FROM telegram_subscribers u
        LEFT JOIN trader_subscriptions s ON s.chat_id=u.chat_id AND s.target_id=ANY(${subscriptionTargetIds}::text[])
        WHERE u.chat_id=${id} ORDER BY s.created_at`);
    results = await sql.transaction(queries);
  }
  if (cmd === "sub" && tagged && results[sqlite ? 1 : 2]?.length) telegramConversion(tagged[2], targetId);
  const subscriptions = results.at(-1)!;
  const rows = subscriptions.filter(row => row.target_id !== null);
  const activeMode = subscriptions[0]?.notification_mode;
  const checkSubscriptions = cmd === "start" || cmd === "list";
  const wake = activeMode === "all" ? cmd === "open_notif" || checkSubscriptions :
    activeMode !== "off" && (cmd === "sub" ? rows.some(row => row.target_id === targetId) : checkSubscriptions && rows.length > 0);
  // A retry may still need to wake the old queue, but must not send a second reply.
  if (!results.at(-2)!.length) return wake ? { wake } : {};
  const row = rows.find(r => r.target_id === targetId);
  if (cb) return { reply: { method: "answerCallbackQuery", callback_query_id: cb.id, text: cmd === "unsub" ? "已取消订阅" :
    cmd === "threshold" ? (row ? `阈值已调整为 ${threshold}%` : "此订阅已取消") : "此按钮已失效" } };
  if (mode) {
    const text = mode === "all"
      ? "已开启全量通知。所有受监控交易员的开仓、加仓、减仓和平仓异动都会推送。发送 /close_notif 可关闭。"
      : "已关闭此聊天的仓位异动和模拟跟单提醒。发送 /open_notif 可重新开启全量通知。";
    return { wake, reply: { method: "sendMessage", chat_id: id, text } };
  }
  let text = `欢迎使用${siteName}。发送 /open_notif 接收全部交易员异动，/close_notif 关闭通知，/list 查看状态和专题订阅。`;
  let keyboard: Button[][] = [[{ text: "选择监控对象", url: appLink("/#topics") }], [{ text: "在聊天中查询仓位", switch_inline_query: "" }],
    [{ text: "配置 Webhook 通知", url: appLink("/notifications") }]];
  if (cmd === "list") {
    const status = activeMode === "all" ? "全量仓位异动通知已开启。" : activeMode === "off" ? "此聊天的自动通知已关闭。" : "";
    const subscriptions = rows.length ? "专题订阅（变动阈值 / 冷却时间）" : "你目前没有订阅专题。可以前往网站选择交易员或标的。";
    text = [status, subscriptions].filter(Boolean).join("\n");
    if (rows.length) keyboard = rows.map(r => {
      const name = targetById(r.target_id)?.name ?? r.target_id;
      return [{ text: `${name} · ${number.format(Number(r.min_change_pct))}% / ${r.cooldown_minutes} 分钟`, url: targetLink(r.target_id) }, { text: "退订", callback_data: "unsub_" + r.target_id }];
    });
  }
  if (cmd === "sub" && target && row) {
    text = activeMode === "all"
      ? `已保存「${target.name}」订阅。当前正在接收全量异动。发送 /list 可管理订阅。`
      : `已订阅「${target.name}」。仓位数量变动 ≥ ${number.format(Number(row.min_change_pct))}% 时通知，同一订阅冷却 ${row.cooldown_minutes} 分钟。发送 /list 可管理订阅。`;
    keyboard = [[{ text: "查看持仓详情页", url: targetLink(targetId) }],
      [10,20].map(n => ({ text: `调整阈值至 ${n}%`, callback_data: `threshold_${targetId}_${n}` })),
      [{ text: "取消订阅", callback_data: "unsub_" + targetId }]];
  }
  return { wake, reply: { method: "sendMessage", chat_id: id, text, reply_markup: { inline_keyboard: keyboard } } };
}
