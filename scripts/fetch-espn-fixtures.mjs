// Supplements team-events.json's `next` fixtures with ESPN's keyless core
// API. SportsAPI Pro's next-events feed misses whole competitions (seen live:
// RSA's Aug–Sep 2026 tests vs NZL/ARG/AUS were absent while the 2027 World
// Cup was present), so upcoming fixtures come from BOTH vendors, merged and
// deduped per team. ESPN is keyless — no quota impact on the SportsAPI tier.
//
// Endpoint shape (verified 2026-07-16): only PER-TEAM season events work —
//   sports.core.api.espn.com/v2/sports/rugby/leagues/{lg}/seasons/{y}/teams/{id}/events
// (league-wide /seasons/{y}/events 404s). Each item is a $ref to the event;
// event fetches are cached across teams since every fixture appears twice.
// Scores are never fetched — this module only supplies FUTURE fixtures.

import { isRefusal, leagueWithdrawn } from "./espn-league.mjs";
import { venueLabel } from "./venues.mjs";

// ESPN team ids differ from every other vendor's; fixed field, so hardcoded.
export const ESPN_TEAM_IDS = {
  ENG: 1, SCO: 2, IRE: 3, WAL: 4, RSA: 5, AUS: 6,
  NZL: 8, FRA: 9, ARG: 10, FIJ: 14, ITA: 20, JPN: 23,
};

export const CODE_NAMES = {
  ENG: "England", SCO: "Scotland", IRE: "Ireland", WAL: "Wales",
  RSA: "South Africa", AUS: "Australia", NZL: "New Zealand", FRA: "France",
  ARG: "Argentina", FIJ: "Fiji", ITA: "Italy", JPN: "Japan",
};

// Codes for common untracked opponents, by ESPN display name; anything else
// falls back to the first three letters of the name (flags for these don't
// exist in the app — it renders the code as text). fixtures.json prints these
// (build-fixtures.mjs re-exports them), and kickoff-overrides.mjs keys an
// untracked opponent's team-events row with the same map, so lives here, in
// the leaf module both can import without a cycle.
export const UNTRACKED_CODES = {
  Georgia: "GEO", Portugal: "POR", Uruguay: "URU", Spain: "ESP", Chile: "CHI",
  Samoa: "SAM", Tonga: "TGA", Romania: "ROU", Namibia: "NAM", Canada: "CAN",
  "United States": "USA", USA: "USA", Barbarians: "BAR", "Hong Kong": "HKG",
  // ESPN's league-wide feed spells it out; the 3-letter fallback would make
  // this "UNI".
  "United States of America": "USA", Zimbabwe: "ZIM",
};

const ID_TO_CODE = Object.fromEntries(Object.entries(ESPN_TEAM_IDS).map(([c, id]) => [String(id), c]));

// Leagues that carry internationals ESPN-side. The Nations Championship
// (17567) IS included even though SportsAPI Pro covers those fixtures:
// its duplicates are dropped by mergeNext's dedupe, but their venue is
// backfilled onto the kept vendor entry (the vendor feed has no venues).
// The World Cup (164205) is here for the same reason RSA's 2026 tests were
// supplemented: SportsAPI Pro listed the 2027 pool games for five of the six
// World Cup-only nations but none for Japan, whose team page then had no
// `next` at all (weekly review, 1 Dec 2026). Every headline competition in
// build-competitions' REGISTERED belongs here; a test checks.
export const ESPN_LEAGUES = {
  17567: "Nations Championship",
  289234: "International Test Match",
  244293: "The Rugby Championship",
  180659: "Six Nations",
  164205: "World Cup",
};
// ESPN's league id for one fixtures.json row: the registry's own, else the
// Rugby Championship's or the one all tests and series sit in.
export const leagueOf = (row, registry) =>
  registry?.competitions?.find((c) => c.key === row.comp?.key)?.espnLeagueId
  ?? Object.entries(ESPN_LEAGUES).find(([, name]) => name === (String(row.comp?.key).startsWith("trc-") ? "The Rugby Championship" : "International Test Match"))?.[0];

const teamIdFromRef = (ref) => (String(ref ?? "").match(/\/teams\/(\d+)/) ?? [])[1] ?? null;

// One ESPN event -> our published fixture shape, from `code`'s side.
// Returns null when the event doesn't involve that team. `resolveName`
// supplies a display name for opponent ids outside the 12 tracked nations.
export function espnEntry(event, code, leagueName, resolveName) {
  const comp = event.competitions?.[0];
  if (!comp) return null;
  const sides = {};
  for (const c of comp.competitors ?? []) {
    sides[c.homeAway] = teamIdFromRef(c.team?.$ref);
  }
  const ourId = String(ESPN_TEAM_IDS[code]);
  const home = sides.home === ourId;
  if (!home && sides.away !== ourId) return null;
  const oppId = home ? sides.away : sides.home;
  const oppCode = ID_TO_CODE[oppId] ?? null;
  const venue = venueLabel(comp.venue);
  return {
    venue,
    id: `espn-${event.id}`,
    date: event.date,
    league: leagueName,
    opponent: oppCode ? CODE_NAMES[oppCode] : resolveName(oppId),
    opponentCode: oppCode,
    tracked: oppCode != null,
    homeAway: home ? "H" : "A",
    us: null,
    them: null,
    result: null,
  };
}

// Vendor `next` + ESPN fixtures -> one future-only, deduped, sorted list.
// Dedupe key is UTC day + opponent (case-insensitive) so the same fixture
// from both vendors collapses; the vendor entry wins (stable ids, and its
// league strings match the rest of the file).
export function mergeNext(vendorNext, espnEntries, now = Date.now(), cap = 10) {
  // The opponent by code where there is one: the two vendors spell an
  // untracked side differently ("USA" / "United States of America"), and on
  // 4 Dec 2026 Japan's list carried Japan v USA twice.
  const who = (e) => e.opponentCode ?? UNTRACKED_CODES[e.opponent] ?? (e.opponent ?? "").toLowerCase();
  const key = (e) => `${String(e.date).slice(0, 10)}|${who(e)}`;
  const vendorByKey = new Map(vendorNext.map((e) => [key(e), e]));
  const extra = [];
  for (const e of espnEntries) {
    const dup = vendorByKey.get(key(e));
    // Duplicate of a vendor fixture: keep the vendor entry but backfill the
    // venue (the vendor feed has none).
    if (dup) {
      if (dup.venue == null && e.venue != null) dup.venue = e.venue;
    } else {
      extra.push(e);
    }
  }
  return [...vendorNext, ...extra]
    .filter((e) => new Date(e.date).getTime() >= now)
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .slice(0, cap);
}

const BASE = "https://sports.core.api.espn.com/v2/sports/rugby/leagues";

// One request, tried again on a 5xx, a 429 or a dropped connection. A walk
// is a few hundred requests to a keyless endpoint, and the callers throw the
// whole walk away on one bad answer: on Mon 16 Nov 2026 (Sydney) a single 503
// failed the catch-up after it had already spent its four SportsAPI Pro calls,
// so Scotland v Australia never reached team-events.json from that run. A 4xx
// is an answer and is not asked again.
export const ESPN_ATTEMPTS = 3;
export async function getJson(url, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), attempts = ESPN_ATTEMPTS } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) await sleep(1500 * (attempt - 1));
    let res;
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });   // never hold a live refresh open
    } catch (err) {
      last = new Error(`${err?.message ?? err} for ${url}`);
      continue;
    }
    if (res.status === 404) return null; // no such season/team combo — empty
    if (res.ok) return res.json();
    last = new Error(`HTTP ${res.status} for ${url}`);
    if (res.status < 500 && res.status !== 429) break;
  }
  throw last;
}

// Raw future ESPN events across all supplement leagues, deduped by event id
// (each fixture appears in both teams' feeds): { events, names } where
// events = [{ event, leagueName }] and names maps untracked ESPN team ids
// to display names. Covers the current + next calendar year.
//
// `keepPast` retains already-played events too (build-fixtures needs them so
// a played series test can persist with its score). It costs no extra
// network: the per-team feed lists the whole season and each event is
// fetched before its date is known either way — the cutoff only decides
// retention. Default stays future-only for the team-events supplement path.
//
// A league ESPN has withdrawn is left out of the walk. This module is a
// supplement, so it can't tell an ended competition from a live one;
// build-competitions, which runs straight after it in Team events, can, and
// fails the run when the league belongs to one the app still offers.
export async function fetchEspnEvents(now = Date.now(), { keepPast = false, fetchJson = getJson, withdrawn = leagueWithdrawn } = {}) {
  const year = new Date(now).getUTCFullYear();
  const seasons = [year, year + 1];
  const eventCache = new Map(); // event $ref -> event JSON
  const byId = new Map(); // event id -> { event, leagueName }
  const names = new Map(); // untracked ESPN team id -> displayName
  const gone = new Set(); // leagues ESPN has withdrawn

  for (const teamId of Object.values(ESPN_TEAM_IDS)) {
    for (const [league, leagueName] of Object.entries(ESPN_LEAGUES)) {
      for (const season of seasons) {
        if (gone.has(league)) continue;
        let list;
        try {
          list = await fetchJson(`${BASE}/${league}/seasons/${season}/teams/${teamId}/events?limit=100`);
        } catch (err) {
          if (!(isRefusal(err) && (await withdrawn(league)))) throw err;
          gone.add(league);
          continue;
        }
        for (const item of list?.items ?? []) {
          let event = eventCache.get(item.$ref);
          if (!event) {
            event = await fetchJson(item.$ref);
            eventCache.set(item.$ref, event);
          }
          if (!event || (!keepPast && new Date(event.date).getTime() < now)) continue;
          if (!byId.has(event.id)) byId.set(event.id, { event, leagueName });
          // Resolve display names for any untracked side once.
          for (const c of event.competitions?.[0]?.competitors ?? []) {
            const id = teamIdFromRef(c.team?.$ref);
            if (id && !ID_TO_CODE[id] && !names.has(id)) {
              const team = await fetchJson(c.team.$ref);
              if (team?.displayName) names.set(id, team.displayName);
            }
          }
        }
      }
    }
  }
  return { events: [...byId.values()], names };
}

// All future ESPN fixtures per tracked-team code: { RSA: [entry, ...], ... }.
export async function fetchEspnFixtures(now = Date.now(), prefetched = null) {
  const { events, names } = prefetched ?? (await fetchEspnEvents(now));
  const byCode = Object.fromEntries(Object.keys(ESPN_TEAM_IDS).map((c) => [c, []]));
  for (const code of Object.keys(ESPN_TEAM_IDS)) {
    for (const { event, leagueName } of events) {
      const entry = espnEntry(event, code, leagueName, (oppId) => names.get(oppId) ?? null);
      if (!entry) continue;
      if (!entry.tracked && entry.opponent == null) entry.opponent = "Unknown";
      byCode[code].push(entry);
    }
  }
  return byCode;
}
