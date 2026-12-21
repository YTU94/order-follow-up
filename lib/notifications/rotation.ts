import { db } from "../db.ts";
import { recoveryDigest } from "../follows/identity.ts";
import { decryptCredentials, encryptCredentials, hashCredentials, notificationKey } from "./credentials.ts";
import type { NotificationProvider } from "./providers.ts";

export function reencryptChannel(row: { chat_id: string; provider: NotificationProvider; credentials: string; credential_hash: string }, next: Buffer) {
  const id = String(row.chat_id);
  const plain = decryptCredentials(row.credentials, id, row.provider);
  if (hashCredentials(plain, id, row.provider) !== row.credential_hash) throw new Error("Channel hash mismatch");
  const credentials = encryptCredentials(plain, id, row.provider, next);
  const hash = hashCredentials(plain, id, row.provider, next);
  if (hashCredentials(decryptCredentials(credentials, id, row.provider, next), id, row.provider, next) !== hash)
    throw new Error("Channel round trip failed");
  return { credentials, hash };
}

// Only the current owner has both keys. Never publish plaintext or replace the live ciphertext here.
export async function stageRotation() {
  const current = notificationKey();
  const next = notificationKey(process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT ?? "");
  if (!current || !next || current.equals(next)) return;
  const sql = db();
  const [channels, users] = await sql.transaction([
    sql`SELECT c.id,c.chat_id,c.provider,c.credentials,c.credential_hash,c.revision FROM notification_channels c
      WHERE NOT EXISTS (SELECT FROM notification_rotation r WHERE r.channel_id=c.id AND r.revision=c.revision) LIMIT 20`,
    sql`SELECT id,recovery_digest FROM users WHERE recovery_digest_alt IS NULL AND merged_into IS NULL LIMIT 20`,
  ], { readOnly: true });
  const changes = channels.map(row => {
    const { credentials, hash } = reencryptChannel(row as Parameters<typeof reencryptChannel>[0], next);
    return sql`INSERT INTO notification_rotation(channel_id,revision,credentials,credential_hash)
      SELECT id,revision,${credentials},${hash} FROM notification_channels
      WHERE id=${row.id} AND revision=${row.revision} AND credential_hash=${row.credential_hash}
      ON CONFLICT(channel_id) DO UPDATE SET revision=excluded.revision,credentials=excluded.credentials,
        credential_hash=excluded.credential_hash WHERE notification_rotation.revision<>excluded.revision`;
  });
  for (const row of users) {
    if (recoveryDigest(row.id) !== row.recovery_digest) throw new Error("Recovery digest mismatch");
    changes.push(sql`UPDATE users SET recovery_digest_alt=${recoveryDigest(row.id, next)}
      WHERE id=${row.id} AND recovery_digest=${row.recovery_digest} AND recovery_digest_alt IS NULL AND merged_into IS NULL`);
  }
  if (changes.length) await sql.transaction(changes);
}
