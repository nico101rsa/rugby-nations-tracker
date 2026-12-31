import test from "node:test";
import assert from "node:assert/strict";
import { rankingsLine, recentResultsLine, rankingIssues } from "./trusted-form.mjs";
import { TEAMS, TEMPLATE, buildParams, fillTemplate, buildFactCheckPrompt, withCodeGate, parseVerdict } from "./generate-digests.mjs";

// The table of 28 Dec 2026 and the edition published on Fri 1 Jan 2027.
const RANKINGS = { asOf: "28 December 2026", rankings: { FRA: { rank: 1, points: 90.58 }, ARG: { rank: 7, points: 83 }, WAL: { rank: 9, points: 79.65 }, FIJ: { rank: 10, points: 77.24 }, ITA: { rank: 11, points: 76.39 } } };
const NOW = new Date("2026-12-31T20:00:00Z");
const GAMES = {
  a: { date: "2026-07-04T13:10:00Z", opponent: "Wales", us: 24, them: 39 },
  b: { date: "2026-11-21T14:10:00Z", opponent: "Italy", us: 21, them: 16 },
  old: { date: "2025-09-06T03:00:00Z", opponent: "Samoa", us: 29, them: 15 },
};
const edition = (body, heading = "A heading") => ({ sections: [{ kicker: "Rankings", heading, body }] });
const check = (body, heading) => rankingIssues(edition(body, heading), RANKINGS, TEAMS);

test("the edition of 1 Jan 2027 fails, whatever the checker says", () => {
  const d = edition("The Flying Fijians sit ninth in the World Rugby Rankings with 81.14 ranking points, placed two spots above Wales on 75.07 points.");
  const v = withCodeGate(parseVerdict({ issues: [] }), d, RANKINGS);
  assert.equal(v.verdict, "fail");
  assert.match(v.issues[0].problem, /81\.14, 75\.07/);
  assert.match(v.issues[0].fix, /10 Fiji 77\.24/);
});

test("a wrong place fails, the right one passes", () => {
  assert.equal(check("Fiji sit ninth in the world rankings.").length, 1);
  assert.equal(check("x", "Fiji climb to No. 9 in the world rankings").length, 1);
  assert.equal(check("Fiji sit tenth in the world rankings on 77.24 points.").length, 0);
  assert.equal(check("Argentina, 7th in the world rankings on 83.00 points, host Fiji.").length, 0, "two teams: whose place is not guessed");
});

test("history, league tables and other numbers are left alone", () => {
  for (const s of [
    "Argentina reached their highest world ranking of No. 3.",
    "Fiji were seventh in the world rankings before the tour.",
    "Fiji rose to seventh in the World Rugby rankings in 2023.",
    "Fiji finished ninth in the Nations Championship.",
    "The tour made £81.14 million.",
  ]) assert.deepEqual(check(s), [], s);
  assert.deepEqual(rankingIssues(edition("Fiji sit ninth in the world rankings."), null, TEAMS), [], "no table, no verdict");
});

test("writer and checker are both shown the rankings and the last year's results", () => {
  const id = Number(Object.keys(TEAMS).find((k) => TEAMS[k].code === "FIJ"));
  const p = buildParams({}, id, NOW, GAMES, null, [], RANKINGS);
  assert.equal(p.RECENT_RESULTS, "21 Nov 2026 beat Italy 21-16; 4 Jul 2026 lost to Wales 24-39");
  for (const prompt of [fillTemplate(TEMPLATE, p), buildFactCheckPrompt(p, edition("x"), "pack")]) {
    assert.ok(prompt.includes("10 Fiji 77.24"));
    assert.ok(prompt.includes("lost to Wales 24-39"));
  }
});

test("a missing file says so instead of leaving a blank", () => {
  assert.match(rankingsLine(null, TEAMS), /state no world ranking/);
  assert.match(recentResultsLine(null, NOW), /none/);
});
