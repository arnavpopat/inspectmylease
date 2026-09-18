/**
 * The free view of the findings: how many, at each severity, and nothing
 * else. No headline, no category, no teaser.
 *
 * A reader learns how much is wrong and how badly, which is what tells them
 * whether to care. Which clauses, and what they say, is the product — the
 * server decides that in gate.ts and never sends a finding here.
 */
import { LEVEL_NOUN, LEVEL_ORDER } from "@/lib/report";
import type { LevelCounts } from "@inspectmylease/engine";

export function Tally({ counts }: { counts: LevelCounts | undefined }) {
  const rows = LEVEL_ORDER.map((level) => ({ level, n: counts?.[level] ?? 0 })).filter((r) => r.n > 0);
  if (rows.length === 0) return null;

  return (
    <ul className="tally">
      {rows.map(({ level, n }) => (
        <li key={level} className={level}>
          <span className="swatch" />
          <span className="n">{n}</span>
          <span className="what">{LEVEL_NOUN[level][n === 1 ? 0 : 1]}</span>
        </li>
      ))}
    </ul>
  );
}
