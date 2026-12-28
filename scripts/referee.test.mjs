import { test } from "node:test";
import assert from "node:assert/strict";
import { refereeStates, sideBy, makeReferee, MAX_ASKS } from "./referee.mjs";

const quiet = () => {};
const ev = (home, away, h, a, type = "inprogress", extra = {}) => ({ startTimestamp: 1801858200, status: { type }, homeTeam: { name: home }, awayTeam: { name: away }, homeScore: { current: h }, awayScore: { current: a }, ...extra });

test("the vendor's day: games in play and over between nations we follow; no age-grade, women's or empty ones", () => {
  const got = refereeStates([
    ev("Ireland", "England", 7, 3), ev("France", "Wales", 30, 10, "finished"), ev("Ireland U20", "England U20", 9, 9), ev("Leinster", "Munster", 9, 9),
    ev("Scotland", "Italy", 0, 0, "finished"), ev("Scotland", "Italy", null, null, "notstarted"),
    ev("Ireland", "England", 5, 0, "inprogress", { homeTeam: { name: "Ireland", gender: "F" } }),
  ]);
  assert.deepEqual(got.map(({ home, away, live, final, h, a }) => [home, away, live, final, h, a]), [["IRE", "ENG", true, false, 7, 3], ["FRA", "WAL", false, true, 30, 10]]);
  assert.deepEqual(refereeStates(null), []);
});

const s = (h, a) => ({ h, a });
test("whose way round: by a score the source has shown, however late the third one is", () => {
  const espn = [s(0, 0), s(3, 0), s(10, 0), s(10, 7)];
  assert.equal(sideBy(s(10, 0), espn), "right");
  assert.equal(sideBy(s(0, 10), espn), "swapped");
  assert.equal(sideBy(s(17, 7), espn), "right", "further on than the source");
  assert.equal(sideBy(s(7, 17), espn), "swapped");
  assert.equal(sideBy(s(7, 7), espn), null, "level says nothing");
  assert.equal(sideBy(s(3, 0), [s(10, 3)]), null, "fits both ways round");
  assert.equal(sideBy(null, espn), null);
  assert.equal(sideBy(s(3, 0), []), null);
});

test("asking: one call a day of games, never more than its share, and no answer is not an error", async () => {
  let calls = 0, ok = true;
  const ask = makeReferee({ key: "k", log: quiet, fetchImpl: async () => { calls++; if (!ok) throw new Error("down"); return { ok: true, json: async () => ({ data: { events: [ev("Ireland", "England", 7, 3)] } }) }; } });
  const games = [{ date: "2027-02-05T20:10:00Z" }, { date: "2027-02-05T21:10:00Z" }];
  assert.equal((await ask(0, games)).states.length, 1);
  assert.equal(calls, 1);
  ok = false;
  assert.equal((await ask(5 * 60000, games)).at, 0, "the last answer still counts for ten minutes");
  assert.equal(await ask(11 * 60000, games), null);
  for (let i = 0; i < 100; i++) await ask(1e9 + i, games);
  assert.equal(calls, MAX_ASKS);
  assert.equal(await makeReferee({ key: "", log: quiet })(0, games), null);
});
