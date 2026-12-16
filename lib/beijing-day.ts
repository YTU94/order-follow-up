export const dayMs = 86_400_000;
const offset = 8 * 60 * 60_000;

export function beijingDate(at: number) {
  return new Date(at + offset).toISOString().slice(0, 10);
}

export function beijingMidnight(at: number) {
  return Math.floor((at + offset) / dayMs) * dayMs - offset;
}
