import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { FEEDS, breaches, holdBadFeeds } from "./feed-contract.mjs";

const doc = (n) => JSON.parse(readFileSync(n, "utf8"));
const spoil = (n, f) => { const d = doc(n); f(d); return d; };

test("every published file fits its contract", () => {
  for (const n of FEEDS) assert.deepEqual(breaches(n, readFileSync(n, "utf8"), doc(n)), [], n);
});

test("each way a file can break is caught", () => {
  const cases = [
    ["nations.json", "", /not readable/], ["nations.json", "null", /not a JSON/], ["stats.json", '{"updatedAt":"2026-12-27T00:00:00Z"}', /missing/],
    ["nations.json", spoil("nations.json", (d) => { delete d.updatedAt; }), /updatedAt/],
    ["nations.json", spoil("nations.json", (d) => { d.log.pop(); }), /table has 11 rows/],
    ["nations.json", spoil("nations.json", (d) => { d.results[0].home.score = null; }), /malformed/],
    ["nations.json", spoil("nations.json", (d) => { d.results = d.results.slice(0, 3); }), /results went from/],
    ["nations.json", spoil("nations.json", (d) => { delete d.digests[Object.keys(d.digests)[0]]; }), /edition is gone/],
    ["fixtures.json", spoil("fixtures.json", (d) => { d.fixtures = d.fixtures.slice(0, 20); }), /fixtures went from/],
    ["fixtures.json", spoil("fixtures.json", (d) => { d.fixtures[1].id = d.fixtures[0].id; }), /share an id/],
    ["fixtures.json", spoil("fixtures.json", (d) => { d.fixtures[4].date = "soon"; }), /malformed/],
    ["team-events.json", spoil("team-events.json", (d) => { delete d.teams.IRE; }), /IRE has no last/],
    ["team-events.json", spoil("team-events.json", (d) => { d.teams.IRE.last = d.teams.IRE.last.slice(0, 1); }), /IRE's results went/],
    ["standings.json", spoil("standings.json", (d) => { d.competitions = []; }), /every table is gone/],
    ["rankings.json", spoil("rankings.json", (d) => { d.rankings.ENG.rank = d.rankings.RSA.rank; }), /share a rank/],
    ["competitions.json", spoil("competitions.json", (d) => { d.current = "gone"; }), /not in the list/],
    ["storylines.json", spoil("storylines.json", (d) => { d.schemaVersion = 2; }), /unknown version/],
  ];
  for (const [n, body, says] of cases) assert.match(breaches(n, body, doc(n)).join("; "), says, `${n} ${says}`);
});

test("the gate puts a broken file back, names it, and leaves the others alone", () => {
  const back = [], said = [];
  const held = holdBadFeeds({ names: ["fixtures.json", "standings.json"], read: (n) => (n === "fixtures.json" ? '{"updatedAt":' : readFileSync(n, "utf8")), published: doc, putBack: (n) => back.push(n), log: (l) => said.push(l) });
  assert.deepEqual([held, back], [["fixtures.json"], ["fixtures.json"]]);
  assert.match(said[0], /not published, phones keep the last good copy/);
});

test("the gate never holds a score back on its own mistakes: a published copy no better lets the new one through, and it never throws", () => {
  const bad = () => ({ fixtures: [] });
  assert.deepEqual(holdBadFeeds({ names: ["fixtures.json"], read: () => '{"fixtures":[]}', published: bad, putBack: () => assert.fail(), log: () => {} }), []);
  assert.deepEqual(holdBadFeeds({ names: ["fixtures.json"], read: () => { throw new Error("disk"); }, published: doc, log: () => {} }), []);
});

test("every workflow that commits a file the app reads runs the gate first", () => {
  for (const f of readdirSync(".github/workflows")) {
    const lines = readFileSync(`.github/workflows/${f}`, "utf8").split("\n");
    lines.forEach((l, i) => {
      if (/^\s*git add /.test(l) && FEEDS.some((n) => new RegExp(`(^| )${n.replace(".", "\\.")}( |$)`).test(l))) assert.match(lines[i - 1], /feed-contract\.mjs --hold/, `${f}:${i + 1}`);
    });
  }
});
