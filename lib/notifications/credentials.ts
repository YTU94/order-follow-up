import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { NotificationCredentials, NotificationProvider } from "./providers.ts";

function readKey(key: string | undefined): Buffer | null {
  return key && /^[a-f0-9]{64}$/i.test(key) ? Buffer.from(key, "hex") : null;
}

// Only the legacy host has both keys. Workers have the new key alone.
export function notificationKey() {
  return readKey(process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT ?? process.env.NOTIFICATION_CREDENTIALS_KEY);
}

export function verificationKeys() {
  const active = notificationKey();
  if (!active) return [];
  const old = process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT && readKey(process.env.NOTIFICATION_CREDENTIALS_KEY);
  return old ? [active, old] : [active];
}

function keyFor(purpose: string, key = notificationKey()) {
  if (!key) throw new Error("Notification key unavailable");
  return createHmac("sha256", key).update(`position-watch/notifications/${purpose}/v1`).digest();
}

export function signNotificationToken(purpose: "pair" | "proof" | "session" | "device", value: string, key = notificationKey()) {
  return createHmac("sha256", keyFor(purpose, key)).update(value).digest("base64url");
}

function identity(chatId: string, provider: NotificationProvider) {
  return `${chatId}/${provider}`;
}

export function hashCredentials(credentials: NotificationCredentials, chatId: string, provider: NotificationProvider) {
  return createHmac("sha256", keyFor("credentials-hash"))
    .update(identity(chatId, provider)).update("\0").update(JSON.stringify(credentials)).digest("hex");
}

export function encryptCredentials(credentials: NotificationCredentials, chatId: string, provider: NotificationProvider) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor("credentials"), nonce);
  cipher.setAAD(Buffer.from(identity(chatId, provider)));
  const data = Buffer.concat([cipher.update(JSON.stringify(credentials), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64url");
}

export function decryptCredentials(ciphertext: string, chatId: string, provider: NotificationProvider): NotificationCredentials {
  const [current, previous] = verificationKeys();
  if (!current) throw new Error("Notification key unavailable");
  try {
    return openCredentials(ciphertext, chatId, provider, current);
  } catch (error) {
    if (!previous) throw error;
    return openCredentials(ciphertext, chatId, provider, previous);
  }
}

function openCredentials(ciphertext: string, chatId: string, provider: NotificationProvider, key: Buffer) {
  const bytes = Buffer.from(ciphertext, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", keyFor("credentials", key), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(identity(chatId, provider)));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const saved = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
  if (provider === "dingtalk" && !saved.url && saved.webhook) saved.url = saved.webhook;
  return saved;
}
