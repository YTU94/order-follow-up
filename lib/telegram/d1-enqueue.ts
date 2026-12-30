import { d1Timestamp, statement as st } from "../d1.ts";
import type { Alert } from "./events.ts";
import { allTradersTarget } from "./targets.ts";

export function enqueueD1(telegram: Alert[], webhooks: Alert[], exits: Alert[], prior?: { account: string; at: string | null }) {
  const data = (events: Alert[]) => JSON.stringify(events.map(event => ({
    at: d1Timestamp(event.at), eventKey: event.eventKey, targetId: event.targetId, payload: event,
  })));
  const account = prior?.account ?? null, observed = prior?.at ?? null;
  return [
    st`INSERT INTO telegram_deliveries(subscription_id,event_key,event,occurred_at)
      SELECT s.id,e.value->>'eventKey',e.value->'payload',e.value->>'at'
      FROM json_each(${data(telegram)}) e JOIN trader_subscriptions s ON s.target_id=e.value->>'targetId'
      JOIN telegram_subscribers u ON u.chat_id=s.chat_id AND u.is_active
      WHERE u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END
        AND e.value->>'at'>=max(s.created_at,u.notifications_since)
        AND (${account} IS NULL OR (SELECT observed_at FROM telegram_observations WHERE account=${account}) IS ${observed})
      ON CONFLICT DO NOTHING`,
    st`INSERT INTO notification_deliveries(channel_id,revision,event_key,event,occurred_at)
      SELECT c.id,c.revision,e.value->>'eventKey',e.value->'payload',e.value->>'at'
      FROM json_each(${data(webhooks)}) e JOIN notification_channels c ON c.target_id=e.value->>'targetId'
      WHERE e.value->>'at'>=max(c.created_at,strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 minutes'))
        AND (${account} IS NULL OR (SELECT observed_at FROM telegram_observations WHERE account=${account}) IS ${observed})
      ON CONFLICT DO NOTHING`,
    st`INSERT INTO follow_exit_deliveries(follow_id,event_key,event,occurred_at)
      SELECT f.id,e.value->>'eventKey',e.value->'payload',e.value->>'at' FROM json_each(${data(exits)}) e
      JOIN user_follows f ON (f.trader_id,f.symbol,f.side)=(e.value->>'$.payload.traderId',e.value->>'$.payload.symbol',e.value->>'$.payload.side')
      JOIN users u ON u.id=f.user_id AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
      LEFT JOIN telegram_subscribers s ON s.chat_id=u.tg_chat_id
      WHERE f.status='OPEN' AND f.notify_on_exit AND s.notification_mode IS DISTINCT FROM 'off'
        AND (e.value->>'$.payload.action'='平仓' OR (e.value->>'$.payload.action'='减仓' AND e.value->>'$.payload.changePct'<=-50))
        AND e.value->>'at'>=max(f.created_at,COALESCE(s.notifications_since,'-infinity'),strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 minutes'))
        AND (${account} IS NULL OR (SELECT observed_at FROM telegram_observations WHERE account=${account}) IS ${observed})
      ON CONFLICT DO NOTHING`,
  ];
}
