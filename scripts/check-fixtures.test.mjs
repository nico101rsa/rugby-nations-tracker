import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  crossFeed, seedHygiene, dropped, seasonShape, horizon, checkFixtures,
  SEED_WARN_DAYS, MIN_FUTURE_ROWS, NEXT_CAP,
} from "./check-fixtures.mjs";

const NOW = Date.parse("2026-12-04T00:00:00Z");
const fx = (id, date, home, away, extra = {}) => ({ id, date, home: { code: home }, away: { code: away }, comp: { label: "TEST", kind: "test" }, ...extra });
const nx = (id, date, opponentCode, homeAway = "H", extra = {}) => ({ id, date, opponentCode, opponent: opponentCode, homeAway, league: "Test", ...extra });
const titles = (ps) => ps.map((p) => p.title);

// ── crossFeed ──
test("crossFeed: the same games on the same days is clean", () => {
  const fixtures = [fx("a", "2027-02-05T20:10:00Z", "IRE", "ENG")];
  const teams = { IRE: { next: [nx(1, "2027-02-05T20:10:00.000Z", "ENG")] }, ENG: { next: [nx(1, "2027-02-05T20:10:00.000Z", "IRE", "A")] } };
  assert.deepEqual(crossFeed({ fixtures }, { teams }, { now: NOW }), []);
});

test("crossFeed: the 4 Dec 2026 fault, Ireland v England a day apart, is one finding", () => {
  const fixtures = [fx("seed-6n2027-ire-eng", "2027-02-05T20:10:00Z", "IRE", "ENG", { timeTBC: true })];
  const teams = { IRE: { next: [nx(17537422, "2027-02-06T20:10:00.000Z", "ENG")] }, ENG: { next: [nx(17537422, "2027-02-06T20:10:00.000Z", "IRE", "A")] } };
  const [p, ...rest] = crossFeed({ fixtures }, { teams }, { now: NOW });
  assert.equal(rest.length, 0);
  assert.equal(p.title, "Fixtures: the feeds disagree on upcoming games");
  assert.equal(p.detail.match(/two different days/g).length, 1, "told once, not once per team");
  assert.match(p.detail, /2027-02-05T20:10:00Z/);
  assert.match(p.detail, /17537422/);
});

test("crossFeed: a placeholder hour the other side of midnight is the same day", () => {
  const fixtures = [fx("seed-x", "2027-07-10T07:05:00Z", "NZL", "RSA", { timeTBC: true })];
  const teams = { NZL: { next: [nx(5, "2027-07-09T23:05:00.000Z", "RSA")] }, RSA: { next: [nx(5, "2027-07-09T23:05:00.000Z", "NZL", "A")] } };
  assert.deepEqual(crossFeed({ fixtures }, { teams }, { now: NOW }), []);
});

test("crossFeed: a game on one feed only is raised from either side", () => {
  const teams = { RSA: { next: [] }, NZL: { next: [] }, AUS: { next: [nx(9, "2027-08-21T15:00:00Z", "RSA", "A")] } };
  const onlyFixtures = crossFeed({ fixtures: [fx("a", "2027-07-10T07:05:00Z", "NZL", "RSA")] }, { teams: { RSA: { next: [] }, NZL: { next: [] } } }, { now: NOW });
  assert.match(onlyFixtures[0].detail, /not on South Africa's list/);
  assert.match(onlyFixtures[0].detail, /not on New Zealand's list/);
  const onlyNext = crossFeed({ fixtures: [] }, { teams }, { now: NOW });
  assert.match(onlyNext[0].detail, /not in fixtures\.json, so Fixtures does not show it/);
});

test("crossFeed: a full list's cap is not a fault; an untracked opponent and a projected final are not compared", () => {
  const next = Array.from({ length: NEXT_CAP }, (_, i) => nx(i, new Date(Date.parse("2027-01-02T12:00:00Z") + i * 7 * 86400000).toISOString(), "ZZZ"));
  const teams = { RSA: { next }, NZL: { next: [nx("n", "2027-10-30T08:00:00Z", "RSA")] } };
  const fixtures = [
    fx("late", "2027-10-30T08:00:00Z", "NZL", "RSA"),
    fx("usa", "2027-06-01T08:00:00Z", "RSA", "USA"),
    fx("final", "2027-06-05T08:00:00Z", "NZL", "RSA", { final: { projected: true } }),
  ];
  assert.deepEqual(crossFeed({ fixtures }, { teams }, { now: NOW }), []);
});

test("crossFeed: one game listed twice on a team's list", () => {
  const teams = { JPN: { next: [nx(1, "2027-10-01T09:00:00Z", "USA"), nx("espn-2", "2027-10-01T09:00:00Z", "USA")] } };
  const [p] = crossFeed({ fixtures: [] }, { teams }, { now: NOW });
  assert.match(p.detail, /two games within a day/);
});

// ── seedHygiene ──
test("seedHygiene: a hand-entered row is raised from three weeks out, by game, and not before or after", () => {
  const at = (days) => new Date(NOW + days * 86400000).toISOString();
  const row = (days, extra = {}) => fx(`seed-${days}`, at(days), "AUS", "NZL", { seeded: true, announced: true, timeTBC: true, ...extra });
  assert.deepEqual(seedHygiene([row(SEED_WARN_DAYS + 1)], { now: NOW, watched: [] }), []);
  assert.deepEqual(seedHygiene([row(-1)], { now: NOW, watched: [] }), []);
  assert.deepEqual(seedHygiene([fx("espn-1", at(3), "AUS", "NZL")], { now: NOW, watched: [] }), [], "a vendor row is not hand-entered");
  const [p] = seedHygiene([row(SEED_WARN_DAYS - 1)], { now: NOW, watched: [] });
  assert.match(p.title, /^Fixtures: AUS v NZL on \d{4}-\d\d-\d\d is still a hand-entered row$/);
  assert.match(p.detail, /time is still TBC/);
});

test("seedHygiene: a lead is raised on its re-check day and not before", () => {
  const watched = [{ what: "A v B", from: "Wikipedia", recheckBy: "2026-12-04" }, { what: "C v D", from: "press", recheckBy: "2026-12-18" }];
  const [p, ...rest] = seedHygiene([], { now: NOW, watched });
  assert.equal(rest.length, 0);
  assert.equal(p.title, "Fixtures: games waiting on a union's date are due a re-check");
  assert.match(p.detail, /A v B/);
  assert.doesNotMatch(p.detail, /C v D/);
  assert.deepEqual(seedHygiene([], { now: NOW - 86400000, watched }), []);
});

// ── dropped ──
test("dropped: half the World Cup leaving the feed is raised; a moved game and a played one are not", () => {
  const prev = [
    fx("rwc-1", "2027-10-01T09:00:00Z", "AUS", "HKG"),
    fx("rwc-2", "2027-10-02T09:00:00Z", "NZL", "CHI"),
    fx("moved", "2027-07-10T07:05:00Z", "NZL", "RSA"),
    fx("tomorrow", "2026-12-05T07:05:00Z", "ENG", "FRA"),
    fx("kept", "2027-02-05T20:10:00Z", "IRE", "ENG"),
  ];
  const next = [fx("moved-new-id", "2027-07-09T07:05:00Z", "NZL", "RSA"), fx("kept", "2027-02-05T20:10:00Z", "IRE", "ENG")];
  const [p, ...rest] = dropped({ fixtures: prev }, { fixtures: next }, { now: NOW });
  assert.equal(rest.length, 0);
  assert.equal(p.title, "Fixtures: upcoming games left fixtures.json");
  assert.match(p.detail, /^2 games were/);
  assert.match(p.detail, /rwc-1/);
  assert.match(p.detail, /rwc-2/);
  assert.doesNotMatch(p.detail, /moved|tomorrow|kept/);
  assert.deepEqual(dropped({ fixtures: next }, { fixtures: next }, { now: NOW }), []);
});

// ── seasonShape ──
const archive = { games: {
  RSA: { 1: { date: "2026-08-08T15:00:00Z" }, 2: { date: "2026-08-15T15:00:00Z" }, 3: { date: "2026-07-04T15:00:00Z" }, 4: { date: "2025-08-01T15:00:00Z" } },
  ENG: { 1: { date: "2026-08-01T15:00:00Z" } },
} };

test("seasonShape: the incident. South Africa played twice last August and has nothing next August", () => {
  const [p, ...rest] = seasonShape(archive, [fx("a", "2027-07-10T07:05:00Z", "NZL", "RSA")], { now: NOW });
  assert.equal(rest.length, 0);
  assert.equal(p.title, "Fixtures: no games listed for August 2027 for nations that played then last year");
  assert.match(p.detail, /^South Africa each played/);
  assert.doesNotMatch(p.detail, /England/, "one game last year is not a pattern");
});

test("seasonShape: a listed game, an acknowledgement, or a month beyond the look-ahead silences it", () => {
  assert.deepEqual(seasonShape(archive, [fx("a", "2027-08-21T15:00:00Z", "RSA", "AUS")], { now: NOW }), []);
  assert.deepEqual(seasonShape(archive, [], { now: NOW, acks: { "2027-08": "no window in a World Cup year" } }), []);
  assert.deepEqual(seasonShape(archive, [], { now: NOW, acks: { "RSA 2027-08": "x" } }), []);
  assert.equal(seasonShape(archive, [], { now: NOW, acks: { "ENG 2027-08": "x" } }).length, 1);
  assert.deepEqual(seasonShape(archive, [], { now: NOW, months: 7 }), []);
  assert.deepEqual(seasonShape(null, [], { now: NOW }), []);
});

// ── horizon ──
test("horizon: a feed that has all but stopped, and a nation with nothing ahead", () => {
  const codes = ["RSA", "NZL"];
  const many = Array.from({ length: MIN_FUTURE_ROWS }, (_, i) => fx(`r${i}`, "2027-03-01T12:00:00Z", "RSA", "NZL"));
  assert.deepEqual(horizon(many, { now: NOW, codes }), []);
  assert.deepEqual(titles(horizon(many.slice(1), { now: NOW, codes })), ["Fixtures: fixtures.json has almost no upcoming games"]);
  const noNzl = many.map((f) => ({ ...f, away: { code: "AUS" } }));
  const [p] = horizon(noNzl, { now: NOW, codes });
  assert.equal(p.title, "Fixtures: a nation has no upcoming game listed at all");
  assert.match(p.detail, /^New Zealand:/);
  assert.equal(horizon([], { now: NOW, codes }).length, 2);
});

// ── the whole thing ──
test("checkFixtures: every title starts 'Fixtures:', is unique in a run, and carries no date that would defeat the open-issue dedupe", () => {
  const ps = checkFixtures({
    fixtures: { fixtures: [fx("seed-6n2027-ire-eng", "2027-02-05T20:10:00Z", "IRE", "ENG")] },
    teamEvents: { teams: { IRE: { next: [nx(1, "2027-02-06T20:10:00Z", "ENG")] }, ENG: { next: [] } } },
    archive, prev: { fixtures: [fx("gone", "2027-10-01T09:00:00Z", "AUS", "HKG")] }, now: NOW,
    watched: [{ what: "x", from: "y", recheckBy: "2026-12-01" }],
  });
  assert.ok(ps.length >= 5);
  for (const p of ps) {
    assert.match(p.title, /^Fixtures: /);
    assert.ok(p.kind && p.detail);
  }
  assert.equal(new Set(titles(ps)).size, ps.length);
  // Same inputs a day later: the same titles, so nothing is filed twice.
  const again = checkFixtures({
    fixtures: { fixtures: [fx("seed-6n2027-ire-eng", "2027-02-05T20:10:00Z", "IRE", "ENG")] },
    teamEvents: { teams: { IRE: { next: [nx(1, "2027-02-06T20:10:00Z", "ENG")] }, ENG: { next: [] } } },
    archive, prev: { fixtures: [fx("gone", "2027-10-01T09:00:00Z", "AUS", "HKG")] }, now: NOW + 86400000,
    watched: [{ what: "x", from: "y", recheckBy: "2026-12-01" }],
  });
  assert.deepEqual(titles(again), titles(ps));
});

test("the committed feeds: the watch runs on them and every finding is well formed", async () => {
  const json = (p) => readFile(new URL(`../${p}`, import.meta.url), "utf8").then(JSON.parse);
  const [fixtures, teamEvents, archive] = await Promise.all([json("fixtures.json"), json("team-events.json"), json("team-events-archive.json")]);
  const ps = checkFixtures({ fixtures, teamEvents, archive, prev: fixtures, acks: {} });
  for (const p of ps) assert.match(p.title, /^Fixtures: /);
  assert.ok(!titles(ps).includes("Fixtures: upcoming games left fixtures.json"), "a file compared with itself drops nothing");
});

test("fixture-acks.json parses and every key is a month or a nation and a month", async () => {
  const acks = JSON.parse(await readFile(new URL("./fixture-acks.json", import.meta.url), "utf8"));
  for (const [k, v] of Object.entries(acks)) {
    assert.match(k, /^([A-Z]{3} )?\d{4}-\d{2}$/);
    assert.equal(typeof v, "string", "the value is the reason");
  }
});
