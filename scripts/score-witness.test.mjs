import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sidesOf, runningScores, scoringFrom, openBook, loadSides, settleStates, gameKey } from "./score-witness.mjs";
import { applyEspnOverlay } from "./espn-live-overlay.mjs";
import { API_SPORTS_TEAMS } from "./static-fixtures.mjs";

const quiet = () => {};
const REC = JSON.parse(readFileSync(new URL("./fixtures/finals-weekend-2026.json", import.meta.url), "utf8")).games;
const rowsOf = (g) => g.rows.map(([min, team, type]) => ({ min, team, type }));
const flip = (s) => s.split("-").reverse().join("-");
const lead = (s) => { const [h, a] = s.split("-").map(Number); return Math.sign(h - a); };

test("a score is held against its own scoring list, however late it is", () => {
  const ev = [["home", "try"], ["home", "conversion"], ["home", "penalty"], ["away", "try"]].map(([team, type], i) => ({ min: 5 * i, team, type }));
  assert.deepEqual(runningScores(ev), ["0-0", "5-0", "7-0", "10-0", "10-5"]);
  assert.equal(sidesOf(10, 5, ev), "right");
  assert.equal(sidesOf(7, 0, ev), "right", "two scores behind is still the right way round");
  assert.equal(sidesOf(0, 7, ev), "swapped", "two scores behind and on the wrong side");
  assert.equal(sidesOf(5, 10, ev), "swapped");
  assert.equal(sidesOf(12, 5, ev), null, "a score the list has not reached yet says nothing");
  assert.equal(sidesOf(17, 5, ev), "right", "seven short is a penalty try no row shows");
  assert.equal(sidesOf(5, 17, ev), null, "but seven short never turns a score round");
  assert.equal(sidesOf(5, 5, ev), null);
  assert.equal(sidesOf(null, null, ev), null);
  assert.equal(sidesOf(7, 0, []), null);
});

test("a score that fits both ways round is unclear", () => {
  const ev = [["home", "try"], ["away", "try"], ["away", "try"], ["home", "try"], ["home", "try"]].map(([team, type]) => ({ min: 1, team, type }));
  assert.equal(sidesOf(5, 10, ev), "right");        // 5-0 5-5 5-10 10-10 15-10
  assert.equal(sidesOf(10, 5, ev), "swapped");
  assert.equal(sidesOf(3, 0, [{ min: 1, team: "home", type: "penalty" }, { min: 2, team: "away", type: "penalty" }]), "right");
  const both = [["home", "penalty"], ["away", "penalty"], ["away", "penalty"], ["home", "penalty"], ["home", "penalty"]].map(([team, type]) => ({ min: 1, team, type }));
  assert.equal(sidesOf(6, 9, both), "swapped");
});

// ESPN never lists a penalty try: the rows after it carry the score.
const summary = (details, ids = ["3", "1"]) => ({ header: { competitions: [{ details, competitors: [{ homeAway: "home", id: ids[0], team: { id: ids[0] } }, { homeAway: "away", id: ids[1], team: { id: ids[1] } }] }] } });
const detail = (team, text, min, hs, as) => ({ type: { text }, team: { id: team }, clock: { displayValue: `${min}'`, value: min * 60 }, homeScore: hs, awayScore: as });
test("an unlisted penalty try does not turn a right score round", () => {
  const s = summary([detail("1", "Try", 20, 7, 5), detail("1", "Conversion", 21, 7, 7)]);
  assert.equal(sidesOf(7, 0, scoringFrom(s)), "right");
  assert.equal(scoringFrom({}), null);
  assert.deepEqual(scoringFrom(summary([])), []);
});

test("the last clear answer stands through a level score and a missing list, and is kept on disk for a restarted burst", () => {
  const path = join(mkdtempSync(join(tmpdir(), "sides-")), "s.json");
  const ev = [{ min: 5, team: "home", type: "try" }];
  const said = [];
  const book = openBook({ path, log: (l) => said.push(l) });
  assert.equal(book.verdict("k", "espn", 0, 5, ev), "swapped");
  assert.equal(book.verdict("k", "espn", 5, 5, ev), "swapped");
  assert.equal(book.verdict("k", "espn", 0, 12, null), "swapped");
  assert.equal(book.verdict("k", "api-sports", 0, 12, null), null, "each source has its own answer");
  assert.equal(said.length, 1, "said once, not every pass");
  assert.equal(book.save(), true);
  assert.equal(book.save(), false);
  assert.equal(openBook({ path, log: quiet }).verdict("k", "espn", 3, 3, null), "swapped");
  const b = openBook({ path, log: quiet });
  b.verdict("fine", "espn", 5, 0, ev); b.save();
  assert.equal(openBook({ path, log: quiet, now: Date.now() + 5 * 86400000 }).save(), true);
  assert.deepEqual(Object.keys(loadSides(path)), ["k"], "a swapped answer outlives the game, a right one is cleared away");
});

// ---- the games ESPN alone scores (the Six Nations, the World Cup) ------------
const six = { id: "espn-9", date: "2027-02-05T20:10:00.000Z", home: { code: "IRE" }, away: { code: "ENG" }, comp: { key: "6n-2027" } };
const settle = (state, over = {}) => settleStates({ "espn-9": state }, [six], {
  leagueOf: () => "180659", book: openBook({ store: {}, log: quiet }), now: Date.parse(six.date) + 3600000, log: quiet,
  fetchJson: async (url) => { assert.match(url, /180659\/summary\?event=9$/); return summary([detail("3", "Try", 10, 5, 0), detail("3", "Conversion", 11, 7, 0)]); }, ...over,
});
test("a Six Nations score ESPN has the wrong way round is published the right way round, live and at full time", async () => {
  assert.deepEqual(await settle({ home: 0, away: 7, live: true, short: "1st Half" }), { "espn-9": { home: 7, away: 0, live: true, short: "1st Half" } });
  assert.deepEqual(await settle({ home: 0, away: 7, live: false, short: "FT" }), { "espn-9": { home: 7, away: 0, live: false, short: "FT" } });
  assert.deepEqual(await settle({ home: 7, away: 0, live: true }), { "espn-9": { home: 7, away: 0, live: true } });
});
test("no list, a game settled by hand, an old game: the score stands, or the last answer does", async () => {
  const down = async () => { throw new Error("HTTP 503"); };
  assert.deepEqual(await settle({ home: 0, away: 7, live: true }, { fetchJson: down }), { "espn-9": { home: 0, away: 7, live: true } });
  assert.deepEqual(await settle({ home: 0, away: 7, live: true }, { skip: () => true }), { "espn-9": { home: 0, away: 7, live: true } });
  const book = openBook({ store: { [gameKey(six)]: { espn: "swapped", at: "2027-02-05T21:00:00Z" } }, log: quiet });
  assert.deepEqual(await settle({ home: 0, away: 7, live: false }, { book, fetchJson: down, now: Date.parse(six.date) + 9 * 86400000 }), { "espn-9": { home: 7, away: 0, live: false } });
});

// ---- the two finals, as they really went ------------------------------------
//
// Every recorded pass goes through the live code of today: api-sports' row as
// it arrived, and ESPN's score with its scoring list as far as it had got.
const doc = (g, h, a, score, short) => {
  const [hs, as] = score ? score.split("-").map(Number) : [null, null];
  const side = (code, s) => ({ id: API_SPORTS_TEAMS[code].id, name: code, score: s });
  return { results: [{ id: 1, date: g.date, status: { short, long: short, live: short !== "FT" && short !== "NS" }, home: side(h, hs), away: side(a, as) }], fixtures: [] };
};
function play(key, { espn = (s) => s, restartAt = null, lag = null } = {}) {
  const g = REC[key], [h, a] = key.split("-"), rows = rowsOf(g);
  let book = openBook({ store: {}, log: quiet }), owned = new Map(), d = doc(g, h, a, null, "NS");
  const shown = [];
  const at = (min) => g.passes.filter((p) => p[0] <= min).at(-1);
  for (const [min, published, phase, source, n] of g.passes) {
    if (restartAt != null && min >= restartAt) { restartAt = null; owned = new Map(); book = openBook({ store: JSON.parse(JSON.stringify(book.store)), log: quiet }); }
    const scoring = rows.slice(0, n), truth = runningScores(scoring).at(-1);
    if (source === "api-sports") {
      // The row api-sports sent; `lag` replaces it with its own mirror of the truth that many minutes ago.
      const late = lag == null ? published : flip(runningScores(rows.slice(0, at(min - lag)?.[4] ?? 0)).at(-1));
      d = doc(g, h, a, late, phase);
    }
    const [home, away] = espn(truth).split("-").map(Number);
    d = applyEspnOverlay(d, [{ key, date: g.date, home, away, live: phase !== "FT", short: phase, scoring }], { owned, book }).doc;
    const r = d.results[0];
    shown.push({ min, truth, app: `${r.home.score}-${r.away.score}`, final: r.status.short === "FT" });
  }
  return shown;
}
const wrong = (shown) => shown.filter((s) => lead(s.truth) !== 0 && lead(s.app) !== 0 && lead(s.app) !== lead(s.truth));

test("the record itself: what phones showed on the night was the wrong way round for most of both games", () => {
  for (const [key, n] of [["ITA-FIJ", 17], ["FRA-RSA", 17]]) {
    const g = REC[key];
    const bad = g.passes.filter(([, published, , , k]) => { const t = runningScores(rowsOf(g).slice(0, k)).at(-1); return lead(t) && lead(published) && lead(t) !== lead(published); });
    assert.ok(bad.length >= n, `${key}: ${bad.length} bad passes`);
  }
});

for (const key of ["ITA-FIJ", "FRA-RSA"]) {
  for (const [what, opts] of Object.entries({
    "as it went": {},
    "with ESPN's score the wrong way round too": { espn: flip },
    "with a burst restarted at 70 minutes": { restartAt: 70 },
    "with both, and api-sports 6 minutes behind": { espn: flip, restartAt: 70, lag: 6 },
  })) {
    test(`${key} ${what}: no pass shows the wrong side ahead, and the final is right`, () => {
      const shown = play(key, opts);
      assert.deepEqual(wrong(shown), []);
      assert.equal(shown.at(-1).app, REC[key].final);
    });
  }
  test(`${key}: right however far behind api-sports is`, () => {
    for (let lag = 0; lag <= 15; lag++) assert.deepEqual(wrong(play(key, { lag })), [], `lag ${lag}`);
  });
}

test("a final kept for the sweeps names the wrong final api-sports is heading for, even when it is a score behind", () => {
  const g = REC["FRA-RSA"], scoring = rowsOf(g);
  const { mirrors } = applyEspnOverlay(doc(g, "FRA", "RSA", "34-33", "2H"), [{ key: "FRA-RSA", date: g.date, home: 40, away: 34, live: false, short: "FT", scoring }], { book: openBook({ store: {}, log: quiet }) });
  assert.deepEqual(mirrors, [{ key: "2026-11-29 FRA-RSA", vendor: { FRA: 34, RSA: 40 }, score: { FRA: 40, RSA: 34 }, final: true }]);
});
