import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeEvent, buildTeamEvents, trackedCodeFor, fetchEventsByCode, mergeRefreshed, mirrorMissingResults, mergeUpcoming } from "./fetch-team-events.mjs";

const NOW = new Date("2026-07-15T00:00:00Z").getTime();
const ts = (iso) => Math.floor(new Date(iso).getTime() / 1000);
const ev = (id, iso, homeName, awayName, hs, as, tournament = "Test Match") => ({
  id,
  startTimestamp: ts(iso),
  tournament: { name: tournament },
  homeTeam: { id: id * 100, name: homeName },
  awayTeam: { id: id * 100 + 1, name: awayName },
  homeScore: hs == null ? {} : { current: hs },
  awayScore: as == null ? {} : { current: as },
  status: { type: hs == null ? "notstarted" : "finished" },
});

test("normalizeEvent: result from our side, tracked flag, untracked opponent kept by name", () => {
  const lost = normalizeEvent(ev(1, "2026-06-01T00:00:00Z", "South Africa", "New Zealand", 20, 27, "Rugby Championship"), "RSA");
  assert.deepEqual(lost, {
    id: 1, date: "2026-06-01T00:00:00.000Z", league: "Rugby Championship",
    opponent: "New Zealand", opponentCode: "NZL", tracked: true,
    homeAway: "H", us: 20, them: 27, result: "L", finished: true,
  });
  const away = normalizeEvent(ev(2, "2026-06-08T00:00:00Z", "Portugal", "South Africa", 10, 50), "RSA");
  assert.equal(away.opponent, "Portugal");
  assert.equal(away.tracked, false);
  assert.equal(away.opponentCode, null);
  assert.equal(away.homeAway, "A");
  assert.equal(away.result, "W");
});

test("buildTeamEvents: last capped at 10 finished (oldest dropped), next capped at 5 future", () => {
  const lastEvents = [];
  for (let i = 1; i <= 13; i++) {
    lastEvents.push(ev(i, `2026-01-${String(i).padStart(2, "0")}T00:00:00Z`, "England", "France", 20 + i, 10));
  }
  const nextEvents = [];
  for (let i = 1; i <= 7; i++) {
    nextEvents.push(ev(100 + i, `2026-08-${String(i).padStart(2, "0")}T00:00:00Z`, "England", "France", null, null));
  }
  const { ENG } = buildTeamEvents({ ENG: { lastEvents, nextEvents } }, NOW);
  assert.equal(ENG.last.length, 10);
  assert.equal(ENG.last[0].id, 4); // 1..3 dropped
  assert.equal(ENG.next.length, 5);
  assert.equal(ENG.next[0].result, null);
  assert.equal("finished" in ENG.last[0], false); // internal flag stripped
});

test("buildTeamEvents: unfinished entries never land in last; past-dated stale fixtures never in next", () => {
  const { IRE } = buildTeamEvents(
    { IRE: { lastEvents: [ev(1, "2026-05-01T00:00:00Z", "Ireland", "Portugal", null, null)],
             nextEvents: [ev(2, "2026-05-02T00:00:00Z", "Ireland", "Portugal", null, null)] } },
    NOW,
  );
  assert.deepEqual(IRE, { last: [], next: [] });
});

// --- exact-name guard (NZ tour spec, T2): lookalike sides must NEVER -------
// --- resolve to the real nation --------------------------------------------

test("trackedCodeFor: exact tracked names resolve; lookalike sides never do", () => {
  assert.equal(trackedCodeFor("South Africa"), "RSA");
  assert.equal(trackedCodeFor("New Zealand"), "NZL");
  // The negative cases are the point of the guard.
  for (const name of [
    "South Africa A",
    "South Africa XV",
    "New Zealand XV",
    "New Zealand A",
    "Emerging Ireland",
    "Junior Japan",
    "France U20",
    "Australia Under-20",
    "England Women",
    "Fiji Invitational",
    "South Africa Development",
    " South Africa", // whitespace is not the same name
    "south africa",  // nor is a case variant — vendor names are exact
  ]) {
    assert.equal(trackedCodeFor(name), null, `${JSON.stringify(name)} must not resolve`);
  }
  assert.equal(trackedCodeFor(null), null);
  assert.equal(trackedCodeFor("toString"), null); // prototype pollution guard
});

test("normalizeEvent: a lookalike opponent stays untracked with no code", () => {
  const n = normalizeEvent(ev(7, "2026-08-07T17:10:00Z", "South Africa A", "New Zealand", 19, 31), "NZL");
  assert.equal(n.opponent, "South Africa A");
  assert.equal(n.opponentCode, null);
  assert.equal(n.tracked, false);
  assert.equal(n.homeAway, "A");
  assert.equal(n.result, "W");
});

test("normalizeEvent: 'New Zealand XV' as the home side is not us — NZ's game reads as away", () => {
  // If the guard failed, homeCode would be NZL and the real NZ side would be
  // misread as home with the wrong score orientation.
  const n = normalizeEvent(ev(8, "2026-08-11T17:10:00Z", "New Zealand XV", "New Zealand", 10, 40), "NZL");
  assert.equal(n.homeAway, "A");
  assert.equal(n.us, 40);
  assert.equal(n.result, "W");
});

test("normalizeEvent: plain-number scores and ISO date fields also parse", () => {
  const e = {
    id: 9, date: "2026-06-01T00:00:00Z", tournament: { name: "Tour" },
    homeTeam: { name: "Wales" }, awayTeam: { name: "Fiji" },
    homeScore: 12, awayScore: 15, status: { type: "finished" },
  };
  const n = normalizeEvent(e, "WAL");
  assert.equal(n.us, 12);
  assert.equal(n.them, 15);
  assert.equal(n.result, "L");
  assert.equal(n.date, "2026-06-01T00:00:00Z");
});

// --- vendor 5xx tolerance ---
// 21-23 Aug 2026: SportsAPI Pro 503'd on the first team of the walk three runs
// running, each one aborting all twelve. The feed sat three days stale with the
// Springboks' Ellis Park result still filed as an upcoming fixture.
const FAST = { paceMs: 0, backoff: [0, 0, 0] };
const okBody = (name) => ({
  events: [{
    id: 1, startTimestamp: ts("2026-08-22T15:00:00Z"), tournament: { name: "Test Match" },
    homeTeam: { name }, awayTeam: { name: "New Zealand" },
    homeScore: { current: 16 }, awayScore: { current: 33 }, status: { type: "finished" },
  }],
});

// Serves a canned status/body per URL; records every call so retries are visible.
function stubFetch(plan) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    const step = plan(url, calls.filter((u) => u === url).length);
    if (step.status && step.status >= 400) return { ok: false, status: step.status };
    return { ok: true, status: 200, json: async () => step.body };
  };
  return calls;
}

test("fetchEventsByCode: a 5xx that clears on retry does not lose the team", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const calls = stubFetch((url, nth) =>
    url.includes("/events/last/") && nth === 1 ? { status: 503 } : { body: okBody("South Africa") });

  const out = await fetchEventsByCode({ RSA: 4227 }, FAST);
  assert.deepEqual(Object.keys(out), ["RSA"]);
  assert.equal(out.RSA.lastEvents.length, 1);
  // 1 failed + 1 retried last call, plus the next call.
  assert.equal(calls.length, 3);
});

test("fetchEventsByCode: a team that never recovers is skipped, the rest still land", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  stubFetch((url) => (url.includes("/teams/4227/") ? { status: 503 } : { body: okBody("Wales") }));

  const out = await fetchEventsByCode({ RSA: 4227, WAL: 900 }, FAST);
  assert.deepEqual(Object.keys(out), ["WAL"]);
});

// The 23 Aug 2026 catch-up got 30 good events back for South Africa and then
// lost the whole team because the separate `next` call 503'd — so the Ellis
// Park result it had in hand went unpublished.
test("fetchEventsByCode: a good `last` survives a failing `next`", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  stubFetch((url) => (url.includes("/next/") ? { status: 503 } : { body: okBody("South Africa") }));

  const out = await fetchEventsByCode({ RSA: 4227 }, FAST);
  assert.equal(out.RSA.lastEvents.length, 1);
  // null, not [] — "didn't get told" must stay distinct from "no fixtures".
  assert.equal(out.RSA.nextEvents, null);
});

test("fetchEventsByCode: neither half answering drops the team entirely", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  stubFetch((url) => (url.includes("/teams/4227/") ? { status: 503 } : { body: okBody("Wales") }));

  const out = await fetchEventsByCode({ RSA: 4227, WAL: 900 }, FAST);
  assert.equal("RSA" in out, false);
});

test("fetchEventsByCode: nothing coming back at all is still fatal", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  stubFetch(() => ({ status: 503 }));

  await assert.rejects(() => fetchEventsByCode({ RSA: 4227, WAL: 900 }, FAST), /any of 2 teams/);
});

test("fetchEventsByCode: the retry budget caps a sustained outage", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const calls = stubFetch(() => ({ status: 503 }));

  await assert.rejects(() =>
    fetchEventsByCode({ RSA: 4227, WAL: 900, NZL: 901 }, { ...FAST, retryBudget: 2 }));
  // 6 halves attempted once each, plus exactly 2 retries from the shared pot.
  assert.equal(calls.length, 8);
});

test("fetchEventsByCode: a rejected key is not retried and aborts on the spot", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const calls = stubFetch(() => ({ status: 401 }));

  await assert.rejects(() => fetchEventsByCode({ RSA: 4227, WAL: 900 }, FAST), /HTTP 401/);
  // One call, not 4 — a bad key will not come good later in the same run.
  assert.equal(calls.length, 1);
});

test("mergeRefreshed: a team missing from the fresh set keeps its previous entry", () => {
  const prev = {
    RSA: { last: [{ id: 1, us: 16, them: 33, tries: 2 }], next: [] },
    WAL: { last: [{ id: 2, us: 0, them: 43 }], next: [] },
  };
  const fresh = { WAL: { last: [{ id: 2, us: 0, them: 43, tries: 0 }], next: [] } };
  const out = mergeRefreshed(prev, fresh);
  assert.deepEqual(out.RSA, prev.RSA);
  assert.equal(out.WAL.last[0].tries, 0);
});

test("mergeRefreshed: a null enrichment in the fresh copy defers to the old one", () => {
  const prev = { RSA: { last: [{ id: 1, tries: 4, cards: 1, venue: "Ellis Park" }], next: [] } };
  const fresh = { RSA: { last: [{ id: 1, tries: null, cards: null, venue: null }], next: [] } };
  const out = mergeRefreshed(prev, fresh);
  assert.deepEqual(out.RSA.last[0], { id: 1, tries: 4, cards: 1, venue: "Ellis Park" });
});

test("buildTeamEvents: a null half is marked unknown, an empty one is not", () => {
  const out = buildTeamEvents({ RSA: { lastEvents: [], nextEvents: null } }, NOW);
  assert.equal(out.RSA.lastUnknown, undefined);
  assert.equal(out.RSA.nextUnknown, true);
});

test("mergeRefreshed: an unanswered half keeps what is already published", () => {
  const prev = { RSA: { last: [{ id: 1, us: 16, them: 33 }], next: [{ id: 2, date: "2026-08-29T15:00:00Z" }] } };
  const fresh = { RSA: { last: [{ id: 1, us: 16, them: 33 }], next: [], nextUnknown: true } };
  const out = mergeRefreshed(prev, fresh);
  assert.deepEqual(out.RSA.next, prev.RSA.next);
  assert.equal("nextUnknown" in out.RSA, false);
});

test("mergeRefreshed: an ANSWERED empty half really does empty it", () => {
  const prev = { RSA: { last: [{ id: 1 }], next: [{ id: 2, date: "2026-08-29T15:00:00Z" }] } };
  const fresh = { RSA: { last: [{ id: 1 }], next: [] } };
  const out = mergeRefreshed(prev, fresh);
  assert.deepEqual(out.RSA.next, []);
});

// 23 Aug 2026: RSA's `last` came back fresh with Ellis Park at 16-33 while the
// `next` call 503'd, so the kept `next` still carried the same event id
// unscored. The Team page charted the game and listed it as upcoming at once,
// and teamsDue kept re-requesting a result it already had.
test("mergeRefreshed: a kept `next` drops games the fresh `last` has now played", () => {
  const prev = {
    RSA: {
      last: [{ id: 900 }],
      next: [{ id: 16651329, date: "2026-08-22T15:00:00Z" }, { id: 16651327, date: "2026-08-29T15:00:00Z" }],
    },
  };
  const fresh = {
    RSA: { last: [{ id: 900 }, { id: 16651329, us: 16, them: 33 }], next: [], nextUnknown: true },
  };
  const out = mergeRefreshed(prev, fresh);
  assert.deepEqual(out.RSA.next.map((g) => g.id), [16651327]);
  assert.equal(out.RSA.last.at(-1).them, 33);
});

test("mergeRefreshed: a kept `next` with nothing played through is untouched", () => {
  const prev = { RSA: { last: [{ id: 900 }], next: [{ id: 16651327, date: "2026-08-29T15:00:00Z" }] } };
  const fresh = { RSA: { last: [{ id: 900 }], next: [], nextUnknown: true } };
  const out = mergeRefreshed(prev, fresh);
  assert.deepEqual(out.RSA.next, prev.RSA.next);
});

// --- symmetry: a result only one side's vendor call returned ---

const played = (over) => ({
  id: 16651329, date: "2026-08-22T15:10:00.000Z", league: "Rugbys Greatest Rivalry",
  opponent: "New Zealand", opponentCode: "NZL", tracked: true,
  homeAway: "H", us: 16, them: 33, result: "L", tries: 4, cards: 2, ...over,
});

test("mirrorMissingResults: a game only the opponent's feed returned is rebuilt from their side", () => {
  const out = mirrorMissingResults({
    RSA: { last: [played()], next: [] },
    NZL: { last: [], next: [{ id: 16651329, date: "2026-08-22T15:10:00.000Z", opponentCode: "RSA", us: null, them: null }] },
  });
  assert.equal(out.NZL.last.length, 1);
  const g = out.NZL.last[0];
  assert.equal(g.opponent, "South Africa");
  assert.equal(g.opponentCode, "RSA");
  assert.equal(g.homeAway, "A");
  assert.equal(g.us, 33);
  assert.equal(g.them, 16);
  assert.equal(g.result, "W");
  assert.equal(g.mirroredFrom, "RSA");
  // Per-team counts never cross sides — RSA's 4 tries are not New Zealand's.
  assert.equal(g.tries, null);
  assert.equal(g.cards, null);
  // Played, so it leaves the upcoming list too.
  assert.deepEqual(out.NZL.next, []);
  // The side that already had it is untouched.
  assert.deepEqual(out.RSA.last, [played()]);
});

test("mirrorMissingResults: a game both sides already have is never duplicated", () => {
  const nzl = { id: 16651329, date: "2026-08-22T15:10:00.000Z", league: "Rugbys Greatest Rivalry", opponent: "South Africa", opponentCode: "RSA", tracked: true, homeAway: "A", us: 33, them: 16, result: "W", tries: 5, cards: 0 };
  const out = mirrorMissingResults({ RSA: { last: [played()], next: [] }, NZL: { last: [nzl], next: [] } });
  assert.equal(out.NZL.last.length, 1);
  assert.equal(out.NZL.last[0].tries, 5, "the real row wins over a mirror");
  assert.equal(out.RSA.last.length, 1);
});

test("mirrorMissingResults: differing vendor ids still dedupe on opponent + kickoff", () => {
  const nzl = { id: "espn-999", date: "2026-08-22T15:40:00.000Z", opponent: "South Africa", opponentCode: "RSA", tracked: true, homeAway: "A", us: 33, them: 16, result: "W", tries: null, cards: null };
  const out = mirrorMissingResults({ RSA: { last: [played()], next: [] }, NZL: { last: [nzl], next: [] } });
  assert.equal(out.NZL.last.length, 1);
});

test("mirrorMissingResults: an untracked or unfinished game is never mirrored", () => {
  const out = mirrorMissingResults({
    RSA: { last: [
      played({ id: 1, opponent: "Fidelity ADT Lions", opponentCode: null, tracked: false }),
      played({ id: 2, us: null, them: null, result: null }),
    ], next: [] },
    NZL: { last: [], next: [] },
  });
  assert.deepEqual(out.NZL.last, []);
});

test("mirrorMissingResults: mirroring holds the rolling-10 contract, oldest dropped", () => {
  const filler = Array.from({ length: 10 }, (_, i) => ({
    id: 900 + i, date: `2026-0${i < 5 ? 1 : 2}-${String(i + 10)}T00:00:00.000Z`,
    opponent: "Italy", opponentCode: "ITA", tracked: true, homeAway: "H",
    us: 20, them: 10, result: "W", tries: null, cards: null,
  }));
  const out = mirrorMissingResults({ RSA: { last: [played()], next: [] }, NZL: { last: filler, next: [] } });
  assert.equal(out.NZL.last.length, 10);
  assert.equal(out.NZL.last.at(-1).opponentCode, "RSA", "the new game is the newest");
  assert.equal(out.NZL.last.some((g) => g.id === 900), false, "the oldest went");
});

test("mirrorMissingResults: a mirrored row never cascades back as a source", () => {
  const out = mirrorMissingResults({ RSA: { last: [played()], next: [] }, NZL: { last: [], next: [] } });
  const again = mirrorMissingResults(out);
  assert.equal(again.NZL.last.length, 1);
  assert.equal(again.RSA.last.length, 1, "RSA does not gain a copy of its own game back");
});

// ---- mergeUpcoming: ESPN merge, then the kickoff corrections, per team side

const BLEDISLOE = {
  "2026-10-17 AUS-NZL": { date: "2026-10-17T04:45:00.000Z", vendor: "2026-10-17T05:00:00.000Z", note: "test" },
};
const UPCOMING_NOW = Date.parse("2026-10-12T00:00:00Z");
const espnNext = (code, opp, oppCode, homeAway) => ({
  venue: "Accor Stadium, Sydney", id: "espn-603464", date: "2026-10-17T05:00Z",
  league: "International Test Match", opponent: opp, opponentCode: oppCode, tracked: true,
  homeAway, us: null, them: null, result: null,
});
const vendorNov8 = () => ({
  id: 16098047, date: "2026-11-08T15:10:00.000Z", league: "Nations Championship, Group Stage",
  opponent: "England", opponentCode: "ENG", tracked: true, homeAway: "A",
  us: null, them: null, result: null, venue: "Allianz Stadium, London",
});

test("mergeUpcoming: the Bledisloe moves on both AUS 'H' and NZL 'A'; the 8 Nov SportsAPI row is untouched", () => {
  const nov8 = vendorNov8();
  const teams = { AUS: { last: [], next: [nov8] }, NZL: { last: [], next: [] } };
  const espn = {
    AUS: [espnNext("AUS", "New Zealand", "NZL", "H")],
    NZL: [espnNext("NZL", "Australia", "AUS", "A")],
  };
  const lines = [];
  const out = mergeUpcoming(teams, espn, { now: UPCOMING_NOW, table: BLEDISLOE, announced: [], log: (l) => lines.push(l) });
  assert.equal(out.AUS.next.length, 2);
  assert.equal(out.AUS.next[0].id, "espn-603464");
  assert.equal(out.AUS.next[0].date, "2026-10-17T04:45:00.000Z");
  assert.equal(out.AUS.next[0].timeTBC, false);
  assert.equal(out.AUS.next[1], nov8, "the 8 Nov row is the same object");
  assert.equal(nov8.date, "2026-11-08T15:10:00.000Z");
  assert.equal(out.NZL.next[0].date, "2026-10-17T04:45:00.000Z");
  assert.equal(espn.AUS[0].date, "2026-10-17T05:00Z", "the ESPN input is not mutated");
  assert.equal(lines.length, 2);
});

test("mergeUpcoming: the dedupe still runs on vendor times — one Bledisloe row, the vendor's, corrected", () => {
  // SportsAPI Pro and ESPN both carry the game: mergeNext keeps the vendor
  // entry (UTC day + opponent key), backfills ESPN's venue, then the
  // correction lands on that one row.
  const vendorBledisloe = {
    id: 16000001, date: "2026-10-17T05:00:00.000Z", league: "Bledisloe Cup",
    opponent: "New Zealand", opponentCode: "NZL", tracked: true, homeAway: "H",
    us: null, them: null, result: null,
  };
  const teams = { AUS: { last: [], next: [vendorBledisloe, vendorNov8()] } };
  const out = mergeUpcoming(teams, { AUS: [espnNext("AUS", "New Zealand", "NZL", "H")] }, { now: UPCOMING_NOW, table: BLEDISLOE, announced: [], log: () => {} });
  assert.deepEqual(out.AUS.next.map((r) => r.id), [16000001, 16098047]);
  assert.equal(out.AUS.next[0].date, "2026-10-17T04:45:00.000Z");
  assert.equal(out.AUS.next[0].venue, "Accor Stadium, Sydney");
});

test("mergeUpcoming: no correction applies → each team's merged list is returned as merged", () => {
  const teams = { ENG: { last: [], next: [vendorNov8()] } };
  const out = mergeUpcoming(teams, {}, { now: UPCOMING_NOW, table: BLEDISLOE, announced: [], log: () => {} });
  assert.equal(out.ENG.next.length, 1);
  assert.equal(out.ENG.next[0].date, "2026-11-08T15:10:00.000Z");
});

test("mergeUpcoming: an announced game no vendor lists joins both teams' lists, time TBC, and stands down when a vendor lists it", () => {
  const seed = {
    id: "seed-2027-07-10-nzl-rsa", date: "2027-07-10T07:05:00.000Z", timeTBC: true,
    home: { code: "NZL", name: "New Zealand", tracked: true }, away: { code: "RSA", name: "South Africa", tracked: true },
    comp: { key: "trc-2027", label: "TRC '27", kind: "competition" }, venue: null, seeded: true, announced: true,
  };
  const opts = { now: UPCOMING_NOW, table: {}, announced: [seed], log: () => {} };
  const out = mergeUpcoming({ RSA: { last: [], next: [] }, NZL: { last: [], next: [] }, ENG: { last: [], next: [] } }, {}, opts);
  assert.deepEqual(out.RSA.next.map((e) => [e.id, e.opponentCode, e.homeAway, e.timeTBC]), [[seed.id, "NZL", "A", true]]);
  assert.deepEqual(out.NZL.next.map((e) => [e.opponentCode, e.homeAway]), [["RSA", "H"]]);
  assert.deepEqual(out.ENG.next, []);
  const espn = { RSA: [{ id: "espn-9", date: "2027-07-09T07:05:00.000Z", league: "The Rugby Championship", opponent: "New Zealand", opponentCode: "NZL", tracked: true, homeAway: "A", us: null, them: null, result: null, venue: null }] };
  const listed = mergeUpcoming({ RSA: { last: [], next: [] } }, espn, opts);
  assert.deepEqual(listed.RSA.next.map((e) => e.id), ["espn-9"]);
});
