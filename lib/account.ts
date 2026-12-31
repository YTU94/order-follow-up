export type TelegramProfile = {
  displayName: string; username: string | null; firstName: string | null; avatarInitial: string;
  telegramBound: true; telegramActive: boolean; lastLoginAt: string | null;
};

export type AccountView = {
  state: "anonymous" | "guest" | "authenticated";
  user: TelegramProfile | null;
  assets: { webhooks: number; tgMode: "all" | "selected" | "off" | null; tgTopics: number; openFollows: number };
};

export const anonymousAccount: AccountView = {
  state: "anonymous", user: null, assets: { webhooks: 0, tgMode: null, tgTopics: 0, openFollows: 0 },
};

export function telegramNames(username: unknown, firstName: unknown) {
  return {
    username: typeof username === "string" && /^[A-Za-z0-9_]{1,64}$/.test(username) ? username : null,
    firstName: typeof firstName === "string" ? Array.from(firstName.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()).slice(0, 64).join("") || null : null,
  };
}

export function telegramProfile(row: Record<string, unknown>): TelegramProfile {
  const { username, firstName } = telegramNames(row.tg_username, row.tg_first_name);
  return {
    displayName: username ? "@" + username : firstName || "Telegram 用户",
    username, firstName, avatarInitial: Array.from(username || firstName || "T")[0].toUpperCase(),
    telegramBound: true, telegramActive: row.is_tg_active === 1 || row.is_tg_active === true,
    lastLoginAt: typeof row.last_login_at === "string" ? row.last_login_at : null,
  };
}
