// competitions.json — the registry every downstream surface reads (map #204).
// One entry per competition SEASON: what it is, when it runs, what shape its
// table has, and — crucially — WHEN IT IS THE DEFAULT SELECTION. The Fixtures
// dropdown and the Standings tab both read `defaultFrom`/`defaultUntil` from
// here so the +2-week handover rule is DATA, not date maths duplicated in two
// components.
//
// ⚠️ ESPN's own metadata is wrong in three separate ways, all verified live
// 2026-07-25. Nothing here trusts it:
//   1. Its `groups` endpoint reports RWC 2027 as 4 pools / 20 teams (the old
//      2023 format) while its fixtures describe the real 24-team, 6-pool draw.
//   2. The scoreboard's `leagues[0].season` for league 164205 reports year
//      **2023** with startDate 2023-09-08 / endDate 2023-10-29 — stale rows
//      from the previous World Cup. An earlier session recorded those as the
//      2027 dates. The real published fixtures run 2027-10-01 → 2027-10-17.
//   3. The core-API season record's span is a CALENDAR window, not the
//      competition window: league 17567 season 2026 reads 1 Jan → 1 Jan, and
//      244293 reads 20 Jul → 20 Jul. Only Six Nations happens to be honest.
// So the season record is used ONLY as a hint for where to look, and every
// published field — dates, structure, team set — is derived from the fixture
// records themselves.
//
// Pool LETTERS never come from ESPN: it carries none (`notes` is empty on
// every RWC event). They come from the official draw (Sydney, 3 Dec 2025),
// held as data in competition-rules.mjs POOL_NAMES with its source, and a
// group gets its letter only when its team set equals a drawn pool EXACTLY
// (size and membership). A vendor team-set change therefore drops the letter
// to null rather than mislabelling a pool. Groups stay ordered by earliest
// kickoff (RWC 2027: A, F, E, B, D, C), whatever their letters.
//
// The letter goes in `groups[].pool`, NEVER in `groups[].name`: a pool's
// `name` stays null. Every installed app up to and including 1.3.9 renders a
// group heading as `g.name ?? "Pool ${i + 1}"` beside the sentence "the
// official pool letters aren't published in our data source"
// (LogTab.jsx LineUp), and this file reaches every phone within the hour, so
// a named pool would turn "Pool 1" into a bare "A" under a sentence that is
// then false. `pool` is a field no shipped build reads; an app build that
// renders `Pool ${g.pool}` picks it up whenever it lands.

import { readFile, writeFile } from "node:fs/promises";
import { isRefusal, leagueWithdrawn } from "./espn-league.mjs";
import { SEEDS, seededCompetition } from "./seed-competitions.mjs";
import { POOL_NAMES } from "./competition-rules.mjs";

// The competitions the app tracks as competitions. "International Test Match"
// (league 289234) is deliberately absent — it is a bucket of one-off tests
// with no table, and build-fixtures.mjs already folds it into `kind: "test"`.
//
// Three optional flags, all introduced for the Pacific Nations Cup
// (2026-09-12: Japan v USA, the PNC semi-final, was invisible in the app
// because nothing here or in fetch-espn-fixtures.mjs knew the league):
//
//   structure   The format is DECLARED rather than classified. A knockout
//               bracket is none of the three shapes the classifier knows
//               (semis + final + 3rd-place is a 4-cycle, which would read as
//               a two-team "conference"), so the meta states it and the
//               integrity check skips the graph comparison for it.
//   headline    false = a SIDE competition that runs inside a bigger one's
//               window. It is offered in the dropdown for its own span plus
//               the tail, but never becomes the app's default and never
//               enters the handover chain — the PNC sits inside the Nations
//               Championship's July–November span, and threading it into the
//               chain would hand the Six Nations 2027 its defaultFrom in
//               October 2026.
//   seasonFromFixtures
//               ESPN numbers this league's seasons by the FOLLOWING year (the
//               September 2025 tournament is "IRB Pacific Nations Cup 2026",
//               and the 2026 edition sits under season 2027), so the key and
//               label come from the year of the first fixture instead. The
//               ESPN season number is still what the fetch is keyed on.
//   knownEnd    { <published season>: "YYYY-MM-DD" } — the last day of a
//               season known before ESPN lists its last games. entryFor only
//               ever EXTENDS endDate to it, never shortens it, so it stops
//               mattering once the fixtures reach that day. Added for the
//               Nations Championship 2026, whose finals weekend (27–29 Nov at
//               Twickenham) ESPN had not listed on 19 Oct: endDate read
//               21 Nov, the last pool game, so from Sun 22 Nov 11:00 Sydney
//               time the app would have called it FINAL / FINISHED with the
//               finals still to play.
export const REGISTERED = [
  { prefix: "rnc", short: "RNC", name: "Nations Championship", espnLeagueId: 17567, knownEnd: { 2026: "2026-11-29" } },
  { prefix: "6n", short: "6N", name: "Six Nations", espnLeagueId: 180659 },
  { prefix: "trc", short: "TRC", name: "The Rugby Championship", espnLeagueId: 244293 },
  // The final is Sat 13 Nov 2027. ESPN lists the pool games only, so without
  // this the season read as over on 17 Oct and the app's dropdown let go of
  // the World Cup on 31 Oct, before the quarter-finals.
  { prefix: "rwc", short: "RWC", name: "Rugby World Cup", espnLeagueId: 164205, knownEnd: { 2027: "2027-11-13" } },
  {
    prefix: "pnc", short: "PNC", name: "Pacific Nations Cup", espnLeagueId: 256449,
    structure: "knockout", headline: false, seasonFromFixtures: true,
  },
];

// ESPN team id -> our 3-letter code. ESPN's own abbreviations disagree with
// ours for six nations (SOU/JAP/HON/SPA/ROM/TON), so the id is the join key —
// it is a fixed field, the abbreviation is presentation.
export const ESPN_CODES = {
  1: "ENG", 2: "SCO", 3: "IRE", 4: "WAL", 5: "RSA", 6: "AUS",
  8: "NZL", 9: "FRA", 10: "ARG", 14: "FIJ", 20: "ITA", 23: "JPN",
  11: "USA", 12: "ROU", 15: "SAM", 16: "TGA", 25: "CAN", 27: "POR",
  29: "URU", 81: "GEO", 289211: "ESP", 289243: "CHI", 289268: "HKG",
  289356: "ZIM",
};

// Used only to NAME the two sides of a conference once the graph has already
// proven the split. If any team in a side is unknown or the sides disagree,
// both names come out null rather than guessed.
const HEMISPHERE = {
  ENG: "North", SCO: "North", IRE: "North", WAL: "North", FRA: "North", ITA: "North",
  RSA: "South", AUS: "South", NZL: "South", ARG: "South", FIJ: "South", JPN: "South",
};

const iso = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (isoDate, n) => iso(new Date(isoDate + "T00:00:00Z").getTime() + n * 86400000);
const pairKey = (a, b) => [a, b].sort().join("|");

// ---------------------------------------------------------------------------
// The structure classifier
// ---------------------------------------------------------------------------
// Pure graph analysis over the fixture list. No model, so it cannot hallucinate
// a layout; when the graph doesn't match a known shape it returns UNKNOWN and
// the caller raises an issue rather than inventing a table.
//
//   complete graph                -> table       (Six Nations: 6 teams, 15 games)
//   complete bipartite graph      -> conference  (NC: 12 teams, 36 games, N v S)
//   N equal complete components   -> pools       (RWC: 24 teams, 36 games, 6x4)
//   anything else                 -> UNKNOWN
//
// `matches` is [{ teams: [idA, idB], date }]. Repeat meetings collapse to one
// edge: a double round robin is still a table, and multiplicity is not what
// distinguishes these three shapes.
export function classify(matches) {
  const nodes = [...new Set(matches.flatMap((m) => m.teams))];
  if (nodes.length < 2 || matches.length === 0) return { structure: "UNKNOWN", groups: null };

  const edges = new Set(matches.map((m) => pairKey(m.teams[0], m.teams[1])));
  const adj = new Map(nodes.map((n) => [n, new Set()]));
  for (const m of matches) {
    if (m.teams[0] === m.teams[1]) return { structure: "UNKNOWN", groups: null };
    adj.get(m.teams[0]).add(m.teams[1]);
    adj.get(m.teams[1]).add(m.teams[0]);
  }

  const components = connectedComponents(nodes, adj);
  const earliest = earliestByTeam(matches);
  const asGroup = (teams) => ({
    name: null,
    teams: [...teams].sort((a, b) => (earliest.get(a) ?? "") .localeCompare(earliest.get(b) ?? "")),
  });
  const orderGroups = (gs) =>
    gs
      .map(asGroup)
      .sort((a, b) => (earliest.get(a.teams[0]) ?? "").localeCompare(earliest.get(b.teams[0]) ?? ""));

  if (components.length === 1) {
    if (isComplete(nodes, edges)) return { structure: "table", groups: null };
    const sides = bipartition(nodes, adj);
    if (sides && isCompleteBipartite(sides, edges)) {
      return { structure: "conference", groups: orderGroups(sides) };
    }
    return { structure: "UNKNOWN", groups: null };
  }

  const size = components[0].length;
  const uniform = components.every((c) => c.length === size && isComplete(c, edges));
  if (uniform && size >= 3) return { structure: "pools", groups: orderGroups(components) };
  return { structure: "UNKNOWN", groups: null };
}

function connectedComponents(nodes, adj) {
  const seen = new Set();
  const out = [];
  for (const n of nodes) {
    if (seen.has(n)) continue;
    const comp = [];
    const stack = [n];
    seen.add(n);
    while (stack.length) {
      const cur = stack.pop();
      comp.push(cur);
      for (const nb of adj.get(cur)) {
        if (!seen.has(nb)) (seen.add(nb), stack.push(nb));
      }
    }
    out.push(comp);
  }
  return out;
}

// Every pair among `group` has played.
function isComplete(group, edges) {
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      if (!edges.has(pairKey(group[i], group[j]))) return false;
    }
  }
  return true;
}

// Two-colour the graph; null if any edge joins same-coloured nodes (odd cycle).
function bipartition(nodes, adj) {
  const colour = new Map();
  for (const start of nodes) {
    if (colour.has(start)) continue;
    colour.set(start, 0);
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop();
      for (const nb of adj.get(cur)) {
        if (!colour.has(nb)) (colour.set(nb, 1 - colour.get(cur)), stack.push(nb));
        else if (colour.get(nb) === colour.get(cur)) return null;
      }
    }
  }
  const a = nodes.filter((n) => colour.get(n) === 0);
  const b = nodes.filter((n) => colour.get(n) === 1);
  return a.length && b.length ? [a, b] : null;
}

// Every cross-side pair has played (intra-side pairs are already ruled out by
// the two-colouring succeeding).
function isCompleteBipartite([a, b], edges) {
  for (const x of a) for (const y of b) if (!edges.has(pairKey(x, y))) return false;
  return true;
}

function earliestByTeam(matches) {
  const first = new Map();
  for (const m of [...matches].sort((x, y) => String(x.date).localeCompare(String(y.date)))) {
    for (const t of m.teams) if (!first.has(t)) first.set(t, String(m.date));
  }
  return first;
}

// ---------------------------------------------------------------------------
// The +2-week handover rule — the whole point of the registry
// ---------------------------------------------------------------------------
// A competition stays the default selection for TWO WEEKS after its last known
// fixture, then hands over to the next one. Chaining each comp's `defaultFrom`
// to the previous comp's `defaultUntil` means the calendar is PARTITIONED: no
// gaps (the between-seasons lull belongs to the competition coming up, so the
// app shows what's next rather than a blank) and no overlaps.
//
// Comps with no published fixtures are excluded — a default that resolves to
// an empty competition is a dead end. They stay in the registry so the watcher
// (#206) can notice the day their fixtures land.
export const TAIL_DAYS = 14;

// A side competition (`headline: false`, see REGISTERED) is offered for its
// own span plus the tail — the app's dropdown expires entries on
// `defaultUntil`, so it still needs one — but it is left OUT of the chain:
// it neither inherits the previous comp's tail nor hands its own to the next.
export function chainDefaults(comps) {
  const dated = comps
    .filter((c) => c.startDate && c.endDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  let prevUntil = null;
  for (const c of dated) {
    if (c.headline === false) {
      c.defaultFrom = c.startDate;
      c.defaultUntil = addDays(c.endDate, TAIL_DAYS);
      continue;
    }
    c.defaultFrom = prevUntil ?? c.startDate;
    c.defaultUntil = addDays(c.endDate, TAIL_DAYS);
    prevUntil = c.defaultUntil;
  }
  return comps;
}

// Which competition the app should show on a given day. Returns null when the
// date falls outside every window (before the first comp, or after the last).
// Side competitions never win this — their window exists for dropdown expiry.
export function defaultCompetition(comps, today = iso(Date.now())) {
  return (
    comps.find(
      (c) => c.headline !== false && c.defaultFrom && c.defaultFrom <= today && today < c.defaultUntil,
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Registry assembly
// ---------------------------------------------------------------------------

// scheduled -> not started | live -> inside the window | complete -> finished
// announced -> a season record exists but ESPN has published no fixtures yet
// (Six Nations 2027 is in exactly this state, and is the watcher's first job).
export function statusFor(c, today) {
  if (!c.fixtureCount) return "announced";
  if (today < c.startDate) return "scheduled";
  if (today > c.endDate) return "complete";
  return "live";
}

// ESPN's stand-in for a side not yet known ("TBC", "TBD", "TBA"), by any of
// the names it prints.
export const isPlaceholderTeam = (team) =>
  [team?.abbreviation, team?.displayName, team?.name, team?.shortDisplayName].some((v) => /^\s*tb[cda]\s*$/i.test(String(v ?? "")));

// Raw scoreboard events -> one registry entry. Exported so the tests can drive
// it without the network.
export function entryFor(meta, season, events, today) {
  const matches = [];
  const teams = new Map(); // espn id -> code
  for (const e of events) {
    const comp = e.competitions?.[0];
    const sides = comp?.competitors ?? [];
    if (sides.length !== 2) continue;
    const ids = sides.map((s) => String(s.team?.id ?? ""));
    if (ids.some((id) => !id)) continue;
    // A side ESPN has not named yet is not a team. It listed the first
    // Nations Championship final as Italy v "TBC" on 17 Nov 2026; counted as
    // a thirteenth team, that row made the conference layout UNKNOWN for a
    // competition five rounds in. The game joins once both sides are named.
    if (sides.some((s, i) => !ESPN_CODES[ids[i]] && isPlaceholderTeam(s.team))) continue;
    for (const [i, id] of ids.entries()) {
      teams.set(id, ESPN_CODES[id] ?? sides[i].team?.abbreviation ?? id);
    }
    matches.push({ teams: ids, date: String(e.date ?? "").slice(0, 10) });
  }

  const dates = matches.map((m) => m.date).filter(Boolean).sort();
  // A declared format (REGISTERED `structure`) is taken as stated; everything
  // else is classified from the fixture graph.
  const { structure, groups } = !matches.length
    ? { structure: "UNKNOWN", groups: null }
    : meta.structure
      ? { structure: meta.structure, groups: null }
      : classify(matches);
  // The published season is the fixtures' year when the meta says ESPN's own
  // numbering can't be trusted for it (see REGISTERED); `season` stays the
  // vendor's number until fixtures exist to read the year from.
  const published = meta.seasonFromFixtures && dates[0] ? Number(dates[0].slice(0, 4)) : season;
  const yy = String(published).slice(2);
  // The later of the last fixture and the season's known last day (REGISTERED
  // `knownEnd`), so a season ESPN has only partly listed doesn't read as over.
  // Only once there are fixtures: an announced season stays dateless.
  const lastFixture = dates.at(-1) ?? null;
  const knownEnd = meta.knownEnd?.[published] ?? null;
  const endDate = lastFixture && knownEnd && knownEnd > lastFixture ? knownEnd : lastFixture;

  const entry = {
    key: `${meta.prefix}-${published}`,
    label: `${meta.short} '${yy}`,
    name: meta.name,
    espnLeagueId: meta.espnLeagueId,
    season: published,
    startDate: dates[0] ?? null,
    endDate,
    structure: matches.length ? structure : null,
    groups: groups && groups.map((g) => ({ ...g, teams: g.teams.map((id) => teams.get(id) ?? id) })),
    teams: [...teams.values()].sort(),
    fixtureCount: matches.length,
    status: "announced",
  };
  if (meta.headline === false) entry.headline = false;
  entry.status = statusFor(entry, today);
  if (entry.structure === "conference" && entry.groups) nameConferences(entry.groups);
  if (entry.structure === "pools" && entry.groups) namePools(entry.key, entry.groups);
  return entry;
}

// Letter each pool from the official draw (competition-rules.mjs POOL_NAMES)
// when its team set equals a drawn pool exactly — same size, same members —
// in `pool`. Anything else in a drawn competition gets `pool: null` (a group
// one team out, a 3-team group); a competition with no recorded draw is left
// untouched. `name` is never written (see the header: the shipped app prints
// it bare). Mutates and returns `groups`.
export function namePools(key, groups) {
  const drawn = POOL_NAMES[key];
  if (!drawn || !Array.isArray(groups)) return groups;
  for (const g of groups) {
    const set = new Set(g.teams ?? []);
    const hit = Object.entries(drawn).find(
      ([, teams]) => teams.length === set.size && teams.every((t) => set.has(t)),
    );
    g.pool = hit ? hit[0] : null;
  }
  return groups;
}

// Name the two conference sides only when every team in a side agrees on a
// hemisphere. A side with one unrecognised team stays null — the tab renders
// "Conference 1/2" rather than asserting a hemisphere it can't support.
function nameConferences(groups) {
  const named = groups.map((g) => {
    const hs = new Set(g.teams.map((t) => HEMISPHERE[t]));
    return hs.size === 1 && !hs.has(undefined) ? [...hs][0] : null;
  });
  if (named.every(Boolean) && new Set(named).size === groups.length) {
    groups.forEach((g, i) => (g.name = named[i]));
  }
}

const SITE = "https://site.api.espn.com/apis/site/v2/sports/rugby";
const CORE = "https://sports.core.api.espn.com/v2/sports/rugby/leagues";

async function getJson(url) {
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

// The season record tells us a season EXISTS and roughly where to look. Its
// dates are widened by 90 days either side because they are a calendar hint,
// not the competition window (see the header note) — and because the RWC
// knockout rounds will publish outside the pool-stage span once drawn.
const PAD_DAYS = 90;

async function seasonWindow(leagueId, season, fetchJson = getJson) {
  const rec = await fetchJson(`${CORE}/${leagueId}/seasons/${season}`);
  if (!rec?.startDate) return null;
  const from = addDays(iso(rec.startDate), -PAD_DAYS);
  const to = addDays(iso(rec.endDate ?? rec.startDate), PAD_DAYS);
  return { from, to };
}

const compact = (isoDate) => isoDate.replaceAll("-", "");

// 18 Sep 2026: ESPN stopped accepting date RANGES on the scoreboard endpoint.
// Every `dates=YYYYMMDD-YYYYMMDD` now answers HTTP 400 (checked from 2 days up
// to 366; Team events and the app's archive both failed on it from 15 Sep). A
// single day still works, and so does a whole calendar year — `dates=2026`
// returned all 36 events for league 17567. So a window is served by one request
// per calendar year it touches, filtered client-side to the window. That is
// fewer requests than the old 366-day slices, and sliceRange/MAX_RANGE_DAYS
// below are kept only because other code and tests still import them.
export function yearsBetween(from, to) {
  const out = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) out.push(String(y));
  return out;
}

export function inWindow(event, win) {
  const day = String(event?.date ?? "").slice(0, 10);
  return day >= win.from && day <= win.to;
}

// The scoreboard accepts at most a 366-day range and answers HTTP 400 — not a
// truncated list — for anything longer (verified 2026-07-25: 20260101-20270101
// is 200, one day more is 400). The padded season windows exceed that, so the
// range is sliced and the events merged. Deduped by event id because a slice
// boundary can land inside a competition.
export const MAX_RANGE_DAYS = 366;

export function sliceRange(from, to, span = MAX_RANGE_DAYS) {
  const out = [];
  let cursor = from;
  while (cursor <= to) {
    const end = addDays(cursor, span - 1);
    out.push({ from: cursor, to: end < to ? end : to });
    cursor = addDays(end, 1);
  }
  return out;
}

async function fetchEvents(leagueId, win, fetchJson = getJson) {
  const byId = new Map();
  for (const year of yearsBetween(win.from, win.to)) {
    const board = await fetchJson(`${SITE}/${leagueId}/scoreboard?dates=${year}`);
    // Guard the vendor's habit of answering with a stub body on HTTP 200: a
    // missing `events` array is not the same as an empty one.
    for (const e of Array.isArray(board?.events) ? board.events : []) {
      if (e?.id != null && inWindow(e, win)) byId.set(String(e.id), e);
    }
  }
  return [...byId.values()];
}

// The seasons to ask about. Last year's stay in until the middle of the year:
// chainDefaults hands the default from one competition to the next, so the
// Six Nations is "current" from mid-December only while the competition before
// it is in the list. Counted from the calendar year alone, every 1 January
// dropped that competition and left the app with no current one until February.
export const LOOK_BACK_DAYS = 180;
export function seasonsFor(today) {
  const first = Number(addDays(today, -LOOK_BACK_DAYS).slice(0, 4));
  const last = Number(today.slice(0, 4)) + 2;
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

// What the last published registry said of a league ESPN has since withdrawn
// (espn-league.mjs). Only for competitions that are over: when one the app
// still offers has vanished, the caller's error stands and the job fails.
export function carriedOver(previous, meta, seasons, today) {
  if (!previous) return null;
  const kept = (previous.competitions ?? []).filter(
    (c) => String(c.espnLeagueId) === String(meta.espnLeagueId) && seasons.includes(c.season),
  );
  if (kept.some((c) => c.fixtureCount > 0 && !(c.defaultUntil <= today))) return null;
  return kept.map((c) => ({ ...c, status: statusFor(c, today) }));
}

// Every registered competition across `seasons`, newest information wins.
// `previous` is the published competitions.json.
export async function buildRegistry(seasons, today = iso(Date.now()), { previous = null, fetchJson = getJson, withdrawn = leagueWithdrawn } = {}) {
  const out = [];
  for (const meta of REGISTERED) {
    const entries = [];
    try {
      for (const season of seasons) {
        const win = await seasonWindow(meta.espnLeagueId, season, fetchJson);
        if (!win) continue; // no such season — not announced at all
        entries.push(entryFor(meta, season, await fetchEvents(meta.espnLeagueId, win, fetchJson), today));
      }
    } catch (err) {
      const kept = isRefusal(err) && (await withdrawn(meta.espnLeagueId)) ? carriedOver(previous, meta, seasons, today) : null;
      if (!kept) throw err;
      console.log(`${meta.name}: ESPN has withdrawn the league, ${kept.length} finished season(s) kept as last published`);
      out.push(...kept);
      continue;
    }
    out.push(...entries);
  }
  // Substitute a seed for any competition the vendor has not published whole.
  // Without this the handover chain skips it entirely — see
  // seed-competitions.mjs for why that is worse than it sounds.
  for (const [i, c] of out.entries()) {
    const seed = SEEDS[c.key];
    if (seed && c.fixtureCount < seed.fixtures.length) out[i] = seededCompetition(seed, today);
  }

  // Two vendor seasons can publish under one key once the year is read from
  // the fixtures (an empty season shell beside the real one). Keep the entry
  // with the most fixtures, so an "announced" shell never shadows a live comp.
  const byKey = new Map();
  for (const c of out) {
    const have = byKey.get(c.key);
    if (!have || c.fixtureCount > have.fixtureCount) byKey.set(c.key, c);
  }
  const unique = [...byKey.values()];
  unique.sort((a, b) => (a.startDate ?? "9999").localeCompare(b.startDate ?? "9999") || a.key.localeCompare(b.key));
  return chainDefaults(unique);
}

async function main() {
  const today = iso(Date.now());
  const previous = await readFile("competitions.json", "utf8").then(JSON.parse).catch(() => null);
  const competitions = await buildRegistry(seasonsFor(today), today, { previous });
  const current = defaultCompetition(competitions, today);
  const out = {
    updatedAt: new Date().toISOString(),
    source: "espn",
    current: current?.key ?? null,
    competitions,
  };
  await writeFile("competitions.json", JSON.stringify(out, null, 1) + "\n");
  console.log(`competitions.json written — ${competitions.length} competitions, current=${out.current}`);
  for (const c of competitions) {
    console.log(
      `  ${c.key.padEnd(9)} ${String(c.structure ?? "-").padEnd(10)} ${String(c.fixtureCount).padStart(3)} games  ` +
        `${c.startDate ?? "—"}..${c.endDate ?? "—"}  ${c.status.padEnd(9)} ` +
        `default ${c.defaultFrom ?? "—"}..${c.defaultUntil ?? "—"}`,
    );
  }
  const unknown = competitions.filter((c) => c.structure === "UNKNOWN");
  if (unknown.length) console.log(`⚠️  UNKNOWN structure: ${unknown.map((c) => c.key).join(", ")}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
