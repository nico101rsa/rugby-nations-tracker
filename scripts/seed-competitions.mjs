// Announced competitions ESPN hasn't published yet.
//
// WHY THIS EXISTS. On 2026-07-25 the 2027 Six Nations was publicly announced —
// 15 fixtures, 5 Feb to 13 Mar 2027 — and ESPN's feed carried the season shell
// with ZERO events. Left alone that produces a genuinely bad outcome: the
// registry skips competitions with no fixtures (a dropdown entry with nothing
// behind it is a dead end), so the handover chain jumps straight from the
// Nations Championship to the World Cup, and the biggest northern-hemisphere
// tournament of the year runs for six weeks completely invisible in the app —
// during precisely the months nobody is watching the pipeline.
//
// This is the same shape of problem, and the same solution, as
// static-fixtures.mjs: seed the announced schedule from public sources, and let
// the vendor record supersede it the moment it appears. Nothing here is
// permanent — see supersede() below.
//
// ⚠️ SOURCING AND ITS LIMITS. Dates, rounds and pairings are cross-checked
// against two sources that agree on all 15 matches: Wikipedia's "2027 Six
// Nations Championship" and Scottish Rugby's official fixture announcement
// (which confirms Scotland's R1 Italy home, R2 Wales home, R3 France away on
// the Sunday, R4 Ireland home on the Friday night, R5 England away as the
// middle Super Saturday match).
//
// KICKOFF TIMES ARE CONFIRMED (since Mon 14 Dec 2026). They were marked TBC
// from July, when two sources disagreed on Scotland v Wales (16:40 v 16:10)
// and Scottish Rugby said most times were not yet confirmed. Six Nations
// Rugby's announcement of 9 Mar 2026 gave every time, in GMT; Irish Rugby's
// listing of it, the BBC, Sky Sports and the Irish Times carry all fifteen and
// agree with the hours below, as does SportsAPI Pro's listing of each game
// (team-events.json `next`), which the Team page was already printing while
// Fixtures said "TBC". Scotland v Wales is 16:40. So the rows are
// `timeTBC: false`: the app prints the time, reminders cover the games and
// the calendars carry a timed event. ESPN's rows replace these when it
// publishes. (sixnationsrugby.com itself cannot be reached from a cloud
// session; the check was made against the sources above.)

// The 2027 Six Nations. [round, home, away, dateISO], kickoffs in GMT (UTC).
const SIX_NATIONS_2027 = [
  // Round 1
  ["1", "IRE", "ENG", "2027-02-05T20:10:00Z"],
  ["1", "SCO", "ITA", "2027-02-06T14:10:00Z"],
  ["1", "FRA", "WAL", "2027-02-06T16:40:00Z"],
  // Round 2
  ["2", "ITA", "IRE", "2027-02-13T14:10:00Z"],
  ["2", "SCO", "WAL", "2027-02-13T16:40:00Z"],
  ["2", "ENG", "FRA", "2027-02-14T15:10:00Z"],
  // Round 3
  ["3", "WAL", "IRE", "2027-02-20T14:10:00Z"],
  ["3", "ENG", "ITA", "2027-02-20T16:40:00Z"],
  ["3", "FRA", "SCO", "2027-02-21T15:10:00Z"],
  // Round 4 (one rest week after Round 3)
  ["4", "SCO", "IRE", "2027-03-05T20:10:00Z"],
  ["4", "ITA", "FRA", "2027-03-06T14:10:00Z"],
  ["4", "WAL", "ENG", "2027-03-06T16:40:00Z"],
  // Round 5 — Super Saturday
  ["5", "ITA", "WAL", "2027-03-13T14:10:00Z"],
  ["5", "ENG", "SCO", "2027-03-13T16:40:00Z"],
  ["5", "IRE", "FRA", "2027-03-13T20:10:00Z"],
];

const VENUES = {
  IRE: "Aviva Stadium, Dublin",
  SCO: "Scottish Gas Murrayfield, Edinburgh",
  FRA: "Stade de France, Saint-Denis",
  ITA: "Stadio Olimpico, Rome",
  ENG: "Twickenham Stadium, London",
  WAL: "Principality Stadium, Cardiff",
};

const NAMES = {
  ENG: "England", FRA: "France", IRE: "Ireland",
  ITA: "Italy", SCO: "Scotland", WAL: "Wales",
};

// Seeds keyed by the registry key they stand in for.
export const SEEDS = {
  "6n-2027": {
    key: "6n-2027",
    label: "6N '27",
    name: "Six Nations",
    espnLeagueId: 180659,
    season: 2027,
    // Announced 2026-07-25; sources in the header note.
    fixtures: SIX_NATIONS_2027.map(([round, home, away, date]) => ({
      id: `seed-6n2027-${home.toLowerCase()}-${away.toLowerCase()}`,
      date,
      timeTBC: false,
      round,
      home: { code: home, name: NAMES[home], tracked: true },
      away: { code: away, name: NAMES[away], tracked: true },
      venue: VENUES[home] ?? null,
      comp: { key: "6n-2027", label: "6N '27", kind: "competition" },
      seeded: true,
    })),
  },
};

// A seed stands until the vendor lists the WHOLE season, and gives way game by
// game. The first version stood all fifteen down the moment ESPN carried one,
// for want of a key to match a seeded game with a vendor's. There is one: in a
// single round robin two teams meet once. What the old rule cost was found on 27
// Dec 2026, before it happened: ESPN listing Ireland v England alone would have
// taken the other fourteen Six Nations games off the app, as one listed final
// did to the other five on 17 Nov.
//
// The registry entry says `seeded: true` for as long as the seed stands
// (build-competitions.mjs keeps the seed's entry while ESPN has fewer games than
// it). The flag is what this asks, never the count: the count is the seed's own.
export function applicableSeeds(registry) {
  const byKey = new Map((registry?.competitions ?? []).map((c) => [c.key, c]));
  return Object.values(SEEDS).filter((s) => {
    const entry = byKey.get(s.key);
    return entry ? entry.seeded === true : false;
  });
}

// The seeded games the vendor has no row for. `rows`: the vendor's, as published.
const pair = (f) => [f.home?.code, f.away?.code].sort().join("-");
export function seededFixtures(registry, rows = []) {
  return applicableSeeds(registry).flatMap((s) => {
    const listed = new Set(rows.filter((r) => r.comp?.key === s.key).map(pair));
    return s.fixtures.filter((f) => !listed.has(pair(f)));
  });
}

// A played game ESPN never listed has no live source and no final from there. The
// live check keeps the second vendor's (second-scores.mjs, laid over later); what
// it missed comes from the third, SportsAPI Pro, through the Team pages: both
// teams' own lists have to give the same score.
export function fillFromTeamPages(rows, teams, { nowMs = Date.now(), log = console.log } = {}) {
  const said = (code, opp, date) => {
    const e = (teams?.[code]?.last ?? []).find((g) => g.opponentCode === opp && Math.abs(Date.parse(g.date) - Date.parse(date)) < 3 * 86400000);
    return Number.isFinite(e?.us) && Number.isFinite(e?.them) ? [e.us, e.them] : null;
  };
  return rows.map((f) => {
    if (!f.seeded || f.homeScore != null || nowMs - Date.parse(f.date) < 2.5 * 3600000) return f;
    const h = said(f.home.code, f.away.code, f.date), a = said(f.away.code, f.home.code, f.date);
    if (!h || !a || h[0] !== a[1] || h[1] !== a[0]) return f;
    log(`result from the Team pages: ${f.home.code} ${h[0]}-${h[1]} ${f.away.code}`);
    return { ...f, homeScore: h[0], awayScore: h[1] };
  });
}

// A seed's competition entry, shaped like build-competitions' entryFor output
// so the registry can carry it unchanged. Structure is asserted rather than
// classified: a 6-team single round robin IS a table, and the graph would say
// so — but stating it here keeps the seed honest if a fixture is ever mistyped,
// because the integrity check recomputes it and compares.
export function seededCompetition(seed, today = new Date().toISOString().slice(0, 10)) {
  const dates = seed.fixtures.map((f) => f.date.slice(0, 10)).sort();
  const teams = [...new Set(seed.fixtures.flatMap((f) => [f.home.code, f.away.code]))].sort();
  return {
    key: seed.key,
    label: seed.label,
    name: seed.name,
    espnLeagueId: seed.espnLeagueId,
    season: seed.season,
    startDate: dates[0],
    endDate: dates.at(-1),
    structure: "table",
    groups: null,
    teams,
    fixtureCount: seed.fixtures.length,
    status: today > dates.at(-1) ? "finished" : today >= dates[0] ? "live" : "scheduled",
    seeded: true,
  };
}
