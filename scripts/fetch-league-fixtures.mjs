// League-wide fixture ingest for REGISTERED competitions (map #205).
//
// Why this exists: the per-team core-API ingest in fetch-espn-fixtures.mjs
// structurally cannot see a pool match between two untracked nations. It walks
// `.../teams/{id}/events` for the 12 tracked nations, so RWC 2027's Chile v
// Hong Kong is invisible to it — not filtered out, never fetched.
//
// This module goes the other way: for every competition in competitions.json,
// fetch that league's scoreboard across the competition's own window and take
// EVERY match in it. The site-API scoreboard is the endpoint that works
// league-wide; the core API's `/seasons/{y}/events` 404s, which is exactly why
// the other module is per-team.
//
// It also costs far less: the site API carries `team.id`, `displayName` and
// the venue inline, so there is no follow-up fetch per event and no per-team
// name resolution. One request per competition per 366-day slice.
//
// Events come out in the same `{ event, leagueName, comp, registered }` shape
// buildFixtures consumes, with `comp` taken FROM THE REGISTRY rather than
// re-derived from the fixture's calendar year — a competition whose fixtures
// cross a new year would otherwise be tagged with two different comp keys and
// no longer match the registry the app filters by.

import { readFile } from "node:fs/promises";
import { inWindow, yearsBetween } from "./build-competitions.mjs";
import { isRefusal, leagueWithdrawn } from "./espn-league.mjs";
import { scoredByEspn } from "./espn-scored.mjs";

const SITE = "https://site.api.espn.com/apis/site/v2/sports/rugby";
async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });   // never hold a live refresh open
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

// A competition's ingest window: its own fixture span, padded so fixtures
// added after the registry was last built (a knockout draw, a rescheduled
// game) are still picked up before the weekly rebuild notices them.
export const PAD_DAYS = 30;

const addDays = (isoDate, n) =>
  new Date(new Date(isoDate + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);

export function windowFor(comp, pad = PAD_DAYS) {
  if (!comp.startDate || !comp.endDate) return null; // announced, no fixtures yet
  return { from: addDays(comp.startDate, -pad), to: addDays(comp.endDate, pad) };
}

// Registry -> the competitions worth fetching. `announced` entries have no
// fixtures to fetch; that gap is the watcher's job (#206), not this module's.
export function ingestable(registry) {
  return (registry?.competitions ?? []).filter((c) => c.fixtureCount > 0 && c.startDate && c.endDate);
}

// Does this competition's PLAYED games stay in fixtures.json?
//
// Yes while the competition is still offered in the app (its registry window
// has not expired) and ESPN is its score source. The Results tab draws played
// tour/test/series games from fixtures.json because nations.json never carries
// them; a side competition like the Pacific Nations Cup is in exactly that
// position, so its results have to travel the same way or the app shows the
// final as a fixture with a kickoff time and never as a score (Japan v USA,
// 2026-09-12). Nations Championship games are excluded: nations.json is their
// record and a copy here would double up on Results. Expired competitions are
// excluded so the file does not accumulate every Six Nations ever played —
// the app's own expiry rule (defaultUntil = last fixture + 14 days) decides
// when a competition, and with it its results, leaves the app.
export function keepsResults(comp, today) {
  if (!scoredByEspn({ key: comp?.key, kind: "competition" })) return false;
  return !(comp?.defaultUntil && comp.defaultUntil <= today);
}

// All matches in every registered competition, as buildFixtures tuples.
// Deduped by event id across competitions and slices.
//
// `since` keeps this to FUTURE fixtures for competitions whose results live
// elsewhere or whose window has closed (see keepsResults), matching what
// fetchEspnEvents does and what fixtures.json documents itself to be: without
// it the league scoreboard also returns every completed match in the window
// (33 of them on 2026-07-25), which the app filters out client-side anyway
// (`upcomingFixtures`), so they would only triple the payload every user
// downloads. A competition that keepsResults keeps its played games so the
// Results tab can show them with the score build-fixtures fills in.
export async function fetchLeagueFixtures(registry, fetchJson = getJson, since = Date.now(), { withdrawn = leagueWithdrawn } = {}) {
  const byId = new Map();
  const names = new Map(); // espn team id -> display name
  const today = new Date(since).toISOString().slice(0, 10);
  for (const comp of ingestable(registry)) {
    const win = windowFor(comp);
    const keepPast = keepsResults(comp, today);
    // One request per calendar year the window touches — ESPN no longer accepts
    // day ranges (see yearsBetween in build-competitions.mjs, 18 Sep 2026).
    for (const year of yearsBetween(win.from, win.to)) {
      let board;
      try {
        board = await fetchJson(`${SITE}/${comp.espnLeagueId}/scoreboard?dates=${year}`);
      } catch (err) {
        // A finished competition whose league ESPN has withdrawn has nothing
        // left to give. One still offered in the app fails as before.
        const over = comp.defaultUntil && comp.defaultUntil <= today;
        if (!(over && isRefusal(err) && (await withdrawn(comp.espnLeagueId)))) throw err;
        console.log(`${comp.key}: over, and ESPN has withdrawn its league: nothing fetched`);
        break;
      }
      // A missing `events` array is not an empty one — ESPN answers 200 with a
      // stub body on several of these endpoints.
      for (const event of Array.isArray(board?.events) ? board.events : []) {
        if (event?.id == null || byId.has(String(event.id))) continue;
        if (!inWindow(event, win)) continue;
        if (!keepPast && new Date(event.date).getTime() < since) continue;
        for (const c of event.competitions?.[0]?.competitors ?? []) {
          const id = String(c.team?.id ?? "");
          if (id && c.team?.displayName) names.set(id, c.team.displayName);
        }
        byId.set(String(event.id), {
          event,
          leagueName: comp.name,
          // From the registry, not re-derived from the fixture's year.
          comp: { key: comp.key, label: comp.label, kind: "competition" },
          registered: true,
        });
      }
    }
  }
  return { events: [...byId.values()], names };
}

export async function loadRegistry(path = "competitions.json") {
  return JSON.parse(await readFile(path, "utf8"));
}
