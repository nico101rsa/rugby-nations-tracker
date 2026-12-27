// fixtures.json — the app's general upcoming-internationals list (Fixtures
// tab rewrite, spec 2026-07-19). One entry per MATCH (not per team): every
// announced fixture involving at least one of the 12 tracked nations, across
// all competitions, no time cutoff. Built from the same keyless ESPN core-API
// events that supplement team-events.json (fetchEspnEvents), so it costs no
// SportsAPI quota.
//
// Shape (spec §3): { id, date, timeTBC, home, away, comp, round?, series?,
// venue } sorted ascending by kickoff. `comp.kind` is competition | series |
// test; a "series" is 2+ non-competition games between the same pair
// ("SA v NZ · Game 1/4"). NC rounds come from nations.json (ESPN carries no
// round numbers). Live/today status is merged client-side from the live feed.

import { readFile, writeFile } from "node:fs/promises";
import { fetchEspnEvents, ESPN_TEAM_IDS, UNTRACKED_CODES, leagueOf } from "./fetch-espn-fixtures.mjs";
import { fetchLeagueFixtures, loadRegistry, keepsResults } from "./fetch-league-fixtures.mjs";
import { scoredByEspn } from "./espn-scored.mjs";
import { seededFixtures, fillFromTeamPages } from "./seed-competitions.mjs";
import { tourFixtures, loadProbeResults } from "./seed-tour.mjs";
import { standing as standingAnnounced } from "./seed-announced.mjs";
import { venueLabel } from "./venues.mjs";
import { applyKickoffOverrides, correctedKickoffMs, keyOf, KICKOFF_OVERRIDES } from "./kickoff-overrides.mjs";
import { unswapScores, isSwapped } from "./score-overrides.mjs";
import { settleStates, openBook } from "./score-witness.mjs";
import { laySecondScores, loadSecondScores } from "./second-scores.mjs";
import { writeCalendars } from "./build-calendars.mjs";
import { projectedFinals, repairedFinals, rncComp, withoutPartialFinals } from "./projected-finals.mjs";

const ID_TO_CODE = Object.fromEntries(Object.entries(ESPN_TEAM_IDS).map(([c, id]) => [String(id), c]));

const CODE_NAMES = {
  ENG: "England", SCO: "Scotland", IRE: "Ireland", WAL: "Wales",
  RSA: "South Africa", AUS: "Australia", NZL: "New Zealand", FRA: "France",
  ARG: "Argentina", FIJ: "Fiji", ITA: "Italy", JPN: "Japan",
};

// Codes for common untracked opponents (defined in fetch-espn-fixtures.mjs,
// shared with kickoff-overrides.mjs); anything else falls back to the first
// three letters of the name.
export { UNTRACKED_CODES };

// Short forms for series labels ("SA v NZ", not "RSA v NZL").
const SERIES_SHORT = {
  RSA: "SA", NZL: "NZ", AUS: "AUS", ARG: "ARG", ENG: "ENG", FRA: "FRA",
  IRE: "IRE", ITA: "ITA", SCO: "SCO", WAL: "WAL", FIJ: "FIJ", JPN: "JPN",
};

const teamIdFromRef = (ref) => (String(ref ?? "").match(/\/teams\/(\d+)/) ?? [])[1] ?? null;

// Two ESPN shapes feed this file. The per-team core API nests the team behind
// a `$ref` URL; the league-wide site-API scoreboard carries `team.id` inline.
// Both are the same id space, so one accessor reads either.
const competitorId = (c) => (c?.team?.id != null ? String(c.team.id) : teamIdFromRef(c?.team?.$ref));

function side(espnId, names) {
  const code = ID_TO_CODE[espnId];
  if (code) return { code, name: CODE_NAMES[code], tracked: true };
  const name = names.get(espnId) ?? "Unknown";
  return { code: UNTRACKED_CODES[name] ?? name.slice(0, 3).toUpperCase(), name, tracked: false };
}

// League name + fixture year -> comp tag. Test matches get a placeholder the
// series pass may upgrade.
export function compFor(leagueName, year) {
  const yy = String(year).slice(2);
  switch (leagueName) {
    case "Nations Championship":
      return { key: `rnc-${year}`, label: `RNC '${yy}`, kind: "competition" };
    case "The Rugby Championship":
      return { key: `trc-${year}`, label: `TRC '${yy}`, kind: "competition" };
    case "Six Nations":
      return { key: `6n-${year}`, label: `6N '${yy}`, kind: "competition" };
    case "Rugby World Cup":
      // Was missing, so RWC events fell through to `kind: "test"` and the
      // series pass would have paired pool matches into a fictional "series".
      return { key: `rwc-${year}`, label: `RWC '${yy}`, kind: "competition" };
    default:
      return { key: "test", label: "TEST", kind: "test" };
  }
}

// NC round lookup: nations.json fixtures/results matched by both team names
// + kickoff within 36h (static NC fixtures carry placeholder noon times).
export function roundLookup(nations) {
  const all = [...(nations?.fixtures ?? []), ...(nations?.results ?? [])];
  return (homeName, awayName, dateIso) => {
    const t = new Date(dateIso).getTime();
    const hit = all.find(
      (m) =>
        m.home?.name === homeName &&
        m.away?.name === awayName &&
        Math.abs(new Date(m.date).getTime() - t) <= 36 * 3600 * 1000,
    );
    return hit?.week != null ? String(hit.week) : null;
  };
}

// Pure core: raw ESPN events -> the published fixtures array.
//
// `now` (default 0 = keep everything, so tests stay time-independent) drops
// already-played games EXCEPT kind:"series" and kind:"test" ones: the app's
// series scoreboard is derived from fixtures.json series entries + scores,
// and the app's Results tab lists played tour/series/test games (2026-08-09
// — ARG v RSA was invisible everywhere because played one-offs dropped).
// Both kinds persist with their final via `scores` ({ "espn-<id>":
// {home, away} }, see fetchSeriesScores). A played test that still has no
// score is kept too — the next build's fill pass needs to see it; the 24h
// `now` grace bounds how long a scoreless one can linger if a vendor never
// scores it, because upstream stops carrying it. Played competition games
// drop UNLESS their comp key is in `resultKeys` — the registered competitions
// whose results the app takes from this file (see keepsResults in
// fetch-league-fixtures: ESPN-scored and still offered). The Pacific Nations
// Cup is the first; the Nations Championship is never one, nations.json is
// its record. "Played" is judged from the CORRECTED kickoff
// (correctedKickoffMs, `table`), the time the app shows; the rows themselves
// keep the vendor's time until publishFixtures corrects them.
export function buildFixtures(events, names, nations, { now = 0, scores = {}, resultKeys = new Set(), table = KICKOFF_OVERRIDES } = {}) {
  const findRound = roundLookup(nations);
  const out = [];
  for (const { event, leagueName, comp: registryComp, registered } of events) {
    const comp0 = event.competitions?.[0];
    if (!comp0) continue;
    const sides = {};
    for (const c of comp0.competitors ?? []) sides[c.homeAway] = competitorId(c);
    if (!sides.home || !sides.away) continue;
    const home = side(sides.home, names);
    const away = side(sides.away, names);
    // The ≥1-tracked-nation filter keeps unregistered noise out, but a match
    // in a REGISTERED competition belongs in the list whoever is playing —
    // this is exactly what would have excluded RWC's Chile v Hong Kong.
    if (!registered && !home.tracked && !away.tracked) continue;
    const date = new Date(event.date).toISOString();
    // Registered comps carry their tag from competitions.json so the key the
    // app filters by cannot drift from the registry.
    const comp = registryComp ?? compFor(leagueName, new Date(date).getUTCFullYear());
    const venue = venueLabel(comp0.venue);
    const entry = {
      id: `espn-${event.id}`,
      date,
      timeTBC: comp0.timeValid === false,
      home,
      away,
      comp,
      venue,
    };
    if (comp.kind === "competition" && leagueName === "Nations Championship") {
      const round = findRound(home.name, away.name, date);
      if (round) entry.round = round;
    }
    out.push(entry);
  }

  // Series pass: 2+ test games between the same pair become a named series
  // ("SA v NZ · Game 1/4"); the pair label follows the first game's home side.
  const tests = out.filter((e) => e.comp.kind === "test");
  const byPair = new Map();
  for (const e of tests) {
    const key = [e.home.code, e.away.code].sort().join("-");
    (byPair.get(key) ?? byPair.set(key, []).get(key)).push(e);
  }
  for (const games of byPair.values()) {
    if (games.length < 2) continue;
    games.sort((a, b) => new Date(a.date) - new Date(b.date));
    const first = games[0];
    const label = `${SERIES_SHORT[first.home.code] ?? first.home.code} v ${SERIES_SHORT[first.away.code] ?? first.away.code}`;
    const year = new Date(first.date).getUTCFullYear();
    const key = `series-${first.home.code.toLowerCase()}-${first.away.code.toLowerCase()}-${year}`;
    games.forEach((e, i) => {
      e.comp = { key, label, kind: "series" };
      e.series = { label, game: i + 1, of: games.length };
    });
  }

  // Past-game policy (see the function comment): series and one-off test
  // games persist and pick up their score; everything else played drops.
  const kept = out.filter((e) => {
    const played = correctedKickoffMs(e, keyOf.fixture, table) < now;
    const persists = e.comp.kind === "series" || e.comp.kind === "test" || resultKeys.has(e.comp.key);
    if (played && !persists) return false;
    const s = scores[e.id];
    if (s) {
      e.homeScore = s.home;
      e.awayScore = s.away;
      // In-play games carry live status (the app renders LIVE + the running
      // score); finished games carry bare scores — the app reads scores-
      // without-status as full time.
      if (s.live) e.status = { short: s.short ?? "LIVE", live: true };
    }
    return true;
  });

  return kept.sort((a, b) => new Date(a.date) - new Date(b.date) || (a.id < b.id ? -1 : 1));
}

// Tag each row of a pools competition (the World Cup) with its pool letter:
// `pool` is the `pool` letter of the registry group holding the HOME side,
// set only when competitions.json has lettered that group (build-competitions
// namePools, from the official draw). A group's `name` is not a letter source
// (it stays null for pools; the shipped app prints it bare). An unlettered
// group, a team in no group, and every non-pools competition get no field at
// all. Pure: returns new row objects for the rows it tags and leaves its
// input untouched.
export function withPools(fixtures, registry) {
  const poolOf = new Map(); // comp key -> Map(team code -> letter)
  for (const c of registry?.competitions ?? []) {
    if (c.structure !== "pools" || !Array.isArray(c.groups)) continue;
    const byCode = new Map();
    for (const g of c.groups) if (g.pool) for (const t of g.teams ?? []) byCode.set(t, g.pool);
    poolOf.set(c.key, byCode);
  }
  return fixtures.map((f) => {
    const pool = poolOf.get(f.comp?.key)?.get(f.home?.code);
    return pool ? { ...f, pool } : f;
  });
}

// ESPN's "we have no score" shape: state "post" with 0 on both sides. Nothing
// in the fill pass, the refresh-due check or the app treats that as a final.
export function isPlaceholderFinal(state, bySide) {
  return state === "post" && bySide.home === 0 && bySide.away === 0;
}

// HAND-ENTERED FINALS for ESPN-scored games ESPN never scored, keyed by our
// fixture id and oriented as fixtures.json lists home/away. The same fallback
// of record seed-tour.mjs keeps for the tour games: a human entry wins over
// whatever ESPN reports, so a placeholder can never re-clobber it. Add a row
// when a final is confirmed missing (world.rugby / the union's own report);
// rows fall out of the file naturally once the game leaves the window.
export const HAND_FINALS = {
  // Pacific Nations Cup 2026, Prince Chichibu, Tokyo, 19 Sep 2026.
  "espn-604238": { home: 16, away: 19 }, // 3rd place: USA 16-19 Canada
  "espn-604239": { home: 20, away: 15 }, // final:     Japan 20-15 Fiji
};

// The fill pass's `scores` map with the hand finals laid over it.
export const withHandFinals = (scores = {}, hand = HAND_FINALS) => ({ ...scores, ...hand });

// Finals for already-played series games, from ESPN's keyless core API: each
// competitor's `score` is a $ref on the raw event, so this costs 2 small
// fetches per PLAYED series game (max 8 for a 4-test series — cheap, and
// only after each test is actually played). Returns the buildFixtures
// `scores` map keyed by our fixture id, oriented home/away as ESPN lists
// them (the same orientation buildFixtures publishes).
// Live/final state for every ESPN-scored game (see espn-scored.mjs). Two
// event shapes arrive here: the per-team core API nests the status and each
// competitor's score behind a $ref (three small fetches per game), while the
// league-wide site-API scoreboard — the only path a registered competition's
// games come through — carries the status inline and the score as a plain
// string on the competitor. Both say pre/in/post, and both carry the RUNNING
// score mid-game as well as the final. Returns the buildFixtures `scores`
// map ({home, away, live, short}), skipping pre-kickoff games entirely.
// Candidates only exist on international match days.
export async function fetchLiveStates(rawEvents, fetchJson = defaultGetJson) {
  const states = {};
  for (const { event } of rawEvents) {
    const comp0 = event.competitions?.[0];
    if (!comp0) continue;
    let st = comp0.status;
    if (st?.$ref) st = await fetchJson(st.$ref).catch(() => null);
    const state = st?.type?.state; // pre | in | post
    if (state !== "in" && state !== "post") continue;
    const bySide = {};
    for (const c of comp0.competitors ?? []) {
      let value = null;
      if (c.score?.$ref) {
        const s = await fetchJson(c.score.$ref).catch(() => null);
        value = s?.value;
      } else if (c.score != null && typeof c.score === "object") {
        value = c.score.value;
      } else if (c.score != null && c.score !== "") {
        value = Number(c.score);
      }
      if (value != null && Number.isFinite(Number(value))) bySide[c.homeAway] = Number(value);
    }
    if (bySide.home == null || bySide.away == null) continue;
    // ESPN flips a game it has no data for to "post" on the clock alone, with
    // "0" on both sides — the PNC 2026 final and 3rd-place game (19 Sep) sat
    // in the app as "FT 0-0" all night. A bare 0-0 at full time is that
    // placeholder, not a result; a 0-0 in play is just the opening minutes.
    if (isPlaceholderFinal(state, bySide)) continue;
    states[`espn-${event.id}`] = {
      home: bySide.home,
      away: bySide.away,
      live: state === "in",
      short: state === "in" ? st?.type?.shortDetail ?? "LIVE" : "FT",
    };
  }
  return states;
}

export async function fetchSeriesScores(playedSeriesEvents, fetchJson = defaultGetJson) {
  const scores = {};
  for (const { event } of playedSeriesEvents) {
    const bySide = {};
    for (const c of event.competitions?.[0]?.competitors ?? []) {
      if (!c.score?.$ref) continue;
      const s = await fetchJson(c.score.$ref).catch(() => null);
      if (s?.value != null) bySide[c.homeAway] = s.value;
    }
    if (bySide.home != null && bySide.away != null) {
      scores[`espn-${event.id}`] = { home: bySide.home, away: bySide.away };
    }
  }
  return scores;
}

// Every vendor request has a time limit: a request that never answers would
// hold the refresh run, and every run queued behind it, in the middle of a game.
async function defaultGetJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

// Which built rows get a live/final score fetch this pass. Pure; `nowMs` is
// the REAL clock, not main()'s grace-shifted `now` — judging playedness by the
// grace meant a Saturday final sat scoreless until Sunday's build (JPN v AUS,
// 2026-08-09). A game keeps refreshing for 6h after kickoff so live scores
// update tick-to-tick and the FT flip lands; after that only a still-missing
// final warrants a fetch.
//
// "Kickoff" is the CORRECTED one (correctedKickoffMs): these rows still carry
// the vendor's time, because publishFixtures lays the corrections over them
// only at the end. Judged from the vendor's time, the Bledisloe (ESPN 05:00Z,
// corrected 04:45Z, Sat 17 Oct 15:45 Sydney time) would have had the burst
// running from 15:30 Sydney time and no score fetched before 16:00, 15
// minutes into the match.
export const LIVE_WINDOW_MS = 6 * 3600 * 1000;
export function liveCandidates(fixtures, nowMs, { table = KICKOFF_OVERRIDES, windowMs = LIVE_WINDOW_MS } = {}) {
  return (fixtures ?? []).filter((f) => {
    if (!scoredByEspn(f.comp)) return false;
    // A projected finals pairing has no ESPN event to ask (projected-finals.mjs).
    if (f.final?.projected) return false;
    const t = correctedKickoffMs(f, keyOf.fixture, table);
    if (!Number.isFinite(t) || t > nowMs) return false;
    return f.homeScore == null || nowMs - t < windowMs;
  });
}

// Per-team events + league-wide events -> one list, deduped by ESPN event id.
// The league-wide entry wins: it carries the registry's comp tag, and a match
// in a registered competition should be filed under that competition even
// though the per-team walk also found it.
export function mergeSources(teamEvents, leagueEvents) {
  const byId = new Map();
  for (const e of teamEvents) byId.set(String(e.event?.id ?? Math.random()), e);
  for (const e of leagueEvents) byId.set(String(e.event?.id ?? Math.random()), e);
  return [...byId.values()];
}

// The hand-entered games of a season ESPN has not listed whole: those it has no
// row for, played ones with their result while the competition is offered.
export function seededRows(registry, rows, { now, resultKeys = new Set(), teams = null, finals = HAND_FINALS, nowMs = Date.now(), log } = {}) {
  if (!registry) return [];
  const kept = seededFixtures(registry, rows).filter((f) => Date.parse(f.date) >= now || resultKeys.has(f.comp.key))
    .map((f) => (finals[f.id] ? { ...f, homeScore: finals[f.id].home, awayScore: finals[f.id].away } : f));
  return fillFromTeamPages(kept, teams, { nowMs, log });
}

async function main() {
  // 24h grace so today's already-kicked-off matches survive the daily build —
  // the app owns the device-local "until the day ends" cutoff.
  const now = Date.now() - 24 * 3600 * 1000;
  // keepPast: played events must reach buildFixtures so series games persist.
  const { events, names } = await fetchEspnEvents(now, { keepPast: true });
  // League-wide pass over every registered competition. Runs alongside the
  // per-team walk rather than replacing it: the per-team feed still supplies
  // one-off tests and series, which belong to no competition.
  const registry = await loadRegistry().catch(() => null);
  const league = registry
    ? await fetchLeagueFixtures(registry, undefined, now)
    : { events: [], names: new Map() };
  for (const [id, name] of league.names) if (!names.has(id)) names.set(id, name);
  const nations = JSON.parse(await readFile("public/nations.json", "utf8"));
  const merged = mergeSources(events, league.events);
  // Registered competitions whose played games persist with their score
  // (ESPN-scored and still offered — the PNC now, the World Cup in 2027).
  const today = new Date(now).toISOString().slice(0, 10);
  const resultKeys = new Set(
    (registry?.competitions ?? []).filter((c) => keepsResults(c, today)).map((c) => c.key),
  );
  let fixtures = buildFixtures(merged, names, nations, { now, scores: withHandFinals(), resultKeys });

  // Two-pass score/live fill for every ESPN-scored game (tests, series, and
  // registered competitions other than the Nations Championship): the first
  // pass tells us which entries are past kickoff (liveCandidates), then
  // fetchLiveStates reads each one's pre/in/post status and running-or-final
  // score off the raw events, and the (cheap, pure) build reruns with the map.
  const candidates = liveCandidates(fixtures, Date.now());
  if (candidates.length) {
    const byId = new Map(merged.map((e) => [`espn-${e.event?.id}`, e]));
    const raw = candidates.map((f) => byId.get(f.id)).filter(Boolean);
    // Whose points are they? ESPN's own list of tries and kicks settles it
    // (score-witness.mjs), unless a person already has (SWAPPED_GAMES).
    const book = openBook();
    const settled = await settleStates(await fetchLiveStates(raw), candidates, {
      leagueOf: (f) => leagueOf(f, registry), fetchJson: defaultGetJson, book, skip: (f) => isSwapped(f.home.code, f.away.code, f.date),
    });
    book.save();
    const scores = withHandFinals(unswapScores(settled, candidates));
    const liveN = Object.values(scores).filter((s) => s.live).length;
    console.log(`scores: filled ${Object.keys(scores).length}/${candidates.length} ESPN-scored games (${liveN} live)`);
    fixtures = buildFixtures(merged, names, nations, { now, scores, resultKeys });
  }

  // Seeded games the vendor has no row for, one at a time (seed-competitions.mjs).
  // They are already in published shape. A played one stays, with its result, for
  // as long as its competition is offered: until 27 Dec 2026 it left the file a day
  // after kickoff, and a Six Nations ESPN never listed would have lost its results
  // and its table round by round.
  const teamPages = await readFile("team-events.json", "utf8").then(JSON.parse).catch(() => null);
  const seeded = seededRows(registry, fixtures, { now, resultKeys, teams: teamPages?.teams });
  if (seeded.length) console.log(`seeded ${seeded.length} fixtures for competitions ESPN has not published whole`);
  fixtures.push(...seeded);
  // Announced games ESPN has not listed yet, one at a time (the Rugby
  // Championship's first rounds, the Anzac Day Bledisloe, the World Cup
  // warm-ups): each stands down when the vendor lists that game or any game
  // of its competition (seed-announced.mjs).
  const announced = standingAnnounced(fixtures, { now });
  if (announced.length) console.log(`seeded ${announced.length} announced games ESPN has not published`);
  fixtures.push(...announced);
  // World Cup rows carry their pool letter once the registry has lettered it
  // (the tour rows appended next are never a pools competition).
  fixtures = withPools(fixtures, registry);
  // The Nations Championship finals weekend, projected from nations.json's
  // log until ESPN lists the real pairings (scripts/projected-finals.mjs,
  // issue #165): six rows that the calendars, the storylines and the
  // live-score pass all skip. Appended after buildFixtures, whose played
  // filter would drop them (a comp whose record is nations.json); the first
  // real finals-weekend row from ESPN stands them down.
  const projected = projectedFinals(fixtures, nations?.log, { comp: rncComp(registry, today) });
  if (projected.length) {
    // ESPN's listing so far is partial (one final against "TBC" on 17 Nov
    // 2026): ours are shown whole and its rows wait until it has all six.
    const whole = withoutPartialFinals(fixtures);
    if (whole.length !== fixtures.length) console.log(`ESPN lists ${fixtures.length - whole.length} of the finals so far: left out until it lists them all`);
    fixtures = whole;
    console.log(`projected ${projected.length} Nations Championship finals (${projected[0].final.projected ? "pairings from the current table" : "pairings locked"})`);
  }
  fixtures.push(...projected);
  // The NZ tour midweek games (kind:"tour") — no vendor carries them, so no
  // future-only filter: a played tour game persists with its score (from
  // HAND_RESULTS or the match-day probe), because the seed IS the record.
  // Appended after buildFixtures, so the series pass never sees them.
  const tour = tourFixtures(await loadProbeResults());
  console.log(`seeded ${tour.length} NZ-tour fixtures (${tour.filter((f) => f.homeScore != null).length} with results)`);
  fixtures.push(...tour);
  // A game in play that ESPN has no score for takes the second vendor's, which
  // the live Test check keeps in scripts/second-scores.json (27 Dec 2026).
  fixtures = laySecondScores(fixtures, await loadSecondScores());
  const out = await publishFixtures(fixtures);
  const kinds = out.fixtures.reduce((m, f) => ((m[f.comp.label] = (m[f.comp.label] ?? 0) + 1), m), {});
  console.log(`fixtures.json written — ${out.fixtures.length} fixtures:`, JSON.stringify(kinds));
}

// The last mile of every fixtures.json build: kickoff corrections, the final
// sort, the write, then the calendars.
//
// The corrections go in BEFORE the sort so a moved kickoff re-sorts within
// its day. This is the only place a corrected time is WRITTEN into the rows;
// every earlier decision (buildFixtures' played filter, liveCandidates) reads
// the corrected kickoff through correctedKickoffMs instead, so a correction
// opens the live-score window as early as it moves the published time.
//
// The calendars follow every fixtures.json write (daily build, live-window
// ticks, every 3-min burst pass, the push-triggered rebuild) and can never
// cost it: a throw here would count toward fixtures-burst's
// MAX_CONSECUTIVE_FAILURES and end a burst mid-match over a calendar, so a
// failure is a warning in the Actions log (silent tier) and fixtures.json is
// already written by then. Deps are injectable for the tests.
export async function publishFixtures(fixtures, {
  write = (path, text) => writeFile(path, text),
  calendars = writeCalendars,
  now = () => new Date(),
  table = KICKOFF_OVERRIDES,
  log = console.log,
  warn = console.warn,
} = {}) {
  const rows = applyKickoffOverrides(fixtures, keyOf.fixture, table, { log });
  rows.sort((a, b) => new Date(a.date) - new Date(b.date) || (a.id < b.id ? -1 : 1));
  const out = { updatedAt: now().toISOString(), source: "espn", fixtures: rows };
  await write("fixtures.json", JSON.stringify(out, null, 1) + "\n");
  try {
    const { written } = await calendars(out);
    log(`calendars: ${written.length} file(s) changed`);
  } catch (err) {
    warn(`calendars skipped: ${err.message}`);
  }
  return out;
}

// The finals rows follow the table between fixtures builds: called by
// refresh.mjs after every pass that rebuilds nations.json's log, so a result
// that changes a conference's order re-pairs the finals at full time instead
// of at the next daily build (projected-finals.mjs). Two local files, no
// vendor call, and nothing is written unless a pairing moved. Returns
// whether it wrote. Goes through publishFixtures so the calendars pick the
// rows up the moment the pairings lock.
export async function syncProjectedFinals({
  read = (path) => readFile(path, "utf8"),
  publish = publishFixtures,
  log = console.log,
} = {}) {
  const file = JSON.parse(await read("fixtures.json"));
  const nations = JSON.parse(await read("public/nations.json"));
  const rows = repairedFinals(file.fixtures, nations.log);
  if (!rows) return false;
  await publish(rows);
  const grand = rows.find((f) => f.final?.rank === 1);
  log(`finals re-paired from the table${grand ? `: grand final ${grand.home.code} v ${grand.away.code}` : " (ESPN lists them now)"}`);
  return true;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
