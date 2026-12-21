export const defaultDingTalkKeyword = "DT";
export const maxDingTalkKeywordLength = 64;

export function dingTalkKeyword(value: unknown = defaultDingTalkKeyword) {
  if (typeof value !== "string" || value.length > maxDingTalkKeywordLength || /[\p{Cc}\u2028\u2029]/u.test(value)) return null;
  return value.trim() || defaultDingTalkKeyword;
}
