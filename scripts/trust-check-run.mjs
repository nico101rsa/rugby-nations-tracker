// The trust check, running (trust-check.yml, once an hour). The rules are in
// trust-check.mjs; CLAUDE.md, "The trust standard", says who does what.
//
//   node scripts/trust-check-run.mjs                 a real look: repairs, record, issue
//   node scripts/trust-check-run.mjs --dry           the same look; prints it and changes nothing
//   node scripts/trust-check-run.mjs --plant <name>  spoils one file first, to prove the look sees it (dry)
//
// What it leaves behind: trust.json on the `trust-log` branch (trust-log.mjs),
// a row in faults.json there for a fault fans could see, and one issue, "App
// trust check", open only while something needs Claude.

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { FEEDS } from "./feed-contract.mjs";
import { trustProblems, tally, plan, needsClaude, ACK_FILE } from "./trust-check.mjs";
import { espnStates } from "./live-check.mjs";
import { github, espnCode } from "./live-check-run.mjs";
import { leagueOf } from "./fetch-espn-fixtures.mjs";
import { fetchWikiGames } from "./wiki-fixtures.mjs";
import { readLog, writeLog } from "./trust-log.mjs";
import { addFaults } from "./faults.mjs";
import { sydney } from "./watchdog.mjs";

const SITE = "https://nico101rsa.github.io/rugby-nations-tracker";
const FANS = "https://rugby-tracker-fans.4jc94jpbb7.workers.dev/health";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/rugby";
export const TITLE = "App trust check";
const DAY = 86400000, KEEP_DAYS = 400;
const day = (t) => new Date(t).toISOString().slice(0, 10);

async function get(url, { tries = 3 } = {}) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) { if (i >= tries) throw err; await new Promise((r) => setTimeout(r, 3000 * i)); }
  }
}

export const PLANTS = {
  stale: (f, now) => { f["nations.json"].updatedAt = new Date(now - 5 * 3600000).toISOString(); },
  broken: (f) => { f["fixtures.json"].fixtures.length = 12; },
  gone: (f) => { f["standings.json"] = null; },
  kickoff: (f) => { const g = f["fixtures.json"].fixtures.find((x) => x.id === "seed-6n2027-ire-eng"); g.date = new Date(Date.parse(g.date) + 3600000).toISOString(); },
  missing: (f) => { f["fixtures.json"].fixtures = f["fixtures.json"].fixtures.filter((x) => x.id !== "seed-6n2027-fra-wal"); },
  final: (f) => { const g = f["nations.json"].results.at(-1); [g.home.score, g.away.score] = [g.away.score, g.home.score]; },
};

export async function look(now, { log = console.log, plant = null } = {}) {
  const phone = {}, errors = {}, main = {};
  await Promise.all(FEEDS.map(async (n) => {
    try { phone[n] = await get(`${SITE}/${n}`); } catch (err) { phone[n] = null; errors[n] = err.message; }
    main[n] = await readFile(n, "utf8").then(JSON.parse).catch(() => null);
  }));
  if (plant) PLANTS[plant](phone, now);
  const world = { now, phone, main, errors, espn: null, wiki: null, fans: null, acks: await readFile(ACK_FILE, "utf8").then(JSON.parse).catch(() => ({})) };

  const near = (phone["fixtures.json"] ?? main["fixtures.json"])?.fixtures?.filter((f) => Math.abs(Date.parse(f.date) - now) < 60 * DAY) ?? [];
  const leagues = new Set(near.map((g) => leagueOf(g, main["competitions.json"])).filter(Boolean));
  const years = [...new Set([now - 30 * DAY, now + 60 * DAY].map((t) => new Date(t).getUTCFullYear()))];
  await Promise.all([
    ...[...leagues].flatMap((l) => years.map(async (y) => {
      try { (world.espn ??= []).push(...espnStates(await get(`${ESPN}/${l}/scoreboard?dates=${y}`), espnCode)); } catch (err) { log(`ESPN ${l} ${y}: ${err.message}`); }
    })),
    (async () => { try { world.wiki = await fetchWikiGames([...new Set([...years, new Date(now).getUTCFullYear(), new Date(now + 200 * DAY).getUTCFullYear()])]); } catch (err) { log(`Wikipedia: ${err.message}`); } })(),
    (async () => { try { const h = await get(FANS); world.fans = { ok: h?.ok === true, detail: h?.error }; } catch (err) { world.fans = { ok: false, detail: err.message }; } })(),
  ]);
  return world;
}

const HEALS = {
  pages: ["published the app's files again", (gh) => gh.call("POST", "pages/builds")],
  refresh: ["started a score refresh", (gh) => gh.dispatch("refresh-data.yml", { source: "trust-check" })],
  fixtures: ["rebuilt the list of games", (gh) => gh.dispatch("fixtures-rebuild.yml")],
  rankings: ["fetched the rankings again", (gh) => gh.dispatch("rankings.yml")],
  fans: ["deployed the fan counter again", (gh) => gh.dispatch("deploy-fans-worker.yml")],
};
const AREA = (p) => (/^score|^no-result/.test(p.id) ? "scores" : /fixtures|time|day|missing|ready|home/.test(p.id) ? "fixtures" : /standings/.test(p.id) ? "tables" : /team-events/.test(p.id) ? "team-pages" : /ranking|stats/.test(p.id) ? "stats" : /storylines/.test(p.id) ? "news" : "app");

export function issueBody(rows, now) {
  return [
    `Last look: **${sydney(now)}** (every hour, from what a phone downloads).`, "",
    ...rows.map((p) => `- ${p.claude ? "**For Claude:** " : ""}${p.title} (${p.detail}). ${p.seen ? "Fans can see it." : "Not visible to fans yet."} Since ${sydney(p.since)}.${p.tries ? ` Repairs tried: ${p.tries}.` : ""} \`${p.id}\``), "",
    "A difference with Wikipedia or ESPN is settled from the union's or the competition's own page. If the app is right, say why in `scripts/trust-acks.json` under the id. This text is replaced on every look and the issue closes by itself.",
  ].join("\n");
}

async function main() {
  const now = Date.now(), plant = process.argv.includes("--plant") ? process.argv[process.argv.indexOf("--plant") + 1] : null;
  const dry = plant || process.argv.includes("--dry");
  const world = await look(now, { plant });
  const problems = trustProblems(world);
  console.log(`looked at ${FEEDS.length} files, ESPN ${world.espn?.length ?? "no answer"} games, Wikipedia ${world.wiki?.length ?? "no answer"} games, fan counter ${world.fans?.ok ? "up" : "down"}: ${problems.length} problem(s)`);
  for (const p of problems) console.log(`${p.goal}${p.seen ? "" : " (not visible)"}: ${p.title} | ${p.detail} | ${p.id}${p.heal ? ` | repair: ${p.heal}` : ""}`);
  if (dry) { if (plant && !problems.length) process.exit(1); return; }

  const gh = github(), was = (await readLog(gh, "trust.json").catch((err) => { console.log(`::warning::record unread: ${err.message}`); return null; })) ?? {};
  const next = plan(problems, { problems: was.memory ?? {} }, now);
  const did = [];
  for (const h of next.heals) { try { await HEALS[h][1](gh); did.push(HEALS[h][0]); } catch (err) { did.push(`could not: ${h} (${err.message.slice(0, 100)})`); } }
  if (did.length) console.log(did.join("\n"));
  const rows = problems.map((p) => { const m = next.problems[p.id]; return { id: p.id, goal: p.goal, seen: p.seen, title: p.title, detail: p.detail, since: m.since, tries: m.tries, claude: needsClaude(p, m, now) }; });
  const since = was.at ? (now - Date.parse(was.at)) / 3600000 : 1;
  const days = Object.fromEntries(Object.entries(tally(was.days ?? {}, day(now), rows, since)).slice(-KEEP_DAYS));
  const history = [...(was.history ?? []), ...next.cleared.map((id) => ({ id, since: was.memory[id].since, cleared: now, title: was.problems?.find((p) => p.id === id)?.title }))].slice(-60);
  // Fans could see it for an hour or more: the bug record picks it up from here.
  const faults = [
    ...rows.filter((r) => r.seen && now - r.since >= 50 * 60000).map((r) => ({ key: r.id, saw: `${r.title[0].toUpperCase()}${r.title.slice(1)} (${r.detail}).`, area: AREA(r), since: r.since, check: "App trust check" })),
    ...next.cleared.map((id) => ({ key: id, area: "app", since: was.memory[id].since, cleared: now })),
  ];
  const old = (await readLog(gh, "faults.json").catch(() => null)) ?? [], newer = addFaults(old, faults);
  await writeLog(gh, { "trust.json": { at: new Date(now).toISOString(), claude: rows.some((r) => r.claude), problems: rows, did, sources: { espn: world.espn?.length ?? null, wikipedia: world.wiki?.length ?? null }, days, history, memory: next.problems }, ...(newer === old ? {} : { "faults.json": newer }) }, `Trust look ${sydney(now)}: ${rows.length || "no"} problem(s)`);

  const issue = await gh.findIssue(TITLE), mine = rows.filter((r) => r.claude);
  if (mine.length) {
    const body = issueBody(rows, now);
    if (!issue) await gh.call("POST", "issues", { title: TITLE, body }); else await gh.call("PATCH", `issues/${issue.number}`, { body, state: "open" });
  } else if (issue?.state === "open") await gh.call("PATCH", `issues/${issue.number}`, { state: "closed" });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
