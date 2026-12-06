import { test } from "node:test";
import assert from "node:assert/strict";
import { ANNOUNCED_FIXTURES, SAME_GAME_DAYS, WATCHED, announcedNext, standing } from "./seed-announced.mjs";
import { checkIntegrity } from "./check-competitions.mjs";
import { compFor } from "./build-fixtures.mjs";
import { CODE_NAMES } from "./fetch-espn-fixtures.mjs";

const vendorRow = (date, home, away, comp = { key: "test", label: "TEST", kind: "test" }) => ({
  id: `espn-${date}-${home}-${away}`, date, timeTBC: false,
  home: { code: home }, away: { code: away }, comp,
});
const ids = (rows) => rows.map((r) => r.id);

test("every announced row is in the published shape, time TBC, between tracked nations", () => {
  assert.ok(ANNOUNCED_FIXTURES.length > 0);
  assert.equal(new Set(ids(ANNOUNCED_FIXTURES)).size, ANNOUNCED_FIXTURES.length, "ids are unique");
  for (const f of ANNOUNCED_FIXTURES) {
    assert.match(f.id, /^seed-\d{4}-\d{2}-\d{2}-[a-z]{3}-[a-z]{3}$/);
    assert.equal(f.date, new Date(f.date).toISOString());
    assert.equal(f.timeTBC, true, `${f.id}: a seeded time is never shown`);
    assert.equal(f.seeded, true);
    assert.equal(f.announced, true);
    for (const side of [f.home, f.away]) {
      assert.equal(side.name, CODE_NAMES[side.code], `${f.id}: ${side.code}`);
      assert.equal(side.tracked, true);
    }
    assert.notEqual(f.home.code, f.away.code);
    assert.ok(f.source, `${f.id}: says who announced it`);
    assert.ok(f.venue === null || /, /.test(f.venue), `${f.id}: venue is "Ground, City" or null`);
  }
});

test("a competition row carries the tag the vendor's row will carry", () => {
  for (const f of ANNOUNCED_FIXTURES.filter((r) => r.comp.kind === "competition")) {
    assert.deepEqual(f.comp, compFor("The Rugby Championship", new Date(f.date).getUTCFullYear()));
  }
});

test("standing: with nothing from the vendor every future row stands, without its source note", () => {
  const out = standing([], { now: Date.parse("2026-12-03T00:00:00Z") });
  assert.deepEqual(ids(out), ids(ANNOUNCED_FIXTURES));
  assert.ok(out.every((r) => !("source" in r)));
});

test("standing: a row whose day has passed is dropped", () => {
  const first = ANNOUNCED_FIXTURES[0];
  const out = standing([], { now: Date.parse(first.date) + 1 });
  assert.ok(!ids(out).includes(first.id));
});

test("standing: the vendor listing the same two teams within three days stands a row down, either way round", () => {
  const table = [ANNOUNCED_FIXTURES.find((r) => r.comp.kind === "test")];
  const [s] = table;
  const near = new Date(Date.parse(s.date) + (SAME_GAME_DAYS - 1) * 86400000).toISOString();
  const far = new Date(Date.parse(s.date) + (SAME_GAME_DAYS + 2) * 86400000).toISOString();
  assert.deepEqual(standing([vendorRow(near, s.away.code, s.home.code)], { table }), []);
  assert.deepEqual(ids(standing([vendorRow(far, s.home.code, s.away.code)], { table })), [s.id], "a week later is another game");
  assert.deepEqual(ids(standing([vendorRow(near, s.home.code, "ENG")], { table })), [s.id]);
});

test("standing: one vendor game of a competition stands down that game only, never the rest of the competition", () => {
  const trc = ANNOUNCED_FIXTURES.filter((r) => r.comp.kind === "competition");
  const listed = trc[0];
  const out = standing([vendorRow(listed.date, listed.home.code, listed.away.code, listed.comp)]);
  assert.deepEqual(ids(out), ids(ANNOUNCED_FIXTURES.filter((r) => r.id !== listed.id)));
  assert.equal(out.filter((r) => r.comp.key === listed.comp.key).length, trc.length - 1);
});

test("standing: another announced row never stands a row down", () => {
  assert.deepEqual(ids(standing(ANNOUNCED_FIXTURES)), ids(ANNOUNCED_FIXTURES));
});

test("the integrity check lets an announced competition row through, and still raises a vendor one", () => {
  const registry = { current: "6n-2027", competitions: [{
    key: "6n-2027", name: "Six Nations", season: 2027, structure: "table", fixtureCount: 0,
    teams: [], groups: null, startDate: "2027-02-05", endDate: "2027-03-13",
    defaultFrom: "2026-12-12", defaultUntil: "2027-03-27",
  }] };
  const orphans = (fixtures) => checkIntegrity(registry, { fixtures }, "2026-12-20").filter((p) => p.kind === "orphaned-fixtures");
  assert.deepEqual(orphans(standing([])), []);
  assert.equal(orphans([vendorRow("2027-07-10T07:05:00Z", "NZL", "RSA", { key: "trc-2027", label: "TRC '27", kind: "competition" })]).length, 1);
});

// ---- announcedNext: the same rows from one team's side (team-events.json)

const NOW = Date.parse("2026-12-03T00:00:00Z");
const nextRow = (date, opponentCode, league = "World Cup, Pool B") => ({ id: 1, date, league, opponentCode, opponent: opponentCode, tracked: true, homeAway: "H" });

test("announcedNext: South Africa's games from South Africa's side, in the team-events shape", () => {
  const out = announcedNext("RSA", [nextRow("2027-10-03T03:45:00.000Z", "ITA")], { now: NOW });
  const rows = out.map((e) => [e.date.slice(0, 10), e.opponentCode, e.homeAway, e.league]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(rows, [
    ["2027-07-10", "NZL", "A", "The Rugby Championship"],
    ["2027-07-17", "NZL", "A", "The Rugby Championship"],
    ["2027-07-31", "ARG", "H", "The Rugby Championship"],
    ["2027-08-07", "ARG", "A", "The Rugby Championship"],
    ["2027-08-21", "AUS", "H", "The Rugby Championship"],
    ["2027-08-28", "AUS", "H", "The Rugby Championship"],
    ["2027-09-18", "FIJ", "A", "International Test Match"],
  ]);
  for (const e of out) {
    assert.equal(e.timeTBC, true);
    assert.equal(e.tracked, true);
    assert.equal(e.opponent, CODE_NAMES[e.opponentCode]);
    assert.deepEqual([e.us, e.them, e.result], [null, null, null]);
  }
  const sorted = [...out].sort((a, b) => a.date.localeCompare(b.date));
  assert.equal(sorted[0].venue, "Eden Park, Auckland", "the venue the union named (NZR, 7 Dec 2026)");
  assert.ok(!("venue" in out.find((e) => e.opponentCode === "ARG")), "no venue until a union names one");
  assert.equal(out.find((e) => e.opponentCode === "FIJ").venue, "Central Coast Stadium, Gosford");
  assert.equal(announcedNext("AUS", [], { now: NOW }).find((e) => e.opponentCode === "IRE").homeAway, "H");
  assert.deepEqual(announcedNext("WAL", [], { now: NOW }), []);
});

test("announcedNext: stands down game by game; a vendor row elsewhere in the competition changes nothing", () => {
  const fiji = announcedNext("RSA", [nextRow("2027-09-17T09:00:00.000Z", "FIJ", "International Test Match")], { now: NOW });
  assert.ok(!fiji.some((e) => e.opponentCode === "FIJ"));
  assert.equal(fiji.length, 6);
  const trc = announcedNext("RSA", [nextRow("2027-08-21T15:00:00.000Z", "AUS", "The Rugby Championship")], { now: NOW });
  // The vendor's 21 Aug row replaces that game only; the 28 Aug one stands.
  assert.deepEqual(trc.map((e) => `${e.date.slice(5, 10)} ${e.opponentCode}`).sort(), ["07-10 NZL", "07-17 NZL", "07-31 ARG", "08-07 ARG", "08-28 AUS", "09-18 FIJ"]);
  assert.deepEqual(announcedNext("RSA", [], { now: Date.parse("2027-09-19T00:00:00Z") }), []);
});

test("announcedNext: a row it laid earlier is not a vendor listing, so the table can be edited", () => {
  const laid = announcedNext("RSA", [], { now: NOW });
  assert.ok(laid.every((e) => e.announced === true));
  // The same call over its own output gives the same rows, not none.
  assert.deepEqual(announcedNext("RSA", laid, { now: NOW }), laid);
});

test("WATCHED: every lead says what, where the date came from and when to look again", () => {
  assert.ok(WATCHED.length > 0);
  for (const w of WATCHED) {
    assert.ok(w.what && w.from, JSON.stringify(w));
    assert.match(w.recheckBy, /^\d{4}-\d{2}-\d{2}$/);
  }
});
