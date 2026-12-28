// The live Test check, running: looks at the app every five minutes while a
// Test is on, repairs what it can, and writes down what it saw. The rules are
// in live-check.mjs; CLAUDE.md ("While a Test is on") says who does what.
//
//   node scripts/live-check-run.mjs                       the real thing (live-check.yml)
//   node scripts/live-check-run.mjs --once                one look, no loop
//   node scripts/live-check-run.mjs --try-repairs         proves the token may start a refresh and publish the
//                                                         app's files (both harmless off a match day)
//   node scripts/live-check-run.mjs --at 2027-02-05T20:40:00Z
//                                                         one look with the real feeds and vendors as if it were
//                                                         that minute; prints the report and repairs nothing
//   node scripts/live-check-run.mjs --replay <scenario> [--every <seconds>] [--issue]
//                                                         a recorded or made-up game (live-check-replay.mjs)
//
// What it leaves behind:
//   - one issue, "Live Test check", whose text is replaced on every look: the
//     games, what the app shows against ESPN and the second vendor, the open
//     faults and the repairs tried. Editing it notifies nobody. The Claude on
//     duty reads it, because a cloud session can't reach the app's address.
//   - "🔴 Live Test fault", assigned to Nico, only for a fault fans can see that
//     is still there after 15 minutes. It closes itself when the fault clears.

import { readFile, writeFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { evaluate, planHeals, pageable, recordLook, espnStates, secondStates, stateFor, allGames, PASS_MS } from "./live-check.mjs";
import { gamesOn, matchBlocks } from "./live-window.mjs";
import { ESPN_TEAM_IDS, UNTRACKED_CODES, leagueOf } from "./fetch-espn-fixtures.mjs";
import { API_SPORTS_CODE_BY_ID } from "./static-fixtures.mjs";
import { isSwapped } from "./score-overrides.mjs";
import { keepSecond, laySecondScores, loadSecondScores, SECOND_STORE } from "./second-scores.mjs";
import { pushWithRetries, BOT_IDENTITY } from "./git-push-retry.mjs";
import { scoringFrom, gameKey, loadSides, SIDES_STORE } from "./score-witness.mjs";
import { makeReferee } from "./referee.mjs";
import { sydney } from "./watchdog.mjs";
import { ALERT_OWNER } from "./notify.mjs";
import { readLog, writeLog } from "./trust-log.mjs";
import { addFaults } from "./faults.mjs";

const SITE = "https://nico101rsa.github.io/rugby-nations-tracker";
const FANS = "https://rugby-tracker-fans.4jc94jpbb7.workers.dev/health";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/rugby";
const SECOND = "https://v1.rugby.api-sports.io/games";
export const RUN_MAX_MS = 5.5 * 3600 * 1000;   // under GitHub's 6-hour job limit; the last act starts the next run
const SECOND_FLOOR = 25;                       // leave the day's last calls to the refresh job
export const STATUS_TITLE = "Live Test check";
export const PAGE_TITLE = "🔴 Live Test fault";

const CODE_BY_ESPN = Object.fromEntries(Object.entries(ESPN_TEAM_IDS).map(([c, id]) => [String(id), c]));
export const espnCode = (team) =>
  CODE_BY_ESPN[String(team?.id ?? "")] ?? UNTRACKED_CODES[team?.displayName] ?? String(team?.displayName ?? "").slice(0, 3).toUpperCase();

async function getJson(url, opts = {}) {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20000), ...opts });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ---- GitHub -------------------------------------------------------------------

export function github({ repo = process.env.GITHUB_REPOSITORY, token = process.env.GH_TOKEN, fetchImpl = fetch } = {}) {
  const call = async (method, path, body) => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/${path}`, {
      method,
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "rugby-live-check" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
    return res.status === 204 ? null : res.json().catch(() => null);
  };
  return {
    call,
    dispatch: (workflow, inputs) => call("POST", `actions/workflows/${workflow}/dispatches`, { ref: "main", ...(inputs ? { inputs } : {}) }),
    runs: async (workflow, status) => (await call("GET", `actions/workflows/${workflow}/runs?status=${status}&per_page=10`)).workflow_runs,
    // Open or closed, newest first: a closed status issue is reopened, not doubled.
    findIssue: async (title, state = "all") => {
      for (let page = 1; page <= 3; page++) {
        const list = await call("GET", `issues?state=${state}&creator=github-actions[bot]&sort=updated&per_page=100&page=${page}`);
        const hit = list.find((i) => i.title === title && !i.pull_request);
        if (hit || list.length < 100) return hit ?? null;
      }
      return null;
    },
  };
}

// ---- looking --------------------------------------------------------------------

export function makeLook({ gh, key = process.env.RUGBY_API_KEY, get = getJson, read = (p) => readFile(p, "utf8"), log = console.log } = {}) {
  let turn = 0, left = null, second = null;
  return async function look(now, mem = {}) {
    turn++;
    const phone = { errors: [] };
    const disk = async (name) => JSON.parse(await read(`${name}.json`));
    const main = {};
    await Promise.all([
      ...["fixtures", "nations", "standings"].map(async (name) => {
        try { phone[name] = await get(`${SITE}/${name}.json`); } catch (err) { phone.errors.push(name); log(`${name}.json: ${err.message}`); }
      }),
      ...["fixtures", "nations"].map(async (name) => { main[name] = await disk(name).catch(() => null); }),
    ]);
    const games = gamesOn(allGames(phone.fixtures?.fixtures, main.fixtures?.fixtures, mem.known), now);
    const book = await disk(SIDES_STORE.replace(/\.json$/, "")).catch(() => null);
    const world = { now, phone, main, book, espn: [], second: null, third: null, fans: null, refresh: null };
    if (!games.length) return world;

    const registry = await disk("competitions").catch(() => null);
    const leagues = new Set(games.map((g) => leagueOf(g, registry)));
    const day = (d) => new Date(d).toISOString().slice(0, 10);
    await Promise.all([
      ...[...leagues].map(async (l) => {
        try { world.espn.push(...espnStates(await get(`${ESPN}/${l}/scoreboard?dates=${new Date(now).getUTCFullYear()}`), espnCode)); }
        catch (err) { log(`ESPN league ${l}: ${err.message}`); }
      }),
      (async () => {
        try { const h = await get(FANS); world.fans = { ok: h?.ok === true, detail: h?.error }; } catch (err) { world.fans = { ok: false, detail: err.message }; }
      })(),
      (async () => {
        try {
          const [running, queued] = await Promise.all([gh.runs("refresh-data.yml", "in_progress"), gh.runs("refresh-data.yml", "queued")]);
          const r = running[0];
          world.refresh = { running: r ? { id: r.id, startedAt: Date.parse(r.run_started_at ?? r.created_at) } : null, queued: queued.length > 0 };
        } catch (err) { log(`refresh runs: ${err.message}`); }
      })(),
    ]);

    // Each game's list of tries and kicks: it says whose points a score is.
    world.scoring = {};
    await Promise.all(games.filter((g) => Date.parse(g.date) <= now && /^espn-\d+$/.test(g.id)).map(async (g) => {
      try { world.scoring[g.id] = scoringFrom(await get(`${ESPN}/${leagueOf(g, registry)}/summary?event=${g.id.slice(5)}`)); }
      catch (err) { log(`scoring list, ${g.home.code} v ${g.away.code}: ${err.message}`); }
    }));

    // The second vendor: every other look, every look while a game has no
    // score from ESPN, and never for the Nations Championship, whose own feed
    // is that vendor and spends its calls.
    const ask = games.filter((g) => Date.parse(g.date) <= now && !String(g.comp?.key ?? "").startsWith("rnc-"));
    const rnc = games.some((g) => String(g.comp?.key ?? "").startsWith("rnc-"));
    const dark = ask.some((g) => !stateFor(g, world.espn));
    if (key && ask.length && !rnc && (left == null || left > SECOND_FLOOR) && (dark || turn % 2 === 1)) {
      try {
        const states = [];
        for (const d of new Set(ask.map((g) => day(g.date)))) {
          const res = await fetch(`${SECOND}?date=${d}`, { headers: { "x-apisports-key": key }, signal: AbortSignal.timeout(20000) });
          left = Number(res.headers.get("x-ratelimit-requests-remaining") ?? NaN) || left;
          const day = await res.json();
          // It answers 200 with its reason inside when it refuses a request.
          if (day?.errors && Object.keys(day.errors).length) log(`second vendor: ${JSON.stringify(day.errors).slice(0, 200)}`);
          states.push(...secondStates(day?.response, API_SPORTS_CODE_BY_ID));
        }
        second = { at: now, states };
      } catch (err) { log(`second vendor: ${err.message}`); }
    }
    if (second && now - second.at < 2 * PASS_MS) world.second = second;
    world.secondLeft = left;
    return world;
  };
}

// ---- doing ----------------------------------------------------------------------

const DO = {
  refresh: async (a, { gh }) => {
    if (a.cancel) { await gh.call("POST", `actions/runs/${a.cancel}/cancel`); }
    await gh.dispatch("refresh-data.yml", { source: "live-check" });
    return a.cancel ? "stopped the running score refresh and started a new one" : "started a score refresh";
  },
  pages: async (a, { gh }) => { await gh.call("POST", "pages/builds"); return "published the app's files again"; },
  fans: async (a, { gh }) => { await gh.dispatch("deploy-fans-worker.yml"); return "deployed the fans counter again"; },
  "second-score": async (a, { world, games }) => {
    const store = await loadSecondScores(), doc = JSON.parse(await readFile("fixtures.json", "utf8"));
    const out = settleScores(a.entries, { store, doc, games, now: world.now });
    let sides = false;
    for (const { game: key, side } of a.entries) {
      const game = side && games.find((g) => `${g.home.code}-${g.away.code}` === key);
      if (!game) continue;
      // The next score refresh turns the source round, or stops turning it, by this.
      const kept = loadSides();
      if (kept[gameKey(game)]?.espn === side) continue;
      await writeFile(SIDES_STORE, JSON.stringify({ ...kept, [gameKey(game)]: { ...kept[gameKey(game)], espn: side, at: new Date(world.now).toISOString() } }, null, 1) + "\n");
      sides = true;
    }
    if (!out && !sides) return null;
    if (out) {
      if (out.store !== store) await writeFile(SECOND_STORE, JSON.stringify(out.store, null, 1) + "\n");
      // Straight onto the published list as well: with ESPN down or the ordinary
      // build broken, nothing else would carry the score to a phone.
      await writeFile("fixtures.json", JSON.stringify(out.doc, null, 1) + "\n");
    }
    execSync(`git add ${SECOND_STORE} ${SIDES_STORE} fixtures.json && git ${BOT_IDENTITY} commit -qm "data: live score put right by the live Test check"`);
    return pushWithRetries() ? "put the settled score on phones" : "could not publish the settled score yet";
  },
};

// Pure. The stored scores and the published list with these entries in them, or
// null when that changes nothing. An entry: { game: "IRE-ENG", state, over, row };
// `row` is a game that has dropped out of the list and goes back in.
export function settleScores(entries, { store, doc, games, now, log = console.log }) {
  const found = (entries ?? []).map((e) => ({ ...e, game: games.find((g) => `${g.home.code}-${g.away.code}` === e.game) })).filter((e) => e.game);
  const next = keepSecond(store, found.filter((e) => e.state), now);
  const bare = ({ homeScore, awayScore, status, ...rest }) => rest;
  const is = (f, { game }) => game.home.code === f.home?.code && game.away.code === f.away?.code && gameKey(f) === gameKey(game);
  const back = found.filter((e) => e.row && !doc.fixtures.some((f) => is(f, e))).map((e) => bare(e.row));
  const rows = [...doc.fixtures, ...back].map((f) => {
    const e = f.homeScore != null && found.find((x) => x.state && is(f, x));
    // The score is settled, so it replaces whatever running score is there, and a
    // full time only when the entry was made to replace that one.
    return e && (f.homeScore !== e.state.h || f.awayScore !== e.state.a || !!f.status?.live !== !!e.state.live) && (f.status?.live || e.over) ? bare(f) : f;
  }).sort((x, y) => Date.parse(x.date) - Date.parse(y.date));
  const laid = laySecondScores(rows, next, { nowMs: now, log });
  if (next === store && JSON.stringify(laid) === JSON.stringify(doc.fixtures)) return null;
  return { store: next, doc: { ...doc, fixtures: laid, updatedAt: new Date(now).toISOString() } };
}

export async function act(actions, ctx) {
  const done = [];
  for (const a of actions) {
    try {
      const what = await DO[a.kind](a, ctx);
      if (what) done.push(what);
    } catch (err) { done.push(`could not run the "${a.kind}" repair: ${err.message}`); }
  }
  return done;
}

// ---- writing it down --------------------------------------------------------------

const clock = (ms) => sydney(ms).split(", ").at(-1);
const cell = (s) => String(s).replaceAll("|", "/");

export function statusBody({ now, look, faults, log, next = null, rehearsal = false, secondLeft = null }) {
  const lines = [];
  if (rehearsal) lines.push("**Rehearsal: a replayed game. Nothing here is live and no repair is run.**", "");
  lines.push(`Last look: **${sydney(now)}** (every 5 minutes while a Test is on).`, "");
  if (look.length) {
    const third = look.some((g) => g.third);
    lines.push(`| Game | Min | The app | ESPN | Second source |${third ? " Third source |" : ""}`, `|---|---|---|---|---|${third ? "---|" : ""}`);
    for (const g of look) lines.push(`| ${cell(g.label)} | ${g.minute < 0 ? `in ${-g.minute}` : g.minute}${g.late ? " (late start)" : ""} | ${g.phone} | ${g.espn} | ${g.second} |${third ? ` ${g.third ?? "not asked"} |` : ""}`);
  } else lines.push(`No Test is on.${next ? ` Next: ${next.games.join(", ")}, from ${sydney(next.from + 20 * 60000)}.` : ""}`);
  lines.push("", faults.length ? "**Open faults**" : look.length ? "**No faults.**" : "", "");
  for (const f of faults) lines.push(`- ${f.detail}. Fans: ${f.impact}. Since ${clock(f.since)}.${f.needs === "eyes" ? " **Needs a person or Claude to settle.**" : ""} \`${f.id}\``);
  if (log.length) lines.push("", "**What happened**", "", ...log.slice(-40).map((l) => `- ${clock(l.t)} ${l.text}`));
  lines.push("", "_Written by scripts/live-check-run.mjs. The rules are in CLAUDE.md, \"While a Test is on\"._", "",
    "```json", JSON.stringify({ at: new Date(now).toISOString(), games: look, faults: faults.map(({ id, since, needs }) => ({ id, since: new Date(since).toISOString(), needs })), secondLeft }), "```");
  return lines.join("\n");
}

export function pageBody(paging) {
  return [
    `@${ALERT_OWNER}`, "", "Something fans can see is wrong while a Test is on, and the automatic repairs have not cleared it.", "",
    ...paging.map((f) => `- ${f.detail}. Fans: ${f.impact}. Since ${sydney(f.since)}.`),
    "", `The live view is in the "${STATUS_TITLE}" issue. This closes by itself when it clears.`,
    `<!-- faults: ${paging.map((f) => f.id).sort().join(",")} -->`,
  ].join("\n");
}

// What to do with the page issue: a new fault opens it or adds one comment, a
// lasting one is silent, none closes it.
export function pageAction(existing, paging) {
  if (!paging.length) return existing ? "close" : "none";
  if (!existing) return "open";
  const before = new Set((/<!-- faults: (.*?) -->/.exec(existing.body ?? "")?.[1] ?? "").split(","));
  return paging.some((f) => !before.has(f.id)) ? "comment" : "none";
}

export function makeReport({ gh, title = STATUS_TITLE, page = true, log = console.log }) {
  let status = null, alert;
  return async function report(body, paging) {
    try {
      status ??= await gh.findIssue(title);
      if (!status) status = await gh.call("POST", "issues", { title, body });
      else await gh.call("PATCH", `issues/${status.number}`, { body, state: "open" });
    } catch (err) { log(`status issue: ${err.message}`); }
    if (!page) return;
    try {
      if (alert === undefined) alert = await gh.findIssue(PAGE_TITLE, "open");
      const act = pageAction(alert, paging);
      if (act === "open") alert = await gh.call("POST", "issues", { title: PAGE_TITLE, body: pageBody(paging), assignees: [ALERT_OWNER] });
      if (act === "comment") {
        const text = pageBody(paging);
        await gh.call("POST", `issues/${alert.number}/comments`, { body: text });
        await gh.call("PATCH", `issues/${alert.number}`, { body: text });
        alert.body = text;
      }
      if (act === "close") { await gh.call("PATCH", `issues/${alert.number}`, { state: "closed" }); alert = null; }
    } catch (err) { log(`page issue: ${err.message}`); }
  };
}

// ---- the loop ---------------------------------------------------------------------

// One look: see, judge, repair, write down. Returns what the next look needs.
export async function pass({ now, look, act: doIt, report, state, referee = null, rehearsal = false, log = console.log }) {
  const world = await look(now, state.mem);
  const judge = () => evaluate(world, state.mem, {
    codeById: API_SPORTS_CODE_BY_ID, schedule: world.schedule ?? null,
    swapped: (g) => isSwapped(g.home.code, g.away.code, g.date),
  });
  let seen = judge();
  // A fault two sources can't settle: ask the third, and judge the same look again.
  const open = seen.faults.filter((f) => f.ask && f.game);
  if (open.length && referee) {
    const byKey = (g) => open.some((f) => f.game === `${g.home.code}-${g.away.code}`);
    world.third = await referee(now, gamesOn(seen.mem.known, now).filter(byKey));
    if (world.third) seen = judge();
  }
  const { games, faults, mem } = seen;
  const before = new Set(state.open ?? []);
  const note = (text) => { if (state.log.at(-1)?.text === text) return; state.log.push({ t: now, text }); log(`${sydney(now)}  ${text}`); };
  for (const g of games) log(`${sydney(now)}  ${g.label} ${g.minute}': app ${g.phone} | ESPN ${g.espn} | second ${g.second}`);
  for (const f of faults) if (!before.has(f.id)) note(`FAULT ${f.detail}`);
  for (const id of before) if (!faults.some((f) => f.id === id)) note(`cleared: ${id.replace(":", " ")}`);
  const actions = planHeals(faults, world, mem);
  for (const what of await doIt(actions, { world, games: mem.known })) note(what);
  const next = { mem, open: faults.map((f) => f.id), log: state.log, on: games.length > 0, faults, actions, run: state.run };
  next.record = recordLook(state.record ?? {}, { games, faults, mem }, world, { sides: Object.fromEntries((mem.known ?? []).map((g) => [`${g.home.code}-${g.away.code}`, g.date])) });
  // Faults fans could see for a quarter of an hour, for the bug record.
  next.seen = { ...(state.seen ?? {}) };
  for (const f of pageable(faults, now)) next.seen[f.id] = { key: `live ${f.id}`, saw: `During a game: ${f.detail}.`, area: "scores", since: f.since, check: "Live Test check" };
  for (const id of Object.keys(next.seen)) if (!faults.some((f) => f.id === id)) next.seen[id].cleared ??= now;
  // A run that finds no Test on leaves the last game's record where it is.
  if (!next.on && !state.on && !state.force) return next;
  const all = world.phone.fixtures?.fixtures ?? world.main?.fixtures?.fixtures ?? [];
  await report(
    statusBody({ now, look: games, faults, log: state.log, next: matchBlocks(all, { from: now })[0], rehearsal, secondLeft: world.secondLeft }),
    pageable(faults, now),
  );
  return next;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each game's row, written when it changes in a way that matters (a worse
// minute, a result), and the faults for the bug record. Neither may ever cost a look.
export async function keep(gh, state, saved, { log = console.log } = {}) {
  const rows = Object.entries(state.record ?? {}), mark = JSON.stringify([rows.map(([k, r]) => [k, r.behind, r.wrongSide, r.finalLate, r.faults, state.on ? 0 : r.looks]), state.seen]);
  if (!rows.length || mark === saved) return mark;
  try {
    const all = (await readLog(gh, "games.json")) ?? {};
    for (const [k, r] of rows) {
      // A long day is watched by several runs: each keeps its own part, and the
      // game's figures are made from all of them.
      const id = `${String(r.date).slice(0, 10)} ${k}`, { label, date, ...part } = r;
      const parts = { ...(all[id]?.parts ?? {}), [state.run ?? "local"]: { ...part, last: new Date(r.last).toISOString() } }, each = Object.values(parts);
      all[id] = {
        label, date, final: each.map((x) => x.final).filter(Boolean).at(-1) ?? null, looks: each.reduce((n, x) => n + x.looks, 0),
        behind: Math.max(...each.map((x) => x.behind)), wrongSide: each.reduce((n, x) => n + x.wrongSide, 0),
        finalLate: each.map((x) => x.finalLate).find((x) => x != null) ?? null, faults: [...new Set(each.flatMap((x) => x.faults))], parts,
      };
    }
    const seen = Object.values(state.seen ?? {}), old = seen.length ? (await readLog(gh, "faults.json")) ?? [] : [], newer = addFaults(old, seen);
    await writeLog(gh, { "games.json": all, ...(newer === old ? {} : { "faults.json": newer }) }, `Live Test check: ${rows.map(([k]) => k).join(", ")}`);
    return mark;
  } catch (err) { log(`record: ${err.message}`); return saved; }
}

async function live({ once }) {
  const gh = github();
  // One at a time. The Worker starts this every 15 minutes while a Test is on;
  // all but the first find this one running and stop.
  const me = Number(process.env.GITHUB_RUN_ID);
  const others = (await gh.runs("live-check.yml", "in_progress").catch(() => []))
    .filter((r) => r.head_branch === "main" && r.id !== me && r.id < me && Date.now() - Date.parse(r.created_at) < RUN_MAX_MS - 2 * PASS_MS);
  if (others.length && !once) return console.log(`Run ${others[0].id} is already on watch.`);
  const started = Date.now();
  const look = makeLook({ gh }), report = makeReport({ gh }), referee = makeReferee();
  let state = { mem: {}, open: [], log: [], force: once, run: process.env.GITHUB_RUN_ID }, failed = 0, saved = "";
  while (true) {
    const t = Date.now();
    // Main moves under a long run: read the newest files, and publish on top.
    try { execSync("git fetch -q origin main && git reset -q --hard origin/main", { stdio: "pipe" }); } catch (err) { console.log(`git: ${err.message.split("\n")[0]}`); }
    try {
      state = await pass({ now: t, look, report, state, referee, act: (a, ctx) => act(a, { gh, ...ctx }) });
      failed = 0;
    } catch (err) {
      console.log(`::warning::look failed: ${err.stack}`);
      // What earlier looks remembered may be what trips it: start clean, and keep
      // only which games are on.
      if (++failed >= 2) state = { ...state, mem: { known: state.mem.known } };
    }
    if (!failed) saved = await keep(gh, state, saved);
    if (once || failed > 5 || (!failed && !state.on)) break;
    if (Date.now() - started > RUN_MAX_MS) { await gh.dispatch("live-check.yml").catch((e) => console.log(e.message)); break; }
    await sleep(Math.max(15000, PASS_MS - (Date.now() - t)));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
  if (arg("--replay")) {
    const { rehearse } = await import("./live-check-replay.mjs");
    const issue = process.argv.includes("--issue");
    const gh = issue ? github() : null, title = `${STATUS_TITLE} (rehearsal)`;
    await rehearse(arg("--replay"), {
      pass, everyMs: Number(arg("--every") ?? 0) * 1000,
      report: issue ? makeReport({ gh, title, page: false }) : undefined,
    });
    if (issue) await gh.findIssue(title).then((i) => i && gh.call("PATCH", `issues/${i.number}`, { state: "closed" }));
  } else if (arg("--at")) {
    const now = Date.parse(arg("--at"));
    let body = "";
    const state = await pass({
      now, look: makeLook({ gh: github() }), referee: makeReferee(), report: async (b) => { body = b; }, state: { mem: {}, open: [], log: [] },
      act: async (actions) => actions.map((a) => `(not run) ${a.kind}`),
    });
    console.log(body);
    if (!state.on) { console.log("No Test is on at that minute."); process.exit(1); }
  } else if (process.argv.includes("--try-repairs")) {
    const said = await act([{ kind: "pages", for: [] }, { kind: "refresh", for: [] }], { gh: github() });
    console.log(said.join("\n"));
    if (said.some((x) => x.startsWith("could not"))) process.exit(1);
  } else await live({ once: process.argv.includes("--once") });
}
