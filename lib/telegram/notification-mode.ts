import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../db.ts";
import { d1 } from "../d1.ts";

let schema: Promise<void> | undefined;

export function prepareTelegramNotifications() {
  if (d1()) return;
  return schema ??= (async () => {
    const sql = db();
    const [row] = await sql`SELECT EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('telegram_subscribers')
        AND attname='notification_mode' AND NOT attisdropped
    ) AS ready`;
    if (!row.ready) await sql.query(await readFile(join(process.cwd(), "db/014-telegram-notification-modes.sql"), "utf8"));
  })().catch(error => { schema = undefined; throw error; });
}
