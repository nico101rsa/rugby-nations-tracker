// Hand-confirmed final scores laid over a vendor that has the two sides'
// points the wrong way round.
//
// WHY. The 11th-place final of the 2026 Nations Championship (Italy v Fiji,
// Twickenham, Fri 27 Nov 2026 16:40 UTC) reached nations.json mirrored from
// the first point to the last: Fiji 7-0, 17-7 at half time, Fiji 23-21 at
// full time. Italy won 23-21 after leading 17-7 at the break (Federazione
// Italiana Rugby's match report: "gli Azzurri superano le Fiji 23-21 ...
// vantaggio 17-7"; RUGBY.com.au: "Italy edge Fiji ... to end seven-game
// losing streak"). api-sports had the sides swapped; ESPN was right from the
// first try, but its score was never "ahead" on both sides, so it was not taken
// (first written down here as "both vendors"; the recorded copies say
// otherwise). A user saw it on the Results tab
// at 07:17 Sydney time. It also banked the game for the South on the
// Hemisphere Shield card and the morning editions told it as a Fiji win.
// Since 27 Dec 2026 score-witness.mjs settles whose points a score is from the
// list of tries and kicks, so a row here is for what that list can't settle.
//
// HOW. Same key as kickoff-overrides.mjs and host-overrides.mjs:
//   key     "<UTC day of the vendor kickoff> <HOME>-<AWAY>", codes as
//           fixtures.json prints them; matched in either orientation.
//   vendor  { CODE: points, CODE: points } the wrong score as the vendor
//           has it, by team. The row applies only while the vendor still
//           says exactly this, so a vendor that corrects itself (or rescores
//           the game) wins, and applying the table twice changes nothing.
//   score   { CODE: points, CODE: points } the confirmed score, by team.
//   source  where it was confirmed.
// Scores are by team code, never home/away, so a row can't be written the
// wrong way round itself. score-overrides.test.mjs checks every row.
import { readFileSync, writeFileSync } from "node:fs";
import { utcDay } from "./kickoff-overrides.mjs";
import { API_SPORTS_CODE_BY_ID } from "./static-fixtures.mjs";

export const SCORE_OVERRIDES = {
  // 11th-place final. Confirmed Fri 27 Nov 2026 (Sat 28 Nov, Sydney time).
  "2026-11-27 ITA-FIJ": {
    vendor: { ITA: 21, FIJ: 23 },
    score: { ITA: 23, FIJ: 21 },
    source: "Federazione Italiana Rugby match report; RUGBY.com.au",
  },
  // Grand final. Confirmed Sun 29 Nov 2026 (Mon 30 Nov, Sydney time).
  // api-sports had it mirrored from 13-3 onwards (France led 20-3 at half
  // time); ESPN had it right, but the overlay never lifts a score that is
  // not "ahead" of the row on both sides, and at full time api-sports is the
  // record. Fans saw South Africa win the final.
  "2026-11-29 FRA-RSA": {
    vendor: { FRA: 34, RSA: 40 },
    score: { FRA: 40, RSA: 34 },
    source: "Sky Sports and ABC News match reports (Attissogbe try with the last play)",
  },
};

// A GAME ESPN HAS THE WRONG WAY ROUND WHILE IT IS BEING PLAYED (27 Dec 2026).
// The two tables above and HAND_FINALS (build-fixtures.mjs) need a final
// score, so a mirrored game stayed wrong on phones until full time. A row here
// turns ESPN's two sides round on every build, in play and at full time. It is
// for the games fixtures.json scores (ESPN is their only source: the Six
// Nations, the World Cup, tests and series), never a Nations Championship one.
//   key     "<UTC day of kickoff> <HOME>-<AWAY>", as above.
//   source  the live match report that shows who scored what. The other
//           vendor alone is not enough.
// A running burst picks a merged row up within three minutes (pickUpFixes in
// git-push-retry.mjs). If ESPN corrects itself the live check says so at once
// ("vendors-mirrored"): delete the row. Delete it a day after the game too.
export const SWAPPED_GAMES = {};

export const isSwapped = (home, away, iso, table = SWAPPED_GAMES) => {
  const day = utcDay(iso);
  return !!(table[`${day} ${home}-${away}`] ?? table[`${day} ${away}-${home}`]);
};

// buildFixtures' `scores` map ({ id: { home, away, … } }) with the swapped
// games turned round. `rows` are the fixtures the scores belong to.
export function unswapScores(scores, rows, { table = SWAPPED_GAMES, log = console.log } = {}) {
  const out = { ...scores };
  for (const f of rows ?? []) {
    const s = out[f.id];
    if (!s || !isSwapped(f.home?.code, f.away?.code, f.date, table)) continue;
    out[f.id] = { ...s, home: s.away, away: s.home };
    log(`swapped game: ${f.home.code} ${s.away}-${s.home} ${f.away.code} (ESPN has the sides the other way round)`);
  }
  return out;
}

// ESPN-SEEN MIRRORS. The grand final (France 40-34 South Africa, Sun 29 Nov
// 2026) was mirrored by api-sports alone: ESPN had it right all game. The
// live overlay (espn-live-overlay.mjs) now takes ESPN's score whenever it is
// the exact mirror of api-sports' (same two numbers, the other way round),
// and when ESPN calls such a game full time it writes a row here, in this
// table's own shape, so the sweeps after the burst (which rebuild from
// api-sports' raw games) keep the right score too. A hand row above wins over
// one kept here; a kept row is evidence from one vendor, not a confirmation,
// so the daily check confirms it from a match report and either copies it
// above or deletes it. Same rule as a hand row: it applies only while
// api-sports still says the recorded wrong score.
export const MIRROR_STORE = "scripts/score-mirrors.json";

export function loadScoreMirrors(path = MIRROR_STORE) {
  try {
    const t = JSON.parse(readFileSync(path, "utf8"));
    return t && typeof t === "object" && !Array.isArray(t) ? t : {};
  } catch {
    return {};
  }
}

// Every row in force: the kept mirrors, then the hand table over them.
export const allScoreOverrides = ({ path = MIRROR_STORE, hand = SCORE_OVERRIDES } = {}) => ({ ...loadScoreMirrors(path), ...hand });

// Pure. The store with one more mirror; same object when it is already kept.
export function recordMirror(store, { key, vendor, score }) {
  const row = { vendor, score, source: "ESPN at full time; api-sports had the exact mirror (not yet hand-confirmed)" };
  if (JSON.stringify(store?.[key]) === JSON.stringify(row)) return store;
  return { ...(store ?? {}), [key]: row };
}

export function saveMirror(entry, { path = MIRROR_STORE, log = console.log } = {}) {
  const before = loadScoreMirrors(path);
  const after = recordMirror(before, entry);
  if (after === before) return 0;
  writeFileSync(path, JSON.stringify(after, null, 2) + "\n");
  log(`[score-mirrors] kept ${entry.key}: ${JSON.stringify(entry.score)} (api-sports had ${JSON.stringify(entry.vendor)})`);
  return 1;
}

const rowFor = (a, b, day, table) => table[`${day} ${a}-${b}`] ?? table[`${day} ${b}-${a}`] ?? null;
const resultOf = (us, them) => (us > them ? "W" : us < them ? "L" : "D");

// One nations.json slim row (api-sports ids, home/away scores). Same object
// back when nothing applies. Only a finished row is corrected.
export function overrideNationsScore(row, { table = allScoreOverrides(), codeById = API_SPORTS_CODE_BY_ID } = {}) {
  if (row?.status?.short !== "FT") return row;
  const h = codeById[row.home?.id], a = codeById[row.away?.id];
  if (!h || !a || !row.date) return row;
  const o = rowFor(h, a, utcDay(row.date), table);
  if (!o || row.home.score !== o.vendor[h] || row.away.score !== o.vendor[a]) return row;
  return { ...row, home: { ...row.home, score: o.score[h] }, away: { ...row.away, score: o.score[a] } };
}

// Every row of a slim results array; logs each correction.
export function applyNationsScoreOverrides(rows, { table = allScoreOverrides(), log = console.log } = {}) {
  let changed = false;
  const out = rows.map((r) => {
    const o = overrideNationsScore(r, { table });
    if (o !== r) {
      changed = true;
      log(`score override applied: ${r.home.name} ${r.home.score}-${r.away.score} ${r.away.name} → ${o.home.score}-${o.away.score}`);
    }
    return o;
  });
  return changed ? out : rows;
}

// One team-events.json row (`last`) of team `code`: us/them/result. Same
// object back when nothing applies.
export function overrideTeamScore(row, code, { table = allScoreOverrides() } = {}) {
  const opp = row?.opponentCode;
  if (!code || !opp || !row.date || row.us == null || row.them == null) return row;
  const o = rowFor(code, opp, utcDay(row.date), table);
  if (!o || row.us !== o.vendor[code] || row.them !== o.vendor[opp]) return row;
  const us = o.score[code], them = o.score[opp];
  return { ...row, us, them, result: resultOf(us, them) };
}
