// The 2027 Six Nations played through before it starts: ESPN listing none of it,
// one game, a round and a half, or all of it, looked at after every round. Every
// game must be in the app once, every played one with its result, and the table
// must count them all. Written on 27 Dec 2026, when ESPN listed none and the old
// rules lost fourteen games the day it listed one, and each result a day after
// it was played while it listed none.
import test from "node:test";
import assert from "node:assert/strict";
import { buildRegistry, seasonsFor } from "./build-competitions.mjs";
import { fetchLeagueFixtures, keepsResults } from "./fetch-league-fixtures.mjs";
import { buildFixtures, seededRows } from "./build-fixtures.mjs";
import { SEEDS } from "./seed-competitions.mjs";
import { ESPN_TEAM_IDS } from "./fetch-espn-fixtures.mjs";
import { competitionEntry } from "./build-standings.mjs";
import { trustProblems } from "./trust-check.mjs";

const GAMES = SEEDS["6n-2027"].fixtures, DAY = 86400000;
const score = (i) => [20 + (i % 7), 10 + (i % 5)];
const event = (g, i) => ({ id: String(900000 + i), date: g.date.replace(":00Z", "Z"), competitions: [{ competitors: [g.home, g.away].map((s, n) => ({ homeAway: n ? "away" : "home", team: { id: String(ESPN_TEAM_IDS[s.code]), displayName: s.name, abbreviation: s.code } })) }] });

async function season(listed, now) {
  const today = new Date(now).toISOString().slice(0, 10);
  const fetchJson = async (url) => {
    if (/leagues\/180659\/seasons\/2027$/.test(url)) return { startDate: "2027-01-01T05:00Z", endDate: "2027-12-31T05:00Z" };
    if (/180659\/scoreboard\?dates=2027/.test(url)) return { events: listed.map((i) => event(GAMES[i], i)) };
    return url.includes("/scoreboard") ? { events: [] } : null;
  };
  const registry = { competitions: await buildRegistry(seasonsFor(today), today, { fetchJson }) };
  const comp = registry.competitions.find((c) => c.key === "6n-2027");
  const league = await fetchLeagueFixtures(registry, fetchJson, now - DAY);
  const resultKeys = new Set(registry.competitions.filter((c) => keepsResults(c, today)).map((c) => c.key));
  const played = GAMES.map((g, i) => [g, i]).filter(([g]) => Date.parse(g.date) + 3 * 3600000 < now);
  const scores = Object.fromEntries(played.filter(([, i]) => listed.includes(i)).map(([, i]) => [`espn-${900000 + i}`, { home: score(i)[0], away: score(i)[1], live: false, short: "FT" }]));
  const rows = buildFixtures(league.events, league.names, { results: [], fixtures: [] }, { now: now - DAY, scores, resultKeys });
  const teams = {};
  for (const [g, i] of played) for (const [me, opp, us, them, ha] of [[g.home, g.away, ...score(i), "H"], [g.away, g.home, ...[...score(i)].reverse(), "A"]]) (teams[me.code] ??= { last: [], next: [] }).last.push({ date: g.date, opponentCode: opp.code, homeAway: ha, us, them });
  return { comp, rows: [...rows, ...seededRows(registry, rows, { now: now - DAY, resultKeys, teams, nowMs: now, log: () => {} })], played };
}

const looks = [["before it starts", "2027-01-15"], ["after round 1", "2027-02-08"], ["after round 2", "2027-02-16"], ["after round 4", "2027-03-08"], ["after the last game", "2027-03-15"]];
for (const [name, listed] of [["none of it", []], ["one game", [0]], ["a round and a half", [0, 1, 2, 3, 4]], ["all of it", GAMES.map((_, i) => i)]]) {
  test(`ESPN lists ${name}: all fifteen games stay, with their results and the table`, async () => {
    for (const [when, day] of looks) {
      const { comp, rows, played } = await season(listed, Date.parse(`${day}T06:00:00Z`)), at = `${name}, ${when}`;
      assert.equal(new Set(rows.map((f) => [f.home.code, f.away.code].sort().join("-"))).size, 15, at);
      assert.equal(rows.length, 15, at);
      assert.equal(rows.filter((f) => f.homeScore != null).length, played.length, `${at}: results`);
      assert.equal(comp.fixtureCount, 15, at);
      assert.equal(comp.seeded === true, listed.length < 15, at);
      const table = competitionEntry(comp, { nations: null, fixtures: { fixtures: rows }, now: new Date(`${day}T06:00:00Z`) });
      if (played.length) assert.equal(table.groups[0].rows.reduce((n, r) => n + r.P, 0), played.length * 2, `${at}: table`);
    }
  });
}

test("a result is taken from the Team pages only when both teams' lists agree", () => {
  const registry = { competitions: [{ key: "6n-2027", seeded: true, fixtureCount: 15 }] }, now = Date.parse("2027-02-07T00:00:00Z");
  const page = (opp, us, them) => ({ last: [{ date: GAMES[0].date, opponentCode: opp, us, them }], next: [] });
  const row = (teams) => seededRows(registry, [], { now: now - DAY, resultKeys: new Set(["6n-2027"]), teams, nowMs: now, log: () => {} }).find((f) => f.id === "seed-6n2027-ire-eng");
  assert.equal(row({ IRE: page("ENG", 24, 20), ENG: page("IRE", 20, 24) }).homeScore, 24);
  assert.equal(row({ IRE: page("ENG", 24, 20), ENG: page("IRE", 24, 20) }).homeScore, undefined);
  assert.equal(row({ IRE: page("ENG", 24, 20) }).homeScore, undefined);
});

test("two of our own lists that differ on who is at home are noticed before kickoff", () => {
  const files = (homeAway) => ({ "fixtures.json": { updatedAt: "2027-01-30T00:00:00Z", fixtures: GAMES }, "team-events.json": { teams: { IRE: { last: [], next: [{ date: GAMES[0].date, opponentCode: "ENG", homeAway }] } } } });
  const ids = (ha) => trustProblems({ now: Date.parse("2027-01-30T00:00:00Z"), phone: files(ha), main: files(ha) }).map((p) => p.id).filter((x) => x.startsWith("home-"));
  assert.deepEqual([ids("H"), ids("A")], [[], ["home-feeds 2027-02-05 ENG-IRE"]]);
});
