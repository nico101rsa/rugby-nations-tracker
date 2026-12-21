import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBestWorst, parseLeaderSpells, leaderStats, settleSpells } from "./fetch-ranking-stats.mjs";

const BEST_WORST = `
|-
| align=left| {{ru|ARG}}
! 3
| 2007–08
! 12
| 2014
|-
|align=left| {{ru|RSA}}
! 1
| 2007–08, 2008, 2009, 2019, 2019–21,<br />2021, 2023
! 7
| 2017, 2018
|-
|align=left| {{ru|GEO}}
! 11
| 2016
! 23
| 2004
|-
|align=left| {{ru|TON}}
! 9
| 2011
! 20
|align=center|2005, 2006, 2026
|-
|align=left| {{nowrap|{{ru|ZIM}}}}
! 24
| 2025
! 57
| 2007
|}`;

test("parseBestWorst: tracked teams only, br-joined years cleaned", () => {
  const out = parseBestWorst(BEST_WORST);
  assert.deepEqual(out.ARG, { best: { rank: 3, years: "2007–08" }, worst: { rank: 12, years: "2014" } });
  assert.equal(out.RSA.best.rank, 1);
  assert.equal(out.RSA.best.years, "2007–08, 2008, 2009, 2019, 2019–21, 2021, 2023");
  assert.equal(out.GEO, undefined);
  assert.equal(out.ZIM, undefined);
});

const TIMELINE = `PlotData=
  from:05/10/2003 till:09/11/2003 shift:(20,-10) text:"[[England national rugby union team|England]]" color:ENG
  from:09/11/2003 till:16/11/2003 shift:(20,-3) text:"[[New Zealand national rugby union team|New Zealand]]" color:NZL
  from:13/06/2004 till:21/10/2007 shift:(20,-3) text:"[[New Zealand national rugby union team|New Zealand]]" color:NZL
  from:04/05/2026 till:end shift:(20,0) text:"[[South Africa national rugby union team|South Africa]]" color:RSA
`;

test("parseLeaderSpells: dates to ISO, $now/end to null, names to codes", () => {
  const spells = parseLeaderSpells(TIMELINE);
  assert.deepEqual(spells[0], { code: "ENG", from: "2003-10-05", till: "2003-11-09" });
  assert.deepEqual(spells[3], { code: "RSA", from: "2026-05-04", till: null });
  assert.equal(spells.length, 4);
});

test("leaderStats: totals, longest stretch, spell count, current streak", () => {
  const now = new Date("2026-07-13T00:00:00Z").getTime();
  const stats = leaderStats(parseLeaderSpells(TIMELINE), now);
  assert.deepEqual(stats.ENG, { totalWeeks: 5, longestWeeks: 5, longestFrom: "2003-10-05", longestTill: "2003-11-09", spells: 1, currentSince: null, latestYear: 2003 });
  assert.equal(stats.NZL.spells, 2);
  assert.equal(stats.NZL.totalWeeks, 1 + 175);
  assert.equal(stats.NZL.longestWeeks, 175);
  assert.deepEqual(stats.RSA, { totalWeeks: 10, longestWeeks: 10, longestFrom: "2026-05-04", longestTill: null, spells: 1, currentSince: "2026-05-04", latestYear: 2026 });
  assert.equal(stats.NZL.longestTill, "2007-10-21");
});

test("leaderStats: latestYear is the newest year at #1, open spells counting to now", () => {
  const now = new Date("2026-07-13T00:00:00Z").getTime();
  const stats = leaderStats(parseLeaderSpells(TIMELINE), now);
  assert.equal(stats.NZL.latestYear, 2007); // closed spells only: till 2007-10-21
  assert.equal(stats.RSA.latestYear, 2026); // open spell reaches `now`
});

const table = (asOf, code) => ({ asOf, rankings: { [code]: { rank: 1 }, ITA: { rank: 11 } } });
const OPEN_RSA = [
  { code: "FRA", from: "2022-07-11", till: "2022-07-18" },
  { code: "RSA", from: "2026-08-31", till: null },
];

test("settleSpells: a lagging timeline follows the published tables (France, 30 Nov 2026)", () => {
  const rankings = {
    ...table("14 December 2026", "FRA"),
    history: [table("24 August 2026", "NZL"), table("23 November 2026", "RSA"), table("30 November 2026", "FRA"), table("7 December 2026", "FRA")],
  };
  const spells = settleSpells(OPEN_RSA, rankings);
  assert.deepEqual(spells.slice(1), [
    { code: "RSA", from: "2026-08-31", till: "2026-11-30" },
    { code: "FRA", from: "2026-11-30", till: null },
  ]);
  const stats = leaderStats(spells, Date.parse("2026-12-22T00:00:00Z"));
  assert.equal(stats.RSA.currentSince, null);
  assert.deepEqual(stats.FRA, { totalWeeks: 4, longestWeeks: 3, longestFrom: "2026-11-30", longestTill: null, spells: 2, currentSince: "2026-11-30", latestYear: 2026 });
  assert.equal(OPEN_RSA[1].till, null); // input untouched
});

test("settleSpells: two changes of leader while the timeline lags are both kept", () => {
  const rankings = { ...table("14 September 2026", "RSA"), history: [table("24 August 2026", "NZL"), table("31 August 2026", "RSA")] };
  const spells = settleSpells([{ code: "FRA", from: "2026-08-01", till: null }], rankings);
  assert.deepEqual(spells.map((s) => `${s.code} ${s.from} ${s.till}`), [
    "FRA 2026-08-01 2026-08-24", "NZL 2026-08-24 2026-08-31", "RSA 2026-08-31 null",
  ]);
});

test("settleSpells: Wikipedia stands when it agrees, or when there is no table to compare", () => {
  assert.deepEqual(settleSpells(OPEN_RSA, table("14 December 2026", "RSA")), OPEN_RSA);
  assert.deepEqual(settleSpells(OPEN_RSA, null), OPEN_RSA);
});
