import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate, planHeals, pageable, espnStates, secondStates, phoneState, MAX_TRIES } from "./live-check.mjs";
import { pass, statusBody, pageAction, pageBody, espnCode, makeReport, makeLook, keep, STATUS_TITLE, PAGE_TITLE } from "./live-check-run.mjs";
import { SCENARIOS, rehearse, simulate } from "./live-check-replay.mjs";
import { gamesOn, matchBlocks, watchable } from "./live-window.mjs";
import { keepSecond, laySecondScores, secondKey } from "./second-scores.mjs";
import { unswapScores, isSwapped, SWAPPED_GAMES } from "./score-overrides.mjs";
import { settleScores } from "./live-check-run.mjs";
import { pickUpFixes } from "./git-push-retry.mjs";
import { runFixturesBurst } from "./fixtures-burst.mjs";
import { API_SPORTS_CODE_BY_ID } from "./static-fixtures.mjs";

const quiet = () => {};
const MIN = 60000;

// ---- the replays: each game raises exactly its own faults ---------------------------

for (const [name, sc] of Object.entries(SCENARIOS)) {
  test(`replay ${name}: ${sc.title}`, async () => {
    const r = await rehearse(name, { pass, log: quiet });
    assert.deepEqual(Object.keys(r.seen).sort(), [...sc.expect].sort());
    for (const [rule, minute] of Object.entries(sc.firstBy ?? {})) assert.ok(r.seen[rule] <= minute, `${rule} first seen at ${r.seen[rule]}', wanted by ${minute}'`);
    if (sc.clearedBy) assert.ok(r.clearedAt != null && r.clearedAt <= sc.clearedBy, `cleared at ${r.clearedAt}', wanted by ${sc.clearedBy}'`);
    if (sc.right) {
      assert.equal(r.phone, sc.right.at(-1)[1], "the right full time is on the phone");
      assert.ok(r.wrong.length * 5 <= (sc.within ?? 20), `the phone was wrong on the looks at ${r.wrong.join(", ")}'`);
    }
  });
}

test("the grand final as it really went: caught on the first look after the sides swapped, and still open at full time", async () => {
  const r = await rehearse("grand-final", { pass, log: quiet });
  assert.equal(r.seen.mirrored, 40);            // the swap reached phones at 39'; fans had it until 08:15, 3h35 later
  assert.deepEqual(r.open, ["mirrored:FRA-RSA"]);
  assert.deepEqual(r.repairs, [], "no repair guesses which vendor is right");
});

test("a repair that does not work is tried three times, then only now and then: the outage may end while nobody is awake", async () => {
  const sc = SCENARIOS["publish-stuck"];
  const stuck = { ...sc, heal: {} };
  SCENARIOS["__stuck"] = stuck;
  try {
    const r = await rehearse("__stuck", { pass, log: quiet });
    const at = r.repairs.filter((a) => a.kind === "pages").map((a) => a.minute);
    assert.ok(at.length > MAX_TRIES);
    assert.ok(at[MAX_TRIES - 1] - at[0] <= 30 && at.slice(MAX_TRIES).every((m, i) => m - at[MAX_TRIES - 1 + i] >= 25), at.join());
  } finally { delete SCENARIOS["__stuck"]; }
});

// ---- the page tier -------------------------------------------------------------------

test("Nico is pinged only for a fault fans can see that has outlived 15 minutes", () => {
  const now = 1e12;
  const f = (id, min, extra = {}) => ({ id, since: now - min * MIN, detail: id, impact: "x", ...extra });
  assert.deepEqual(pageable([f("a", 5), f("b", 15), f("c", 40, { quiet: true })], now).map((x) => x.id), ["b"]);
});

test("one outage is one ping: a second fault adds one comment, a lasting one adds none", () => {
  const a = { id: "behind:IRE-ENG", detail: "d", impact: "i", since: 0 }, b = { ...a, id: "no-source:SCO-ITA" };
  assert.equal(pageAction(null, []), "none");
  assert.equal(pageAction(null, [a]), "open");
  const open = { body: pageBody([a]) };
  assert.equal(pageAction(open, [a]), "none");
  assert.equal(pageAction(open, [a, b]), "comment");
  assert.equal(pageAction({ body: pageBody([a, b]) }, [a]), "none");
  assert.equal(pageAction(open, []), "close");
});

test("the report edits one issue, opens the page issue once and closes it", async () => {
  const calls = [];
  const gh = {
    findIssue: async () => null,
    call: async (method, path, body) => { calls.push(`${method} ${path} ${body?.title ?? body?.state ?? ""}`.trim()); return { number: path === "issues" && body.title === PAGE_TITLE ? 2 : 1, body: body?.body }; },
  };
  const report = makeReport({ gh, log: quiet });
  const f = { id: "behind:IRE-ENG", detail: "d", impact: "i", since: 0 };
  await report("one", []); await report("two", [f]); await report("three", [f]); await report("four", []);
  assert.deepEqual(calls, [`POST issues ${STATUS_TITLE}`, "PATCH issues/1 open", `POST issues ${PAGE_TITLE}`, "PATCH issues/1 open", "PATCH issues/1 open", "PATCH issues/2 closed"]);
});

test("a GitHub failure never stops the watch", async () => {
  const report = makeReport({ gh: { findIssue: async () => { throw new Error("502"); }, call: async () => { throw new Error("502"); } }, log: quiet });
  await report("body", [{ id: "a", detail: "d", impact: "i", since: 0 }]);
});

test("a look with no Test on writes nothing, so the last game's record stays", async () => {
  let wrote = 0;
  const world = { now: Date.parse("2027-01-10T00:00:00Z"), phone: { fixtures: { fixtures: [] }, errors: [] }, main: {}, espn: [], second: null, fans: null, refresh: null };
  const r = await pass({ now: world.now, look: async () => world, act: async () => [], report: async () => { wrote++; }, state: { mem: {}, open: [], log: [] }, log: quiet });
  assert.equal(wrote, 0);
  assert.equal(r.on, false);
});

test("the status text carries what a reader needs, and a machine-readable copy", async () => {
  const sim = simulate("espn-silent");
  let body;
  let state = { mem: {}, open: [], log: [] };
  for (let m = -20; m <= 35; m += 5) state = await pass({ now: sim.ko + m * MIN, look: sim.look, act: sim.act, report: async (b) => { body = b; }, state, log: quiet });
  assert.match(body, /Ireland v England \| 35 \|/);
  assert.match(body, /ESPN has no score for Ireland v England/);
  const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(body)[1]);
  assert.equal(json.faults[0].id, "no-source:IRE-ENG");
  assert.doesNotMatch(body, /@/);   // editing must never notify
  assert.match(statusBody({ now: sim.ko, look: [], faults: [], log: [], next: matchBlocks([sim.game], { from: sim.from })[0] }), /Next: IRE v ENG, from Sat 6 Feb 2027, 07:10 AEDT/);
});

// ---- the readers -----------------------------------------------------------------------

const event = (state, h, a, extra = {}) => ({
  date: "2027-02-05T20:10Z",
  competitions: [{ status: { type: { state } }, competitors: [{ homeAway: "home", team: { id: "3", displayName: "Ireland" }, score: h }, { homeAway: "away", team: { id: "1", displayName: "England" }, score: a }] }], ...extra,
});
test("ESPN's board: in play, over, still to start, and its 0-0 'no data' full time", () => {
  assert.deepEqual(espnStates({ events: [event("in", "7", "3")] }, espnCode).map(({ home, away, live, h, a }) => [home, away, live, h, a]), [["IRE", "ENG", true, 7, 3]]);
  assert.equal(espnStates({ events: [event("post", "20", "14")] }, espnCode)[0].final, true);
  assert.equal(espnStates({ events: [event("pre", "0", "0")] }, espnCode)[0].pre, true);
  assert.deepEqual(espnStates({ events: [event("post", "0", "0")] }, espnCode), []);
  assert.deepEqual(espnStates({}, espnCode), []);
  assert.equal(espnCode({ id: "999", displayName: "Hong Kong" }), "HKG");
});

test("the second vendor's day: statuses as api-sports sends them, teams we don't track left out", () => {
  const id = Object.fromEntries(Object.entries(API_SPORTS_CODE_BY_ID).map(([k, v]) => [v, Number(k)]));
  const g = (short, h, a, home = id.IRE) => ({ date: "2027-02-05T20:10:00+00:00", status: { short }, teams: { home: { id: home }, away: { id: id.ENG } }, scores: { home: h, away: a } });
  const out = secondStates([g("1H", 3, 0), g("FT", 20, 14), g("NS", null, null), g("POST", null, null), g("FT", 1, 2, 123456)], API_SPORTS_CODE_BY_ID);
  assert.deepEqual(out.map(({ home, live, final, h, a }) => [home, live, final, h, a]), [["IRE", true, false, 3, 0], ["IRE", false, true, 20, 14]]);
});

test("the phone's reading follows the app: a score with no status is full time; either way round is one game", () => {
  const { game } = simulate("healthy");
  const row = { ...game, home: game.away, away: game.home, homeScore: 14, awayScore: 20 };
  assert.deepEqual(phoneState(game, { fixtures: { fixtures: [row] } }), { live: false, final: true, h: 20, a: 14, seed: false });
  assert.equal(phoneState(game, { fixtures: { fixtures: [] } }), null);
});

test("look(): asks the second vendor every other time, and never on a Nations Championship day", async () => {
  const { game } = simulate("healthy");
  const now = Date.parse(game.date) + 20 * MIN;
  const run = async (comp) => {
    let asked = 0;
    const real = globalThis.fetch;
    globalThis.fetch = async () => { asked++; return { headers: new Headers({ "x-ratelimit-requests-remaining": "80" }), json: async () => ({ response: [] }) }; };
    try {
      const get = async (url) => (url.includes("fixtures.json") ? { fixtures: [{ ...game, comp }] } : url.includes("scoreboard") ? { events: [event("in", "7", "3")] } : { ok: true });
      const look = makeLook({ gh: { runs: async () => [] }, key: "k", get, read: async () => '{"competitions":[{"key":"6n-2027","espnLeagueId":180659}]}', log: quiet });
      for (let i = 0; i < 4; i++) await look(now + i * 5 * MIN);
      return asked;
    } finally { globalThis.fetch = real; }
  };
  assert.equal(await run(game.comp), 2);
  assert.equal(await run({ key: "rnc-2028", kind: "competition" }), 0);
});

// ---- when a Test is on -------------------------------------------------------------------

test("a date-only row and a projected final are never 'on'", () => {
  const { game } = simulate("healthy");
  const now = Date.parse(game.date);
  assert.equal(gamesOn([game], now).length, 1);
  assert.equal(gamesOn([game], now - 21 * MIN).length, 0);
  assert.equal(gamesOn([game], now + 191 * MIN).length, 0);
  assert.equal(watchable({ ...game, timeTBC: true }), false);
  assert.equal(watchable({ ...game, final: { projected: true } }), false);
});

test("overlapping games are one block", () => {
  const { game } = simulate("healthy");
  const g = (iso) => ({ ...game, date: iso });
  const b = matchBlocks([g("2027-02-06T14:10:00Z"), g("2027-02-06T16:40:00Z"), g("2027-02-05T20:10:00Z")], { from: Date.parse("2027-02-01T00:00:00Z") });
  assert.deepEqual(b.map((x) => [new Date(x.from).toISOString(), x.games.length]), [["2027-02-05T19:50:00.000Z", 1], ["2027-02-06T13:50:00.000Z", 2]]);
});

// ---- the repairs' own data --------------------------------------------------------------------

test("a stored second score fills only a row with none, goes stale in play, and stays at full time", () => {
  const { game } = simulate("healthy");
  const now = Date.parse(game.date) + 40 * MIN;
  const live = keepSecond({}, [{ game, state: { live: true, h: 10, a: 7 } }], now);
  assert.deepEqual(Object.keys(live), [secondKey(game)]);
  assert.equal(keepSecond(live, [{ game, state: { live: true, h: 10, a: 7 } }], now + 5 * MIN), live, "an unchanged score is not rewritten every look");
  const [row] = laySecondScores([game], live, { nowMs: now, log: quiet });
  assert.deepEqual([row.homeScore, row.awayScore, row.status], [10, 7, { short: "LIVE", live: true }]);
  const espn = { ...game, homeScore: 12, awayScore: 7, status: { live: true } };
  assert.equal(laySecondScores([espn], live, { nowMs: now, log: quiet })[0], espn, "ESPN's own score wins");
  assert.equal(laySecondScores([game], live, { nowMs: now + 21 * MIN, log: quiet })[0], game);
  const ft = keepSecond(live, [{ game, state: { live: false, h: 20, a: 14 } }], now);
  assert.equal(laySecondScores([game], ft, { nowMs: now + 600 * MIN, log: quiet })[0].status, undefined);
  assert.equal(keepSecond(ft, [], now + 20 * 86400000), ft, "a result ESPN never lists stays while the season is on");
  assert.deepEqual(keepSecond(ft, [], now + 61 * 86400000), {}, "old games leave the store");
});

test("a swapped game is turned round in play and at full time, and the check stops calling it wrong", () => {
  const { game } = simulate("healthy");
  const table = { "2027-02-05 IRE-ENG": { source: "test" } };
  assert.deepEqual(unswapScores({ "espn-1": { home: 3, away: 10, live: true }, x: { home: 1, away: 2 } }, [game], { table, log: quiet }), { "espn-1": { home: 10, away: 3, live: true }, x: { home: 1, away: 2 } });
  assert.equal(isSwapped("ENG", "IRE", game.date, table), true);
  const now = Date.parse(game.date) + 30 * MIN;
  const world = {
    now, phone: { fixtures: { fixtures: [{ ...game, homeScore: 10, awayScore: 3, status: { live: true } }] }, errors: [] }, main: null,
    espn: [{ date: game.date, home: "IRE", away: "ENG", live: true, final: false, h: 3, a: 10 }], second: { at: now, states: [{ date: game.date, home: "IRE", away: "ENG", live: true, final: false, h: 10, a: 3 }] }, fans: null, refresh: null,
  };
  assert.deepEqual(evaluate(world, {}, { swapped: () => true }).faults, []);
  assert.deepEqual(evaluate(world, {}).faults.map((f) => f.rule), ["mirrored", "vendors-mirrored"]);
});

test("every swapped row names its source, and none is left behind", () => {
  for (const [key, row] of Object.entries(SWAPPED_GAMES)) {
    assert.match(key, /^\d{4}-\d\d-\d\d [A-Z]{3}-[A-Z]{3}$/);
    assert.ok(row.source?.length > 10, `${key} needs a source`);
  }
});

test("a refresh already running gets a look's grace; a queued one is left to run", () => {
  const now = 1e12;
  const f = [{ id: "behind:A-B", rule: "behind", heal: "refresh", since: now - 6 * MIN }];
  const plan = (refresh, faults = f) => planHeals(faults, { now, refresh }, { heals: {}, tries: {} });
  assert.deepEqual(plan({ running: { id: 7, startedAt: now - 60 * MIN }, queued: false }), []);
  assert.equal(plan({ running: { id: 7, startedAt: now - 60 * MIN }, queued: false }, [{ ...f[0], since: now - 11 * MIN }])[0].cancel, 7);
  assert.deepEqual(plan({ running: null, queued: true }), []);
  assert.equal(plan({ running: null, queued: false })[0].kind, "refresh");
});

// ---- a fix merged during a game reaches the burst that is running ---------------------------------

test("pickUpFixes: pulls when main's scripts/ moved, leaves the tree alone when only data did", () => {
  const dir = mkdtempSync(join(tmpdir(), "live-"));
  const sh = (cmd, cwd = dir) => execSync(cmd, { cwd, stdio: "pipe" }).toString();
  const id = '-c user.name=t -c user.email=t@example.com';
  sh("git init -q --bare -b main origin.git && git clone -q origin.git a 2>&1 && git clone -q origin.git b 2>&1");
  const a = join(dir, "a"), b = join(dir, "b");
  mkdirSync(join(a, "scripts"));
  writeFileSync(join(a, "scripts/x.mjs"), "1"); writeFileSync(join(a, "scripts/second-scores.json"), "{}"); writeFileSync(join(a, "data.json"), "1");
  sh(`git checkout -q -B main && git add -A && git ${id} commit -qm one && git push -q -u origin main`, a);
  sh("git pull -q origin main && git checkout -q main && git branch -q -u origin/main", b);
  const run = (cmd) => execSync(cmd, { cwd: b, stdio: "pipe" });
  assert.equal(pickUpFixes({ run, log: quiet }), false);
  writeFileSync(join(a, "data.json"), "2"); sh(`git ${id} commit -qam two && git push -q`, a);
  assert.equal(pickUpFixes({ run, log: quiet }), false);
  assert.equal(readFileSync(join(b, "data.json"), "utf8"), "1");
  writeFileSync(join(a, "scripts/x.mjs"), "2"); sh(`git ${id} commit -qam three && git push -q`, a);
  writeFileSync(join(b, "notes.json"), "uncommitted");
  assert.equal(pickUpFixes({ run, log: quiet }), true);
  assert.equal(readFileSync(join(b, "scripts/x.mjs"), "utf8"), "2");
  assert.equal(readFileSync(join(b, "notes.json"), "utf8"), "uncommitted");
  assert.equal(pickUpFixes({ run: () => { throw new Error("offline"); }, log: quiet }), false);
});

test("the fixtures burst looks for merged fixes before every build", async () => {
  const order = [];
  let left = 2;
  await runFixturesBurst({ pickUp: () => order.push("pull"), build: async () => order.push("build"), stillLive: async () => --left > 0, sleep: async () => {}, now: () => 0 });
  assert.deepEqual(order, ["pull", "build", "pull", "build"]);
});

test("every ESPN request the live build makes has a time limit", () => {
  for (const file of ["build-fixtures.mjs", "fetch-league-fixtures.mjs", "fetch-espn-fixtures.mjs", "live-check-run.mjs"]) {
    const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    for (const m of src.matchAll(/(?:await|return) (?:fetch|fetchImpl)\(([^;]*);/g)) assert.match(m[1], /AbortSignal\.timeout/, `${file}: ${m[0].slice(0, 60)}`);
  }
});

test("the Worker starts the check only while a Test is on, or when it can't tell", async () => {
  const { liveCheckDue } = await import("../worker/src/live-check-due.js");
  const { game } = simulate("healthy");
  const ko = Date.parse(game.date);
  const get = async () => ({ ok: true, json: async () => ({ fixtures: [game] }) });
  assert.equal(await liveCheckDue(ko - 15 * MIN, get), true);
  assert.equal(await liveCheckDue(ko - 60 * MIN, get), false);
  assert.equal(await liveCheckDue(ko + 200 * MIN, get), false);
  assert.equal(await liveCheckDue(ko, async () => { throw new Error("down"); }), true);
});

test("one unanswered ESPN request is not a silence, and a newer score on the phone is left alone", () => {
  const { game } = simulate("healthy");
  const ko = Date.parse(game.date);
  const world = (minute, espn, phone, second) => ({
    now: ko + minute * MIN, phone: { fixtures: { fixtures: [{ ...game, homeScore: phone[0], awayScore: phone[1], status: { live: true } }] }, errors: [] }, main: null,
    espn: espn ? [{ date: game.date, home: "IRE", away: "ENG", live: true, final: false, h: espn[0], a: espn[1] }] : [],
    second: { at: 0, states: [{ date: game.date, home: "IRE", away: "ENG", live: true, final: false, h: second[0], a: second[1] }] }, fans: null, refresh: null,
  });
  const a = evaluate(world(20, [7, 0], [7, 0], [3, 0]));
  const b = evaluate(world(25, null, [7, 0], [3, 0]), a.mem);
  assert.deepEqual(b.faults, [], "one blip");
  const c = evaluate(world(30, null, [7, 0], [3, 0]), b.mem);
  assert.deepEqual(c.faults.map((f) => [f.rule, f.quiet]), [["no-source", true]], "silent, but the phone is ahead of the slower source");
  const d = evaluate(world(35, null, [7, 0], [10, 0]), c.mem);
  assert.equal(d.faults[0].quiet, false, "the second source has moved past it");
});

test("ESPN answering with a clock that has stopped is a fault; half time and a league whose clock never runs are not", () => {
  const KO = Date.parse("2027-02-05T20:10:00Z");
  const g = { id: "espn-1", date: "2027-02-05T20:10:00.000Z", home: { code: "IRE", name: "Ireland", tracked: true }, away: { code: "ENG", name: "England", tracked: true }, comp: { key: "6n-2027", kind: "competition" } };
  const run = (clockAt) => {
    let mem = {}, first = null;
    for (let m = 0; m <= 100; m += 5) {
      const row = { ...g, homeScore: 14, awayScore: 0, status: { short: "x", live: true } }, fixtures = { fixtures: [row] };
      const r = evaluate({ now: KO + m * MIN, phone: { fixtures, errors: [] }, main: { fixtures }, espn: [{ date: g.date, home: "IRE", away: "ENG", live: true, h: 14, a: 0, clock: clockAt(m) }], refresh: { running: { id: 1, startedAt: KO }, queued: false }, fans: { ok: true } }, mem);
      mem = r.mem;
      if (first == null && r.faults.some((f) => f.rule === "source-frozen")) first = m;
    }
    return first;
  };
  assert.equal(run((m) => `${Math.min(m, 20) + 1}'`), 35, "stood still from the 20th minute");
  assert.equal(run((m) => (m >= 45 && m < 65 ? "HT" : `${m + 1}'`)), null);
  assert.equal(run(() => "1'"), null);
});

test("each game leaves a row: how far behind, how long the wrong side, how late the result", async () => {
  const row = async (name) => Object.values((await rehearse(name, { pass, log: () => {} })).record)[0];
  const good = await row("healthy");
  assert.ok(good.looks > 20 && good.behind === 0 && good.wrongSide === 0 && good.finalLate <= 5, JSON.stringify(good));
  const names = Object.keys(SCENARIOS);
  const rows = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await row(n)])));
  assert.ok(names.some((n) => rows[n].behind >= 10), "a frozen score shows in its row");
  assert.ok(names.some((n) => rows[n].wrongSide >= 5), "so does a swapped one");
});

test("two runs over one game make one row, and a failed save never costs a look", async () => {
  let files = null;
  const gh = { call: async (m, p, b) => {
    if (p.startsWith("contents/")) { if (!files) throw new Error("HTTP 404"); return { content: Buffer.from(JSON.stringify(files)).toString("base64") }; }
    if (p === "git/trees") { files = JSON.parse(b.tree.find((x) => x.path === "games.json").content); return { sha: "t" }; }
    if (m === "GET") return p.startsWith("git/ref/") ? { object: { sha: "a" } } : { tree: { sha: "b" } };
    return { sha: "c" };
  } };
  const r = { label: "Ireland v England", date: "2027-02-05T20:10:00.000Z", looks: 10, behind: 4, wrongSide: 0, finalLate: null, faults: [], last: 0 };
  const saved = await keep(gh, { run: "1", on: true, record: { "IRE-ENG": r } }, "");
  assert.equal(await keep(gh, { run: "1", on: true, record: { "IRE-ENG": { ...r, looks: 11 } } }, saved), saved, "nothing worth writing");
  await keep(gh, { run: "2", on: false, record: { "IRE-ENG": { ...r, looks: 5, behind: 9, finalLate: 3, final: "FT 20-13" } } }, "");
  const g = files["2027-02-05 IRE-ENG"];
  assert.deepEqual([g.looks, g.behind, g.finalLate, g.final], [15, 9, 3, "FT 20-13"]);
  assert.equal(await keep({ call: async () => { throw new Error("HTTP 500"); } }, { run: "3", record: { "IRE-ENG": r } }, "x", { log: () => {} }), "x");
});

test("an entry made to replace a score applies only while the source still shows that score", () => {
  const { game } = simulate("healthy");
  const now = Date.parse(game.date) + 60 * MIN, row = (h, a, live = true) => ({ ...game, homeScore: h, awayScore: a, ...(live ? { status: { short: "60'", live: true } } : {}) });
  const store = keepSecond({}, [{ game, state: { live: true, h: 17, a: 7 }, over: { h: 10, a: 0 } }], now), lay = (r) => laySecondScores([r], store, { nowMs: now, log: quiet })[0];
  assert.deepEqual([lay(row(10, 0)).homeScore, lay(row(10, 0)).awayScore], [17, 7], "ESPN has stopped");
  assert.equal(lay(row(10, 7)).homeScore, 10, "ESPN moves again: it wins at once");
  assert.equal(lay(row(10, 0, false)).homeScore, 10, "a full time never gives way to a running score");
  const ft = keepSecond({}, [{ game, state: { live: false, h: 20, a: 14 }, over: { h: 17, a: 14 } }], now);
  const done = laySecondScores([row(17, 14, false)], ft, { nowMs: now + 5 * 86400000, log: quiet })[0];
  assert.deepEqual([done.homeScore, done.awayScore, done.status], [20, 14, undefined]);
});

test("settleScores: a stale score is replaced on the published list, a dropped game goes back in, and nothing else moves", () => {
  const { game } = simulate("healthy");
  const now = Date.parse(game.date) + 60 * MIN, other = { ...game, id: "x", home: { code: "SCO" }, away: { code: "ITA" }, homeScore: 3, awayScore: 3, status: { live: true } };
  const opts = (rows, store = {}) => ({ store, doc: { fixtures: rows }, games: [game], now, log: quiet });
  const entry = { game: "IRE-ENG", state: { live: true, final: false, h: 17, a: 7 }, over: { h: 10, a: 0 } };
  const out = settleScores([entry], opts([other, { ...game, homeScore: 10, awayScore: 0, status: { live: true } }]));
  assert.deepEqual(out.doc.fixtures.map((f) => [f.homeScore, f.awayScore]), [[3, 3], [17, 7]]);
  assert.equal(settleScores([entry], opts(out.doc.fixtures, out.store)), null, "a second look writes nothing");
  const back = settleScores([{ ...entry, over: null, row: game }], opts([other]));
  assert.deepEqual(back.doc.fixtures.map((f) => [f.home.code, f.homeScore]), [["SCO", 3], ["IRE", 17]]);
  const ft = { ...game, homeScore: 20, awayScore: 14 };
  assert.deepEqual(settleScores([{ ...entry, over: null }], opts([ft]))?.doc.fixtures ?? [ft], [ft], "a full time stays");
});

test("no fault that a third source can settle is left for a person", async () => {
  for (const name of Object.keys(SCENARIOS).filter((n) => SCENARIOS[n].right)) {
    const r = await rehearse(name, { pass, log: quiet });
    const allowed = ["refresh-dead", "game-dropped"].includes(name) ? r.needsEyes : [];
    assert.deepEqual(r.needsEyes.filter((x) => !allowed.includes(x)), [], name);
  }
});

test("a game called off is not put back: no source has it any more", () => {
  const { game } = simulate("healthy");
  const world = (m) => ({ now: Date.parse(game.date) + m * MIN, phone: { fixtures: { fixtures: [] }, errors: [] }, main: { fixtures: { fixtures: [] } }, espn: [], second: { at: 0, states: [] }, refresh: null });
  const a = evaluate(world(-20), { known: [game] }), b = evaluate(world(-10), a.mem);
  assert.equal(b.faults.find((f) => f.rule === "not-listed").also, undefined);
});
