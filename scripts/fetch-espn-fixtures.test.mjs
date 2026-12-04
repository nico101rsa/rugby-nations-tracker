import { test } from "node:test";
import assert from "node:assert/strict";
import { espnEntry, mergeNext, ESPN_TEAM_IDS, ESPN_LEAGUES, getJson } from "./fetch-espn-fixtures.mjs";
import { REGISTERED } from "./build-competitions.mjs";

const NOW = new Date("2026-07-15T00:00:00Z").getTime();

// Minimal ESPN core-API event shape: competitors carry team $refs whose URL
// ends in the ESPN team id.
const espnEv = (id, iso, homeId, awayId, league = "International Test Match") => ({
  id: String(id),
  date: iso,
  competitions: [{
    competitors: [
      { homeAway: "home", team: { $ref: `http://sports.core.api.espn.com/v2/sports/rugby/leagues/289234/seasons/2026/teams/${homeId}?lang=en` } },
      { homeAway: "away", team: { $ref: `http://sports.core.api.espn.com/v2/sports/rugby/leagues/289234/seasons/2026/teams/${awayId}?lang=en` } },
    ],
  }],
  __league: league,
});

test("espnEntry: home fixture vs tracked opponent", () => {
  // RSA (5) home vs NZL (8)
  const e = espnEntry(espnEv(603001, "2026-08-22T15:00Z", 5, 8), "RSA", "International Test Match", () => null);
  assert.deepEqual(e, {
    id: "espn-603001",
    venue: null,
    date: "2026-08-22T15:00Z",
    league: "International Test Match",
    opponent: "New Zealand",
    opponentCode: "NZL",
    tracked: true,
    homeAway: "H",
    us: null,
    them: null,
    result: null,
  });
});

test("espnEntry: venue from the competition (fullName + city; fullName alone when they match)", () => {
  const ev = espnEv(603005, "2026-08-22T15:00Z", 5, 8);
  ev.competitions[0].venue = { fullName: "Ellis Park", address: { city: "Johannesburg" } };
  assert.equal(espnEntry(ev, "RSA", "x", () => null).venue, "Ellis Park, Johannesburg");
  ev.competitions[0].venue = { fullName: "Twickenham" };
  assert.equal(espnEntry(ev, "RSA", "x", () => null).venue, "Twickenham");
});

test("mergeNext: duplicate ESPN entry backfills venue onto the kept vendor entry", () => {
  const vendor = [{ id: 1, date: "2026-07-18T15:40:00.000Z", opponent: "Wales", venue: null }];
  const espn = [{ id: "espn-1", date: "2026-07-18T15:40Z", opponent: "Wales", venue: "Hollywoodbets Kings Park, Durban" }];
  const merged = mergeNext(vendor, espn, NOW);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 1);
  assert.equal(merged[0].venue, "Hollywoodbets Kings Park, Durban");
});

test("espnEntry: away fixture; untracked opponent falls back to resolver name", () => {
  // ARG (10) away at Portugal (unknown id 37)
  const e = espnEntry(espnEv(603002, "2026-08-08T19:00Z", 37, 10), "ARG", "International Test Match", (id) => (id === "37" ? "Portugal" : null));
  assert.equal(e.homeAway, "A");
  assert.equal(e.opponent, "Portugal");
  assert.equal(e.opponentCode, null);
  assert.equal(e.tracked, false);
});

test("espnEntry: event not involving the team returns null", () => {
  assert.equal(espnEntry(espnEv(1, "2026-08-22T15:00Z", 1, 9), "RSA", "x", () => null), null);
});

test("mergeNext: dedupes same-day same-opponent, prefers vendor entry, sorts, caps, drops past", () => {
  const vendor = [
    { id: 16098074, date: "2026-07-18T15:40:00.000Z", league: "Nations Championship, Group Stage", opponent: "Wales", opponentCode: "WAL", tracked: true, homeAway: "H", us: null, them: null, result: null },
    { id: 16098099, date: "2027-10-03T09:00:00.000Z", league: "World Cup, Pool B", opponent: "Italy", opponentCode: "ITA", tracked: true, homeAway: "H", us: null, them: null, result: null },
  ];
  const espn = [
    // duplicate of the vendor NC fixture (same day, same opponent) — dropped
    { id: "espn-1", date: "2026-07-18T15:40Z", league: "Nations Championship", opponent: "Wales", opponentCode: "WAL", tracked: true, homeAway: "H", us: null, them: null, result: null },
    // stale past fixture — dropped
    { id: "espn-2", date: "2026-07-01T15:00Z", league: "International Test Match", opponent: "Georgia", opponentCode: null, tracked: false, homeAway: "H", us: null, them: null, result: null },
    // genuinely new — kept, lands between NC and WC
    { id: "espn-3", date: "2026-08-22T15:00Z", league: "International Test Match", opponent: "New Zealand", opponentCode: "NZL", tracked: true, homeAway: "H", us: null, them: null, result: null },
  ];
  const merged = mergeNext(vendor, espn, NOW);
  assert.deepEqual(merged.map((e) => e.id), [16098074, "espn-3", 16098099]);
});

test("mergeNext: caps at 10", () => {
  const espn = [];
  for (let i = 1; i <= 12; i++) {
    espn.push({ id: `espn-${i}`, date: `2026-09-${String(i).padStart(2, "0")}T00:00Z`, league: "Test", opponent: `T${i}`, opponentCode: null, tracked: false, homeAway: "H", us: null, them: null, result: null });
  }
  assert.equal(mergeNext([], espn, NOW).length, 10);
});

test("ESPN_TEAM_IDS covers exactly the 12 tracked nations", () => {
  assert.equal(Object.keys(ESPN_TEAM_IDS).length, 12);
  assert.equal(ESPN_TEAM_IDS.RSA, 5);
  assert.equal(ESPN_TEAM_IDS.NZL, 8);
});

// Mon 16 Nov 2026 (Sydney): one 503 from ESPN failed the catch-up run after
// its SportsAPI Pro calls were spent.
const answers = (...list) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const a = list[Math.min(calls.length, list.length) - 1];
    if (a instanceof Error) throw a;
    return { status: a.status, ok: a.status >= 200 && a.status < 300, json: async () => a.body };
  };
  return { calls, opts: { fetchImpl, sleep: async () => {} } };
};

test("getJson: a 503 is asked again and the walk carries on", async () => {
  const { calls, opts } = answers({ status: 503 }, { status: 200, body: { items: [] } });
  assert.deepEqual(await getJson("u", opts), { items: [] });
  assert.equal(calls.length, 2);
});

test("getJson: a dropped connection is asked again", async () => {
  const { calls, opts } = answers(new Error("fetch failed"), { status: 200, body: 1 });
  assert.equal(await getJson("u", opts), 1);
  assert.equal(calls.length, 2);
});

test("getJson: three 503s in a row still throw, naming the address", async () => {
  const { calls, opts } = answers({ status: 503 });
  await assert.rejects(getJson("https://x/y", opts), /HTTP 503 for https:\/\/x\/y/);
  assert.equal(calls.length, 3);
});

test("getJson: a 404 is an empty answer and a 400 is not asked twice", async () => {
  const a = answers({ status: 404 });
  assert.equal(await getJson("u", a.opts), null);
  assert.equal(a.calls.length, 1);
  const b = answers({ status: 400 });
  await assert.rejects(getJson("u", b.opts), /HTTP 400/);
  assert.equal(b.calls.length, 1);
});

// Japan's team page had no `next` on 1 Dec 2026: SportsAPI Pro carried no
// 2027 World Cup game for it and ESPN's walk did not ask the World Cup.
test("ESPN_LEAGUES walks every headline competition the registry knows", () => {
  for (const c of REGISTERED.filter((r) => r.headline !== false)) {
    assert.ok(String(c.espnLeagueId) in ESPN_LEAGUES, `${c.name} (${c.espnLeagueId}) is not walked for team pages`);
  }
});

test("mergeNext: one untracked opponent under two vendor spellings is one game", () => {
  const row = (id, opponent) => ({ id, date: "2027-10-15T09:30:00.000Z", opponent, opponentCode: null, tracked: false, homeAway: "H", venue: null });
  const merged = mergeNext([row(1, "USA")], [row("espn-2", "United States of America")], Date.parse("2026-12-04T00:00:00Z"));
  assert.deepEqual(merged.map((e) => e.id), [1]);
});
