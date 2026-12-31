import { fromTicks, storedPrice } from "../market-storage.ts";
import { requireD1, d1Json, statement as st } from "../d1.ts";
import type { FollowCount, FollowOverview, FollowSide, SimulatedFollow } from "./types.ts";

const pageSize = 60;
export const emptyFollowOverview: FollowOverview = { signedIn: false, telegramBound: false, telegramActive: false, follows: [] };
export const followCountsTtl = 60;

type StoredFollow = { entry_ticks?: [string, number] | null; exit_ticks?: [string, number] | null; id: string; trader_id: string; symbol: string; side: FollowSide; entry_price: number; virtual_margin: number;
  notify_on_exit: boolean; status: SimulatedFollow["status"]; created_at: string; closed_at: string | null; exit_price: number | null };

export function followId(input: unknown): input is string {
  return typeof input === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input);
}

export async function followOverview(userId: string, cursor?: string): Promise<FollowOverview> {
  const sqlite = requireD1();
  let row;
  const [account, records] = await sqlite.batch([
    st`SELECT tg_chat_id IS NOT NULL AS telegram_bound,is_tg_active AS telegram_active FROM users
        WHERE id=${userId} AND merged_into IS NULL`,
    st`SELECT f.id,trader_id,symbol,side,entry_price,entry_ticks,exit_ticks,virtual_margin,notify_on_exit,status,f.created_at,closed_at,exit_price
        FROM user_follows f JOIN users u ON u.id=f.user_id AND u.merged_into IS NULL WHERE f.user_id=${userId}
          AND (${cursor ?? null} IS NULL OR (f.status,f.created_at,f.id)<(
            SELECT status,created_at,id FROM user_follows WHERE user_id=${userId} AND id=${cursor ?? null}))
        ORDER BY status DESC,f.created_at DESC,f.id DESC LIMIT ${pageSize + 1}`,
  ]);
  if (account.results[0]) row = { telegram_bound: Boolean(account.results[0].telegram_bound),
    telegram_active: Boolean(account.results[0].telegram_active), follows: records.results.map(record => ({
      ...record, entry_price: Number(record.entry_price), exit_price: record.exit_price === null ? null : Number(record.exit_price),
      entry_ticks: d1Json(record.entry_ticks), exit_ticks: d1Json(record.exit_ticks), virtual_margin: Number(record.virtual_margin),
      notify_on_exit: Boolean(record.notify_on_exit),
    })) };
  if (!row) return emptyFollowOverview;
  const rows = row.follows as StoredFollow[];
  const follows = rows.slice(0, pageSize).map(row => ({
    id: row.id, traderId: row.trader_id, symbol: row.symbol, side: row.side, entryPrice: row.entry_ticks ? fromTicks(row.entry_ticks) : row.entry_price,
    virtualMargin: row.virtual_margin, notifyOnExit: row.notify_on_exit, status: row.status,
    createdAt: new Date(row.created_at).toISOString(), closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    exitPrice: row.exit_ticks ? fromTicks(row.exit_ticks) : row.exit_price,
  }));
  return { signedIn: true, telegramBound: row.telegram_bound, telegramActive: row.telegram_bound && row.telegram_active, follows,
    ...(rows.length > pageSize ? { nextCursor: follows.at(-1)?.id } : {}) };
}

export async function createSimulatedFollow(userId: string, data: {
  traderId: string; ref: string; symbol: string; side: FollowSide; price: number; margin: number; notify: boolean;
}) {
  const sqlite = requireD1();
  const [price, ticks] = storedPrice(data.price);
  const [margin] = storedPrice(data.margin);
  const [saved, owner] = await sqlite.batch([
    st`INSERT INTO user_follows(id,user_id,trader_id,position_ref,symbol,side,entry_price,entry_ticks,virtual_margin,notify_on_exit)
        SELECT ${crypto.randomUUID()},id,${data.traderId},${data.ref},${data.symbol},${data.side},${price},${ticks},${margin},${data.notify}
        FROM users WHERE id=${userId} AND merged_into IS NULL
        ON CONFLICT(user_id,trader_id,symbol,side) WHERE status='OPEN' DO NOTHING RETURNING id`,
    st`SELECT id FROM users WHERE id=${userId} AND merged_into IS NULL`,
  ]);
  return owner.results[0] ? { createdId: saved.results[0]?.id ?? null } : null;
}

export async function simulatedFollowForClose(userId: string, follow: string) {
  const sqlite = requireD1();
  const [row] = await sqlite.query(st`SELECT f.trader_id,f.symbol,f.side,f.status FROM user_follows f
    JOIN users u ON u.id=f.user_id AND u.merged_into IS NULL WHERE f.user_id=${userId} AND f.id=${follow}`);
  return row;
}

export async function closeSimulatedFollow(userId: string, follow: string, price: number | null) {
  const sqlite = requireD1();
  const [exit, ticks] = price === null ? [null, null] : storedPrice(price);
  await sqlite.query(st`UPDATE user_follows SET status='CLOSED',closed_at=strftime('%Y-%m-%dT%H:%M:%f000Z'),
      exit_price=${exit},exit_ticks=${ticks} WHERE id=${follow} AND user_id=${userId} AND status='OPEN'
      AND EXISTS (SELECT 1 FROM users WHERE id=${userId} AND merged_into IS NULL)`);
}

export async function publicFollowCounts() {
  const sqlite = requireD1();
  const rows = await sqlite.query(st`SELECT trader_id,symbol,side,count(*) AS count
    FROM user_follows WHERE status='OPEN' GROUP BY trader_id,symbol,side`);
  const counts: FollowCount[] = rows.map(row => ({ traderId: row.trader_id, symbol: row.symbol, side: row.side, count: row.count }));
  return { counts, expiresAt: Date.now() + followCountsTtl * 1000 };
}
