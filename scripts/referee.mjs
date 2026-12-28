// The third voice: who is right when ESPN and api-sports disagree, or when
// neither has the score.
//
// WHY. Nico, Mon 28 Dec 2026: "you would need to fix it while the live games are
// on and i am sleeping. that is the whole point why is missed the issue with the
// final". Until then six kinds of fault were left for "a person or Claude", and
// most Six Nations games kick off between 1 and 4 AM Sydney time. Two sources
// that differ can't settle anything between them; a third one can.
//
// SportsAPI Pro is that third one: it already feeds the Team pages (same key,
// same free 100 calls a day), it shares nothing with the other two, and one
// call returns every game of a day with its running score. It is asked only
// while a fault needs it, and never as the source of an ordinary score.
//
// refereeStates() and sideBy() are pure; makeReferee() does the asking.

import { trackedCodeFor, vendorEvents } from "./fetch-team-events.mjs";

const URL_BASE = "https://api.sportsapipro.com/v2/rugby/api/schedule";
export const MAX_ASKS = 40;          // a run: the Team pages' nightly job needs about 25 of the day's 100
export const HEARD_MS = 10 * 60000;  // an answer older than this says nothing about a game in play

const n = (s) => {
  const v = s == null ? null : typeof s === "object" ? s.current ?? s.display ?? null : s;
  return v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
};

// The vendor's day -> [{ date, home, away, live, final, h, a }], the shape the
// live check reads the other two in.
export function refereeStates(events) {
  const out = [];
  for (const e of Array.isArray(events) ? events : []) {
    if ([e.homeTeam, e.awayTeam].some((t) => t?.gender === "F")) continue;
    const home = trackedCodeFor(e.homeTeam?.name), away = trackedCodeFor(e.awayTeam?.name);
    const h = n(e.homeScore), a = n(e.awayScore), type = String(e.status?.type ?? "").toLowerCase();
    const live = type === "inprogress", final = type === "finished";
    if (!home || !away || h == null || a == null || !e.startTimestamp || (!live && !final)) continue;
    if (final && h === 0 && a === 0) continue;      // "over" with no points is "no data", as at ESPN
    out.push({ date: new Date(e.startTimestamp * 1000).toISOString(), home, away, live, final, h, a });
  }
  return out;
}

const ahead = (x, y) => x.h >= y.h && x.a >= y.a;
const turned = (s) => ({ ...s, h: s.a, a: s.h });

// Does the third voice have a source's two sides the same way round?
// "right" | "swapped" | null (can't say). `states` are the scores the source has
// shown so far, newest last. The third voice may be minutes behind or ahead, so
// its score is first looked for among all of those, as score-witness.mjs does
// with the scoring list; only then compared with the newest.
export function sideBy(third, states) {
  const list = (states ?? []).filter((s) => s?.h != null);
  if (!third || third.h == null || third.h === third.a || !list.length) return null;
  const has = (t) => list.some((s) => s.h === t.h && s.a === t.a);
  const straight = has(third), mirror = has(turned(third));
  if (straight !== mirror) return straight ? "right" : "swapped";
  const now = list.at(-1), fits = (t) => ahead(t, now) || ahead(now, t);
  const s = fits(third), m = fits(turned(third));
  return s === m ? null : s ? "right" : "swapped";
}

// ask(now, games) -> { at, states } | null. Never throws: a referee that doesn't
// answer leaves the fault as it was, and the next look asks again.
export function makeReferee({ key = process.env.SPORTSAPIPRO_KEY, fetchImpl = fetch, log = console.log } = {}) {
  let asked = 0, last = null;
  return async function ask(now, games) {
    if (!key || !games.length) return null;
    const states = [];
    let answered = false;
    for (const day of new Set(games.map((g) => new Date(g.date).toISOString().slice(0, 10)))) {
      if (asked >= MAX_ASKS) { log(`third source: ${asked} calls spent in this run, not asked again`); break; }
      asked++;
      try {
        const res = await fetchImpl(`${URL_BASE}/${day}`, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        states.push(...refereeStates(vendorEvents(await res.json())));
        answered = true;
      } catch (err) { log(`third source, ${day}: ${err.message}`); }
    }
    if (answered) last = { at: now, states };
    return last && now - last.at < HEARD_MS ? last : null;
  };
}

// `node scripts/referee.mjs <day>`: what it says about one day. Reads only.
if (process.argv[1]?.endsWith("referee.mjs")) {
  const day = process.argv[2] ?? new Date().toISOString().slice(0, 10);
  const got = await makeReferee()(Date.now(), [{ date: `${day}T12:00:00Z` }]);
  console.log(got ? `${day}: ${got.states.length} game(s) between nations the app follows` : `${day}: no answer`);
  for (const s of got?.states ?? []) console.log(`  ${s.date} ${s.home} ${s.h}-${s.a} ${s.away} ${s.final ? "FT" : "in play"}`);
}
