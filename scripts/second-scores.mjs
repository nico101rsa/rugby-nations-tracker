// The score of a game ESPN has gone quiet on, from the second vendor.
//
// fixtures.json takes every live score from ESPN: the Six Nations, the World
// Cup, tests and series have no other source. If ESPN stops answering in the
// middle of a game, or never listed it, phones had nothing until it came back.
// api-sports carries the same internationals (league 51 is the Six Nations) at
// 100 calls a day, so "Live Test check" reads it every few minutes while a game
// is on and, when ESPN has no state for one, keeps its score here:
//
//   scripts/second-scores.json   { "<UTC day> <HOME>-<AWAY>": { home, away, live, at } }
//
// An entry with `over: [home, away]` replaces a score as well (28 Dec 2026): ESPN
// answered and was wrong or had stopped, and the live check settled it. It
// applies only while the row still shows exactly that score, so a source that
// moves on or corrects itself wins at once.
//
// build-fixtures lays it over a row that has no score of its own, so ESPN
// always wins the moment it is back. A live score is used for 20 minutes after
// it was read, so a stale one can never sit on a phone; a full time stays.
// Written only by live-check-run.mjs. Don't hand-edit it: a confirmed final
// ESPN never supplies goes in HAND_FINALS (build-fixtures.mjs).

import { readFile } from "node:fs/promises";
import { utcDay } from "./kickoff-overrides.mjs";

export const SECOND_STORE = "scripts/second-scores.json";
export const FRESH_MS = 20 * 60000;
const REREAD_MS = 10 * 60000;    // re-stamp an unchanged score at most this often: each write is a Pages build
const KEEP_MS = 3 * 86400000;
const KEEP_FINAL_MS = 60 * 86400000;   // a game ESPN never lists has its result only here

export const secondKey = (f) => `${utcDay(f.date)} ${f.home.code}-${f.away.code}`;

export async function loadSecondScores(path = SECOND_STORE) {
  try {
    const t = JSON.parse(await readFile(path, "utf8"));
    return t && typeof t === "object" && !Array.isArray(t) ? t : {};
  } catch {
    return {};
  }
}

// Pure. The store with these games' states ({ game, state: { live, final, h, a }, over })
// in it and old games out; the same object when nothing worth writing moved.
export function keepSecond(store, entries, nowMs = Date.now()) {
  const out = {};
  let moved = false;
  for (const [k, v] of Object.entries(store ?? {})) {
    if (nowMs - Date.parse(v.at) < (v.live ? KEEP_MS : KEEP_FINAL_MS)) out[k] = v;
    else moved = true;
  }
  for (const { game, state, over } of entries) {
    const key = secondKey(game), was = out[key];
    const next = { home: state.h, away: state.a, live: !!state.live, ...(over ? { over: [over.h, over.a] } : {}), at: new Date(nowMs).toISOString() };
    const same = was && was.home === next.home && was.away === next.away && was.live === next.live && String(was.over) === String(next.over);
    if (same && (!next.live || nowMs - Date.parse(was.at) < REREAD_MS)) continue;
    out[key] = next;
    moved = true;
  }
  return moved ? out : store;
}

// Pure. Rows with no score of their own take the stored one; so does a row still
// showing the score an entry was made to replace.
export function laySecondScores(rows, store, { nowMs = Date.now(), log = console.log } = {}) {
  if (!store || !Object.keys(store).length) return rows;
  return rows.map((f) => {
    if (!f.home?.code || !f.away?.code || !f.date) return f;
    const s = store[secondKey(f)];
    if (!s || (s.live && nowMs - Date.parse(s.at) > FRESH_MS)) return f;
    // A full time never gives way to a running score.
    if (f.homeScore != null && !(s.over && f.homeScore === s.over[0] && f.awayScore === s.over[1] && (f.status?.live || !s.live))) return f;
    log(`second vendor's score: ${f.home.code} ${s.home}-${s.away} ${f.away.code}${s.live ? " (in play)" : ""}`);
    const { status, ...rest } = f;
    return { ...rest, homeScore: s.home, awayScore: s.away, ...(s.live ? { status: { short: "LIVE", live: true } } : {}) };
  });
}
