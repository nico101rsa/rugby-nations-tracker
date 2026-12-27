// What a file the app downloads must look like, or it is not published.
//
// WHY. A phone writes every answer it can parse straight into its cache and
// draws from it (useNationsData.js, useStatsData.js in the app repo), and
// nothing checked a file before it went out: the only guard on nations.json was
// "not empty". A half-built file would reach every phone in minutes and stay in
// the cache after it was put right, and only an app build could stop that. So the
// line is held here.
//
// Two users:
//   1. The gate. `node scripts/feed-contract.mjs --hold` runs just before a job
//      commits (and inside both live bursts). A file that breaks its contract is
//      put back to the last published copy, and the job says so. Fans keep the
//      last good file; nothing else in the commit is held up.
//   2. The trust check (trust-check.mjs) reads the phones' own copies through the
//      same contracts every hour.
//
// A contract is what the app would trip over, no more: the fields its screens read
// without asking, and a file that has lost a large part of what it held an hour
// ago. Whether a score is RIGHT is not decided here.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const list = (v) => Array.isArray(v);
const obj = (v) => !!v && typeof v === "object" && !list(v);
const dated = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));
const num = (v) => typeof v === "number" && Number.isFinite(v);
const text = (v) => typeof v === "string" && v.length > 0;
const TWELVE = ["ENG", "SCO", "IRE", "WAL", "RSA", "AUS", "NZL", "FRA", "ARG", "FIJ", "ITA", "JPN"];

// The first few rows of `rows` that fail `ok`, as one line; null when none does.
function rowsFail(name, rows, ok) {
  const bad = rows.map((r, i) => [r, i]).filter(([r]) => !ok(r));
  return bad.length ? `${bad.length} of ${rows.length} ${name} are malformed (first: ${JSON.stringify(bad[0][0])?.slice(0, 160)})` : null;
}
// A list that has lost most of its rows since the last published copy.
const shrunk = (name, now, was, keep) =>
  was?.length >= 10 && now.length < was.length * keep ? `${name} went from ${was.length} to ${now.length}` : null;

const bothScores = (h, a) => (h == null) === (a == null) && (h == null || (num(h) && num(a) && h >= 0 && a >= 0));

export const CONTRACTS = {
  "nations.json": (d, was) => [
    list(d.results) && list(d.fixtures) ? null : "results and fixtures are not both lists",
    ...(list(d.results) && list(d.fixtures) ? [
      rowsFail("games", [...d.results, ...d.fixtures], (r) => r?.id != null && dated(r.date) && obj(r.status) && num(r.home?.id) && num(r.away?.id) && text(r.home?.name) && text(r.away?.name) && bothScores(r.home.score, r.away.score)),
      rowsFail("finished games", d.results.filter((r) => r?.status?.short === "FT"), (r) => num(r.home?.score) && num(r.away?.score)),
      shrunk("results", d.results, was?.results, 0.6),
    ] : []),
    list(d.log) && d.log.length === 12 ? rowsFail("table rows", d.log, (r) => text(r?.team) && num(r.id) && num(r.P) && num(r.Pts)) : `the table has ${d.log?.length ?? "no"} rows, not 12`,
    obj(d.digests) ? rowsFail("news editions", Object.values(d.digests), (e) => dated(e?.date) && list(e.sections) && e.sections.every((s) => text(s?.heading))) : "digests is missing",
    obj(d.digests) && obj(was?.digests) && Object.keys(d.digests).length < Object.keys(was.digests).length ? "a team's news edition is gone" : null,
  ],
  "fixtures.json": (d, was) => {
    if (!list(d.fixtures)) return ["fixtures is not a list"];
    const ids = new Set(d.fixtures.map((f) => f?.id));
    return [
      d.fixtures.length ? null : "no fixtures at all",
      rowsFail("fixtures", d.fixtures, (f) => text(f?.id) && dated(f.date) && text(f.home?.code) && text(f.away?.code) && text(f.home?.name) && text(f.away?.name) && text(f.comp?.key) && text(f.comp?.label) && bothScores(f.homeScore, f.awayScore)),
      ids.size === d.fixtures.length ? null : `${d.fixtures.length - ids.size} rows share an id`,
      shrunk("fixtures", d.fixtures, was?.fixtures, 0.6),
    ];
  },
  "team-events.json": (d, was) => [
    obj(d.teams) ? null : "teams is missing",
    ...TWELVE.map((c) => {
      const t = d.teams?.[c];
      if (!list(t?.last) || !list(t?.next)) return `${c} has no last or next list`;
      if (was?.teams?.[c]?.last?.length >= 5 && t.last.length < 5) return `${c}'s results went from ${was.teams[c].last.length} to ${t.last.length}`;
      return rowsFail(`${c}'s games`, [...t.last, ...t.next], (e) => dated(e?.date) && text(e.opponent)) ?? rowsFail(`${c}'s results`, t.last, (e) => num(e.us) && num(e.them));
    }),
  ],
  "standings.json": (d, was) => [
    list(d.competitions) ? rowsFail("tables", d.competitions, (c) => text(c?.key) && (c.groups == null || (list(c.groups) && c.groups.every((g) => list(g?.rows) && g.rows.every((r) => text(r?.code)))))) : "competitions is not a list",
    list(d.competitions) && was?.competitions?.length && !d.competitions.length ? "every table is gone" : null,
  ],
  "rankings.json": (d) => [
    ...TWELVE.map((c) => (num(d.rankings?.[c]?.rank) && num(d.rankings[c].points) ? null : `${c} has no rank`)),
    new Set(TWELVE.map((c) => d.rankings?.[c]?.rank)).size === 12 ? null : "two nations share a rank",
  ],
  "ranking-stats.json": (d) => [TWELVE.every((c) => obj(d.teams?.[c])) ? null : "a nation is missing"],
  "stats.json": (d, was) => [
    list(d.matches) && obj(d.aggregates) ? null : "matches or aggregates is missing",
    list(d.matches) ? shrunk("box scores", d.matches, was?.matches, 0.8) : null,
  ],
  "competitions.json": (d) => [
    list(d.competitions) && d.competitions.length ? rowsFail("competitions", d.competitions, (c) => text(c?.key) && text(c.label) && text(c.name)) : "no competitions at all",
    text(d.current) && list(d.competitions) && !d.competitions.some((c) => c.key === d.current) ? `the current competition (${d.current}) is not in the list` : null,
  ],
  "storylines.json": (d) => [d.schemaVersion === 1 && obj(d.stories) ? rowsFail("stories", Object.values(d.stories), (s) => text(s?.headline) && list(s.beats)) : "stories is missing or an unknown version"],
};
export const FEEDS = Object.keys(CONTRACTS);

// What is wrong with one file: [] when it may be published. `body` is its text or
// the parsed document; `was` the last published document, or null.
export function breaches(name, body, was = null) {
  let d = body;
  if (typeof body === "string") { try { d = JSON.parse(body); } catch (err) { return [`not readable as JSON (${err.message.slice(0, 80)})`]; } }
  if (!obj(d)) return ["not a JSON document"];
  try {
    return [dated(d.updatedAt) ? null : "no updatedAt stamp", ...CONTRACTS[name](d, was)].filter(Boolean);
  } catch (err) { return [`unreadable shape (${err.message.slice(0, 80)})`]; }
}

// The gate. Every changed feed is read; a broken one goes back to the published
// copy. Returns the names held. Never throws: a gate that fails must not stop a
// live score.
const git = (...args) => execFileSync("git", args, { maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }).toString();
export function holdBadFeeds({ names = FEEDS, read = (n) => readFileSync(n, "utf8"), published = (n) => JSON.parse(git("show", `HEAD:${n}`)), putBack = (n) => git("checkout", "HEAD", "--", ...[n, ...(n === "nations.json" ? ["public/nations.json"] : [])]), log = console.log } = {}) {
  const held = [];
  for (const name of names) {
    try {
      let was = null;
      try { was = published(name); } catch { /* a new file */ }
      const wrong = breaches(name, read(name), was);
      if (!wrong.length || (was && breaches(name, was).length)) continue;   // the published copy is no better: let the new one through
      if (!was) { log(`::error::[feed gate] ${name} is broken and there is no published copy to go back to: ${wrong.join("; ")}`); continue; }
      putBack(name);
      held.push(name);
      log(`::error::[feed gate] ${name} not published, phones keep the last good copy: ${wrong.join("; ")}`);
    } catch (err) { log(`::warning::[feed gate] ${name} not checked: ${err.message.split("\n")[0]}`); }
  }
  return held;
}

if (process.argv[1]?.endsWith("feed-contract.mjs")) {
  if (process.argv.includes("--hold")) {
    const held = holdBadFeeds();
    console.log(held.length ? `feed gate: held ${held.join(", ")}` : `feed gate: ${FEEDS.length} files fit their contract`);
  } else {
    for (const n of FEEDS) console.log(n, JSON.stringify(breaches(n, readFileSync(n, "utf8"))));
  }
}
