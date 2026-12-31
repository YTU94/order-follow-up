import { createHmac } from "node:crypto";
import type { Profile } from "./catalog.ts";
import { round2 } from "./numbers.ts";
import { requireD1, d1Timestamp, statement as st } from "./d1.ts";
import { followTarget, followUnit, type FollowTarget } from "./position-follow.ts";
import { readTraderPositions } from "./trader-archive.ts";

export async function currentFollowTarget(profile: Profile, ref: string) {
  const reading = await readTraderPositions(profile, "current");
  if (reading.state !== "fresh") return null;
  for (const position of reading.snapshot.positions) {
    const target = followTarget(profile.platform, position);
    if (target?.ref === ref) return target;
  }
  return null;
}

// The verification payload allows at most 24 fractional digits per exchange amount.
function verifiedAmounts(amounts: { quantity: string; entry: string }[]) {
  const fixed = (text: string) => {
    const [whole, fraction = ""] = text.split(".");
    return BigInt(whole + fraction.padEnd(24,"0"));
  };
  const cent = 10n ** 22n;
  const store = (amount: bigint) => {
    const cents = (amount + cent / 2n) / cent;
    const display = `${cents / 100n}.${String(cents % 100n).padStart(2,"0")}`.replace(/\.?0+$/, "");
    if (amount === cents * cent) return [display || "0", null] as const;
    const digits = String(amount).padStart(25,"0").replace(/0+$/, "");
    const scale = Math.max(0, 24 - (String(amount).padStart(25,"0").length - digits.length));
    return [display || "0", JSON.stringify([BigInt(digits).toString(), scale])] as const;
  };
  let quantity = 0n, weighted = 0n;
  for (const row of amounts) {
    const units = fixed(row.quantity);
    quantity += units;
    weighted += units * fixed(row.entry);
  }
  if (quantity <= 0n || weighted <= 0n) throw Error("Invalid verified position amounts");
  return { quantity: store(quantity), entry: store((weighted + quantity / 2n) / quantity) };
}

export async function savePositionFollow(profile: Profile, target: FollowTarget, uid: string,
  amounts: { quantity: string; entry: string }[], verifiedAt: Date) {
  const digest = createHmac("sha256", process.env.CRON_SECRET!).update(`position-follow/${target.platform}/${uid}`).digest("hex");
  const unit = followUnit(target);
  const receipt = (value: string) => String(round2(Number(value)) || "<0.01");
  const sqlite = requireD1();
  const { quantity: [quantity, quantityTicks], entry: [entry, entryTicks] } = verifiedAmounts(amounts);
  const [, result] = await sqlite.batch([
    st`INSERT INTO position_follow_verifications(platform,uid_digest,trader_key,position_ref,instrument,side,quantity,quantity_unit,
          entry_price,verified_at,quantity_ticks,entry_ticks)
        VALUES (${target.platform},${digest},${profile.key},${target.ref},${target.instrument},${target.side},${quantity},${unit},${entry},
          ${d1Timestamp(verifiedAt.toISOString())},${quantityTicks},${entryTicks})
        ON CONFLICT(platform,uid_digest,trader_key,position_ref) DO UPDATE SET quantity=excluded.quantity,
          quantity_ticks=excluded.quantity_ticks,entry_price=excluded.entry_price,entry_ticks=excluded.entry_ticks,verified_at=excluded.verified_at
        WHERE excluded.verified_at>=position_follow_verifications.verified_at`,
    st`SELECT quantity,entry_price AS entry,verified_at FROM position_follow_verifications
        WHERE platform=${target.platform} AND uid_digest=${digest} AND trader_key=${profile.key} AND position_ref=${target.ref}`,
  ]);
  const saved = result.results[0];
  return { quantity: receipt(saved.quantity), entry: receipt(saved.entry), unit, verifiedAt: new Date(saved.verified_at).toISOString() };
}
