import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FEEDS } from "./feed-contract.mjs";
import { trustProblems, tally, plan, needsClaude, MAX_AGE } from "./trust-check.mjs";
import { writeLog, readLog } from "./trust-log.mjs";
import { addFaults } from "./faults.mjs";

// The committed files as a phone would have them an hour from the newest one,
// every stamp made fresh, so the tests don't age.
const HOUR = 3600000;
function world(edit = () => {}, { at } = {}) {
  const main = Object.fromEntries(FEEDS.map((n) => [n, JSON.parse(readFileSync(n, "utf8"))]));
  const now = at ? Date.parse(at) : Math.max(...FEEDS.map((n) => Date.parse(main[n].updatedAt))) + HOUR / 2;
  for (const n of FEEDS) if (MAX_AGE[n]) main[n].updatedAt = new Date(now - HOUR / 2).toISOString();
  const w = { now, main, phone: structuredClone(main), espn: null, wiki: null, fans: { ok: true } };
  edit(w);
  return w;
}
const ids = (w) => trustProblems(w).map((p) => p.id);
const fresh = (edit) => { const base = new Set(ids(world())); return trustProblems(world(edit)).filter((p) => !base.has(p.id)); };
const sixN = (w, id = "seed-6n2027-ire-eng") => w.phone["fixtures.json"].fixtures.find((f) => f.id === id);

test("reliable: a file that can't be read, is broken, or was never published", () => {
  const gone = fresh((w) => { w.phone["nations.json"] = null; });
  assert.ok(gone.some((p) => p.id === "unreadable nations.json" && p.heal === "pages" && p.goal === "reliable"));
  assert.ok(fresh((w) => { w.phone["fixtures.json"].fixtures.length = 9; }).some((p) => p.id === "broken fixtures.json" && p.heal === "pages"));
  assert.equal(fresh((w) => { w.phone["fixtures.json"].fixtures.length = 9; w.wiki = [{ day: "2027-03-13", at: "2027-03-13T20:10:00Z", home: "IRE", away: "FRA", h: null, a: null, page: "6N" }]; }).length, 1, "one broken file is one problem");
  const old = fresh((w) => { w.now += HOUR; w.phone["nations.json"].updatedAt = new Date(w.now - 5 * HOUR).toISOString(); });
  assert.deepEqual(old.map((p) => [p.id, p.heal]), [["unpublished nations.json", "pages"]]);
  assert.deepEqual(fresh((w) => { w.phone["nations.json"].updatedAt = new Date(w.now - HOUR).toISOString(); }), [], "a deploy on its way is not a fault");
  assert.deepEqual(fresh((w) => { w.phone["nations.json"].updatedAt = new Date(w.now - 5 * HOUR).toISOString(); }).map((p) => p.id), ["unpublished nations.json"], "stuck on phones while ours is made anew every quarter of an hour");
  assert.equal(fresh((w) => { w.fans = { ok: false, detail: "HTTP 429" }; })[0].id, "fans");
});

test("timely: a file that has stopped, and a finished game without its result", () => {
  const dead = fresh((w) => { for (const s of [w.main, w.phone]) s["fixtures.json"].updatedAt = new Date(w.now - 40 * HOUR).toISOString(); });
  assert.deepEqual(dead.map((p) => [p.id, p.heal]), [["stale fixtures.json", "fixtures"]]);
  const game = (w, hoursAgo, extra = {}) => { const g = sixN(w); Object.assign(g, { date: new Date(w.now - hoursAgo * HOUR).toISOString() }, extra); return g; };
  assert.ok(fresh((w) => { game(w, 4); }).some((p) => p.id.startsWith("no-result fixtures") && p.heal === "fixtures"));
  assert.ok(fresh((w) => { game(w, 4, { homeScore: 14, awayScore: 43, status: { short: "66'", live: true } }); }).some((p) => /still shows as being played/.test(p.detail)), "the Bledisloe of 17 Oct 2026");
  assert.ok(!fresh((w) => { game(w, 1); }).some((p) => p.id.startsWith("no-result")), "a game being played is the live check's");
});

test("accurate: a result the wrong way round is seen in our own files, against ESPN and against Wikipedia", () => {
  const final = (w) => w.phone["nations.json"].results.find((r) => r.week === "Final" && r.home.name === "France");
  const swap = (w) => { const g = final(w); [g.home.score, g.away.score] = [g.away.score, g.home.score]; };
  const at = { at: "2026-11-30T20:00:00Z" };
  const seen = (edit) => { const was = new Set(ids(world(() => {}, at))); return trustProblems(world(edit, at)).filter((p) => !was.has(p.id) && p.id.startsWith("score-")); };
  assert.deepEqual(seen(swap).map((p) => p.id), ["score-feeds 2026-11-29 FRA-RSA"]);
  const wiki = [{ day: "2026-11-29", at: null, home: "RSA", away: "FRA", h: 34, a: 40, page: "2026 Nations Championship" }];
  assert.deepEqual(seen((w) => { w.wiki = wiki; }), [], "listed the other way round is no difference");
  assert.ok(seen((w) => { swap(w); w.wiki = wiki; }).some((p) => p.id === "score-wiki 2026-11-29 FRA-RSA"));
  assert.ok(seen((w) => { swap(w); w.espn = [{ date: "2026-11-29T16:40Z", home: "FRA", away: "RSA", h: 40, a: 34, final: true }]; }).some((p) => p.id === "score-espn 2026-11-29 FRA-RSA"));
});

test("accurate: another kickoff, another day, the other side at home, a game we don't have", () => {
  const at = { at: "2027-01-10T00:00:00Z" };
  const wiki = [{ day: "2027-02-05", at: "2027-02-05T20:10:00Z", home: "IRE", away: "ENG", h: null, a: null, page: "6N" }, { day: "2027-02-06", at: "2027-02-06T16:40:00Z", home: "FRA", away: "WAL", h: null, a: null, page: "6N" }];
  const seen = (edit) => trustProblems(world((w) => { w.wiki = structuredClone(wiki); edit(w); }, at)).filter((p) => /wiki|missing|time-|espn/.test(p.id)).map((p) => p.id.split(" ")[0]);
  assert.deepEqual(seen(() => {}), []);
  assert.deepEqual(seen((w) => { w.wiki[0].at = "2027-02-05T20:00:00Z"; }), ["time-wiki"]);
  assert.deepEqual(seen((w) => { w.wiki[1].at = null; w.wiki[1].day = "2027-02-08"; }), ["day-wiki"]);
  assert.deepEqual(seen((w) => { [w.wiki[0].home, w.wiki[0].away] = ["ENG", "IRE"]; }), ["home-wiki"]);
  assert.deepEqual(seen((w) => { w.phone["fixtures.json"].fixtures = w.phone["fixtures.json"].fixtures.filter((f) => f.id !== "seed-6n2027-fra-wal"); }), ["missing"]);
  assert.ok(seen((w) => { w.espn = [{ date: "2027-02-05T21:10Z", home: "IRE", away: "ENG", pre: true }]; }).includes("time-espn"));
  assert.deepEqual(seen((w) => { w.wiki[0].at = "2027-02-05T20:00:00Z"; w.acks = { "time-wiki 2027-02-05 ENG-IRE": "union says so" }; }), [], "a difference someone has settled stays quiet");
});

test("ready: a game days away with no time, or that ESPN doesn't list", () => {
  const at = { at: "2027-02-02T00:00:00Z" };
  const seen = (edit) => trustProblems(world(edit, at)).filter((p) => p.id.startsWith("ready")).map((p) => p.title);
  assert.deepEqual(seen(() => {}), []);
  assert.deepEqual(seen((w) => { sixN(w).timeTBC = true; }), ["IRE v ENG is days away with no kickoff time"]);
  assert.equal(seen((w) => { w.espn = []; }).length, 3);
});

test("repairs: tried at once, spaced out, three at most, then it is Claude's; a lead goes to Claude on the second look", () => {
  const p = [{ id: "a", heal: "pages", seen: true, goal: "reliable" }, { id: "b", lead: true }];
  let now = 0, mem = {}, tries = 0;
  for (let i = 0; i < 8; i++, now += HOUR) { const r = plan(p, mem, now); mem = r; tries += r.heals.length; if (i === 0) assert.ok(!needsClaude(p[0], r.problems.a, now) && !needsClaude(p[1], r.problems.b, now)); if (i === 1) assert.ok(needsClaude(p[1], r.problems.b, now)); }
  assert.equal(tries, 3);
  assert.ok(needsClaude(p[0], mem.problems.a, now));
  assert.deepEqual(plan([], mem, now).cleared, ["a", "b"]);
});

test("the measures count only what fans can see, and hours of a wrong fact", () => {
  let d = tally({}, "d", [], 1);
  d = tally(d, "d", [{ goal: "accurate", seen: true }, { goal: "reliable", seen: false }], 1.2);
  assert.deepEqual(d.d, { looks: 2, reliable: 2, timely: 2, accurate: 1, wrongHours: 1.2 });
});

test("the record: the first write makes the branch, the next builds on it, a lost race is tried again", async () => {
  const refs = {}, calls = [];
  let lose = 0;
  const gh = { call: async (m, p, b) => {
    calls.push(`${m} ${p}`);
    if (p.startsWith("contents/")) { if (!refs.tip) throw new Error("HTTP 404"); return { content: Buffer.from('{"x":1}').toString("base64") }; }
    if (p.startsWith("git/ref/")) { if (!refs.tip) throw new Error("HTTP 404"); return { object: { sha: refs.tip } }; }
    if (p.startsWith("git/commits/")) return { tree: { sha: "t0" } };
    if (p === "git/trees") return { sha: "t" };
    if (p === "git/commits") return { sha: `c${calls.length}`, parents: b.parents };
    if (lose-- > 0) throw new Error("HTTP 422 not a fast forward");
    refs.tip = b.sha;
  } };
  assert.equal(await readLog(gh, "trust.json"), null);
  await writeLog(gh, { "trust.json": {} }, "one");
  assert.ok(calls.includes("POST git/refs"));
  lose = 2;
  await writeLog(gh, { "games.json": {} }, "two", { sleep: async () => {} });
  assert.equal(calls.filter((c) => c.startsWith("PATCH git/refs")).length, 3);
  assert.deepEqual(await readLog(gh, "trust.json"), { x: 1 });
});

test("a fault a check saw is written once, and closed when it clears", () => {
  const f = { key: "stale nations.json", saw: "Scores stopped.", area: "scores", since: Date.parse("2027-02-05T20:00:00Z"), check: "App trust check" };
  const one = addFaults(null, [f]);
  assert.equal(one[0].id, "2027-02-05 stale nations.json");
  assert.equal(addFaults(one, [f]), one);
  assert.equal(addFaults(one, [{ key: f.key, since: f.since, cleared: f.since + HOUR }])[0].cleared, "2027-02-05T21:00:00.000Z");
  assert.deepEqual(addFaults([], [{ key: "x", since: 0, cleared: 1 }]), [], "one that never reached the list is not added when it clears");
});
