// Lays the announced games (seed-announced.mjs) over the COMMITTED
// team-events.json, with no vendor call.
//
// WHY THIS EXISTS. The rows reached fixtures.json two minutes after they were
// merged on Thu 3 Dec 2026, but each team's `next` is only rebuilt by "Team
// events", whose daily timer GitHub starts whenever it likes (that week:
// 20:02, 21:11, 03:46 and 09:10 Sydney time). The next morning South Africa's
// team page still read "3 Oct" as its next game, and Nico sent the
// screenshot. "Rebuild fixtures & calendars" now runs this after its build,
// so an edit to the seed reaches the Team page with the same push.
//
// It is the same pass "Team events" makes (mergeUpcoming), fed nothing new
// from ESPN: announced rows join, rows a vendor has since listed stand down,
// past rows drop, and a date entered by hand beats the vendor's (handDated). `updatedAt` is left alone: it says when the vendors were
// last read, and freshness checks read it that way. Nothing is written
// unless a team's list changed.

import { readFile, writeFile } from "node:fs/promises";
import { mergeUpcoming, standingSeeds } from "./fetch-team-events.mjs";

// Pure: the file with every team's `next` re-merged, or null when nothing moved.
export function layAnnounced(file, opts = {}) {
  if (!file?.teams) return null;
  const before = JSON.stringify(file.teams);
  const teams = mergeUpcoming(structuredClone(file.teams), {}, { log: () => {}, ...opts });
  return JSON.stringify(teams) === before ? null : { ...file, teams };
}

async function main() {
  // fixtures.json was built a step earlier in the same job; its standing
  // competition seeds carry the hand-entered dates (handDated).
  const out = layAnnounced(JSON.parse(await readFile("team-events.json", "utf8")), { seeded: await standingSeeds() });
  if (!out) return console.log("team-events.json: announced games already in step");
  await writeFile("team-events.json", JSON.stringify(out, null, 1) + "\n");
  const seeded = Object.entries(out.teams)
    .map(([code, t]) => [code, t.next.filter((e) => String(e.id).startsWith("seed-")).length])
    .filter(([, n]) => n);
  console.log(`team-events.json: announced games laid over next — ${seeded.map(([c, n]) => `${c}:${n}`).join(" ") || "none standing"}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
