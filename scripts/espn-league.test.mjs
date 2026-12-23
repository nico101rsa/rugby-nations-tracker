import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { askWithdrawn, isRefusal } from "./espn-league.mjs";
import { buildRegistry, carriedOver, defaultCompetition, seasonsFor } from "./build-competitions.mjs";
import { fetchLeagueFixtures } from "./fetch-league-fixtures.mjs";
import { fetchEspnEvents } from "./fetch-espn-fixtures.mjs";

const NC = 17567;
const answer = (status, body) => async () => ({ status, text: async () => body });
const refused = (url) => { throw new Error(`HTTP 400 for ${url}`); };

test("withdrawn: only the core API's own words for it", async () => {
  // ESPN's answer, copied from the probe run of 23 Dec 2026.
  const gone = '{"error":{"message":"Invalid sport/league combination (rugby/17567).","code":400}}';
  assert.equal(await askWithdrawn(NC, { fetchImpl: answer(400, gone) }), true);
  assert.equal(await askWithdrawn(NC, { fetchImpl: answer(400, '{"error":{"message":"Bad dates"}}') }), false);
  assert.equal(await askWithdrawn(NC, { fetchImpl: answer(503, gone) }), false);
  assert.equal(await askWithdrawn(NC, { fetchImpl: async () => { throw new Error("down"); } }), false);
  assert.ok(isRefusal(new Error("HTTP 400 for u")));
  assert.ok(!isRefusal(new Error("HTTP 4000 for u")));
  assert.ok(!isRefusal(new Error("HTTP 503 for u")));
});

// The Nations Championship refused; a Six Nations season record with nothing
// listed (so the 2027 seed stands in); no other season.
const registryFetch = async (url) => {
  if (url.includes(String(NC))) return refused(url);
  if (/leagues\/180659\/seasons\/2027$/.test(url)) return { startDate: "2027-01-01T00:00Z", endDate: "2027-12-31T00:00Z" };
  return url.includes("/seasons/") ? null : { events: [] };
};
const published = {
  competitions: [{ key: "rnc-2026", espnLeagueId: NC, season: 2026, startDate: "2026-07-04", endDate: "2026-11-29",
    fixtureCount: 42, structure: "conference", status: "complete", defaultFrom: "2026-03-28", defaultUntil: "2026-12-13" }],
};
const opts = (extra) => ({ previous: published, fetchJson: registryFetch, withdrawn: async () => true, ...extra });

test("registry: a withdrawn league's finished season is kept as last published", async () => {
  const today = "2026-12-23";
  const reg = await buildRegistry(seasonsFor(today), today, opts());
  const rnc = reg.find((c) => c.key === "rnc-2026");
  assert.equal(rnc.fixtureCount, 42);
  assert.equal(rnc.defaultUntil, "2026-12-13");
  assert.equal(defaultCompetition(reg, today).key, "6n-2027");
});

test("registry: a league withdrawn while the app still offers it fails the build", async () => {
  const today = "2026-11-20";
  await assert.rejects(buildRegistry(seasonsFor(today), today, opts()), /HTTP 400/);
});

test("registry: a refusal that is not a withdrawal, or no published registry, fails the build", async () => {
  const today = "2026-12-23";
  await assert.rejects(buildRegistry(seasonsFor(today), today, opts({ withdrawn: async () => false })), /HTTP 400/);
  await assert.rejects(buildRegistry(seasonsFor(today), today, opts({ previous: null })), /HTTP 400/);
});

test("registry: New Year leaves no gap in the default competition", async () => {
  assert.deepEqual(seasonsFor("2026-12-31"), [2026, 2027, 2028]);
  assert.deepEqual(seasonsFor("2027-01-01"), [2026, 2027, 2028, 2029]);
  assert.deepEqual(seasonsFor("2027-07-15"), [2027, 2028, 2029]);
  for (const today of ["2026-12-31", "2027-01-01", "2027-02-04"]) {
    const reg = await buildRegistry(seasonsFor(today), today, opts());
    assert.equal(defaultCompetition(reg, today)?.key, "6n-2027", today);
  }
});

test("carriedOver: only this league, only the seasons asked for", () => {
  const meta = { espnLeagueId: NC };
  assert.equal(carriedOver(published, meta, [2026], "2026-12-23").length, 1);
  assert.deepEqual(carriedOver(published, meta, [2027], "2027-07-15"), []);
  assert.deepEqual(carriedOver(published, { espnLeagueId: 1 }, [2026], "2026-12-23"), []);
});

test("league fixtures: a finished competition's withdrawn league is skipped, a live one fails", async () => {
  const fetchJson = async (url) => (url.includes(String(NC)) ? refused(url) : { events: [] });
  const gone = { withdrawn: async () => true };
  const { events } = await fetchLeagueFixtures(published, fetchJson, Date.parse("2026-12-23T00:00Z"), gone);
  assert.deepEqual(events, []);
  await assert.rejects(fetchLeagueFixtures(published, fetchJson, Date.parse("2026-11-20T00:00Z"), gone), /HTTP 400/);
  await assert.rejects(fetchLeagueFixtures(published, fetchJson, Date.parse("2026-12-23T00:00Z"), { withdrawn: async () => false }), /HTTP 400/);
});

test("per-team walk: a withdrawn league is asked once and the other leagues still answer", async () => {
  let asks = 0;
  const seen = new Set();
  const fetchJson = async (url) => {
    const league = url.match(/leagues\/(\d+)/)[1];
    if (league === String(NC)) { asks++; return refused(url); }
    seen.add(league);
    return { items: [] };
  };
  await fetchEspnEvents(Date.parse("2026-12-23T00:00Z"), { fetchJson, withdrawn: async () => true });
  assert.equal(asks, 1);
  assert.ok(seen.has("180659") && seen.has("164205") && seen.has("289234"));
  await assert.rejects(fetchEspnEvents(Date.now(), { fetchJson, withdrawn: async () => false }), /HTTP 400/);
});

test("the published registry survives the withdrawal it was built before", async () => {
  const live = JSON.parse(await readFile(new URL("../competitions.json", import.meta.url), "utf8"));
  const kept = carriedOver(live, { espnLeagueId: NC }, [2026], "2026-12-23");
  assert.ok(kept === null || kept.every((c) => c.key.startsWith("rnc-")));
});
