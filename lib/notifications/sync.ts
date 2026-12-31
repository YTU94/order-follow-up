import { notificationProviders } from "./providers.ts";
import { requireD1, statement as st } from "../d1.ts";
import { notificationDeviceAccount } from "./auth.ts";
import { decryptCredentials, encryptCredentials, hashCredentials } from "./credentials.ts";
import { readNotificationCookie } from "./http.ts";

// Credentials are bound to both owner and provider. Keep channel IDs, revisions and queued deliveries intact.
export async function syncDeviceChannels(request: Request, chat: string) {
  const device = notificationDeviceAccount(readNotificationCookie(request, "device"));
  if (!device) return;
  const db = requireD1();
  const channels = await db.query(st`SELECT CAST(id AS TEXT) AS id,provider,credentials,revision FROM notification_channels
    WHERE chat_id=${device} AND provider NOT IN (SELECT provider FROM notification_channels WHERE chat_id=${chat})`);
  // A channel may have several targets. Move all of them or leave the provider on this device.
  const changes = [];
  for (const provider of notificationProviders) {
    const rows = channels.filter(row => row.provider === provider);
    try {
      changes.push(...rows.map(({ id, credentials, revision }) => {
        const value = decryptCredentials(credentials, device, provider);
        return [id, revision, encryptCredentials(value, chat, provider), hashCredentials(value, chat, provider)];
      }));
    } catch {
      // An unreadable legacy credential must not prevent signing in or moving other providers.
      continue;
    }
  }
  if (!changes.length) return;
  await db.batch([
    st`INSERT INTO notification_accounts(chat_id) VALUES(${chat}) ON CONFLICT DO NOTHING`,
    st`WITH items AS MATERIALIZED (SELECT value->>0 AS id,value->>1 AS revision,value->>2 AS sealed,value->>3 AS digest
        FROM json_each(${JSON.stringify(changes)})),
      eligible AS MATERIALIZED (SELECT provider FROM notification_channels c
        LEFT JOIN items i ON c.id=CAST(i.id AS INTEGER) AND c.revision=i.revision
        WHERE c.chat_id=${device} AND provider NOT IN (SELECT provider FROM notification_channels WHERE chat_id=${chat})
        GROUP BY provider HAVING count(i.id)=count(*))
      UPDATE notification_channels SET chat_id=${chat},credentials=i.sealed,credential_hash=i.digest FROM items i
      WHERE notification_channels.id=CAST(i.id AS INTEGER) AND chat_id=${device} AND provider IN (SELECT provider FROM eligible)`,
  ]);
}
