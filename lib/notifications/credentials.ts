import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { NotificationCredentials, NotificationProvider } from "./providers.ts";

export function notificationKey(key = process.env.NOTIFICATION_CREDENTIALS_KEY): Buffer | null {
  return key && /^[a-f0-9]{64}$/i.test(key) ? Buffer.from(key, "hex") : null;
}

function keyFor(purpose: string, key = notificationKey()) {
  if (!key) throw new Error("Notification key unavailable");
  return createHmac("sha256", key).update(`position-watch/notifications/${purpose}/v1`).digest();
}

export function signNotificationToken(purpose: "pair" | "proof" | "session" | "device", value: string) {
  return createHmac("sha256", keyFor(purpose)).update(value).digest("base64url");
}

function identity(chatId: string, provider: NotificationProvider) {
  return `${chatId}/${provider}`;
}

export function hashCredentials(credentials: NotificationCredentials, chatId: string, provider: NotificationProvider, key = notificationKey()) {
  return createHmac("sha256", keyFor("credentials-hash", key))
    .update(identity(chatId, provider)).update("\0").update(JSON.stringify(credentials)).digest("hex");
}

export function encryptCredentials(credentials: NotificationCredentials, chatId: string, provider: NotificationProvider, key = notificationKey()) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor("credentials", key), nonce);
  cipher.setAAD(Buffer.from(identity(chatId, provider)));
  const data = Buffer.concat([cipher.update(JSON.stringify(credentials), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64url");
}

export function decryptCredentials(ciphertext: string, chatId: string, provider: NotificationProvider, key = notificationKey()): NotificationCredentials {
  const bytes = Buffer.from(ciphertext, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", keyFor("credentials", key), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(identity(chatId, provider)));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
}
