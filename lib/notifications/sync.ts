import { requireD1, statement as st } from "../d1.ts";
import { decryptCredentials, encryptCredentials, hashCredentials } from "./credentials.ts";

// Prepare outside D1 but commit the whole device in the same batch as the paired login.
export async function deviceChannelMerge(device: string | null, chat: string) {
  if (!device) return [];
  const rows = await requireD1().query(st`SELECT CAST(id AS TEXT) AS id,provider,credentials,revision FROM notification_channels
    WHERE chat_id=${device} AND provider NOT IN (SELECT provider FROM notification_channels WHERE chat_id=${chat})`);
  const changes = rows.map(({ id, provider, credentials, revision }) => {
    let value;
    try {
      value = decryptCredentials(credentials, device, provider);
    } catch {
      // Preserve the locked record for replacement. Its old ciphertext cannot send as the new owner.
      return [id, revision, credentials, ""];
    }
    return [id, revision, encryptCredentials(value, chat, provider), hashCredentials(value, chat, provider)];
  });
  return [
    // Cloud wins for the entire provider. Its guest deliveries and staged keys cascade with the channel.
    st`DELETE FROM notification_channels WHERE chat_id=${device}
        AND provider IN (SELECT provider FROM notification_channels WHERE chat_id=${chat}) RETURNING provider`,
    st`DELETE FROM notification_rotation WHERE channel_id IN (SELECT id FROM notification_channels WHERE chat_id=${device})`,
    st`DELETE FROM notification_accounts WHERE chat_id=${device}`,
    // A new or edited row has no matching ciphertext. NOT NULL then rolls back the batch for retry.
    st`WITH items AS MATERIALIZED (SELECT CAST(value->>0 AS INTEGER) AS id,value->>1 AS revision,
          value->>2 AS sealed,value->>3 AS digest FROM json_each(${JSON.stringify(changes)}))
      UPDATE notification_channels AS c SET chat_id=${chat},(credentials,credential_hash)=(
        SELECT sealed,digest FROM items WHERE items.id=c.id AND items.revision=c.revision)
      WHERE chat_id=${device} RETURNING provider`,
  ];
}
