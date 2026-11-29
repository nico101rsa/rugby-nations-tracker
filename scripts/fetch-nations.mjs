// Fetches Nations Championship data from api-sports.io and writes a static
// public/nations.json that the React app reads. The API key stays here
// (server/build side) and is NEVER shipped to the browser.
//
// Usage:
//   RUGBY_API_KEY=xxxx node scripts/fetch-nations.mjs 2026-07-01 2026-07-15
//   (start end dates optional; defaults to a window around today, AEST)
//
// Re-runnable: raw games are merged into scripts/.cache-games.json so repeated
// runs (e.g. to backfill the November window) accumulate rather than overwrite.

import { writeFile, readFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mergeStaticFixtures, loadPublishedFixtures, API_SPORTS_CODE_BY_ID } from "./static-fixtures.mjs";
import { standInGames, loadFinalsStore } from "./espn-finals.mjs";
import { applyKickoffOverrides, keyOf, KICKOFF_OVERRIDES } from "./kickoff-overrides.mjs";
import { applyNationsScoreOverrides, SCORE_OVERRIDES, allScoreOverrides } from "./score-overrides.mjs";
import { scrapeTries } from "./scrape-tries.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const KEY = process.env.RUGBY_API_KEY;
const BASE = "https://v1.rugby.api-sports.io";
const LEAGUE_ID = 145; // Nations Championship
const SEASON = 2026;

if (!KEY) {
  console.warn("No RUGBY_API_KEY set — skipping the API fetch and rebuilding from the cached games + static fixture list.");
}

const CACHE = join(__dirname, ".cache-games.json");
const OUT = join(ROOT, "public", "nations.json");

// ---- date helpers (AEST) ----
function aestDateStr(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}
// The api-sports data is UTC (payloads carry timezone:"UTC"), so refresh
// queries use UTC calendar dates.
function utcDateStr(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}
function datesForWindow(startStr, endStr) {
  const out = [];
  const start = new Date(`${startStr}T00:00:00Z`);
  const end = new Date(`${endStr}T00:00:00Z`);
  for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
    out.push(utcDateStr(new Date(t)));
  }
  return out;
}

async function apiGames(date) {
  const r = await fetch(`${BASE}/games?date=${date}`, {
    headers: { "x-apisports-key": KEY },
  });
  const rem = r.headers.get("x-ratelimit-requests-remaining");
  const j = await r.json();
  if (j.errors && !Array.isArray(j.errors) && Object.keys(j.errors).length) {
    throw new Error(`${date}: ${Object.values(j.errors).join(" ")}`);
  }
  return { games: j.response || [], remaining: rem };
}

// Decode the handful of HTML entities Google News RSS emits.
const decodeEntities = (s) =>
  s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');

// ---- news via Google News RSS (public, no key). Parsed with light regex. ----
async function fetchNews() {
  const q = encodeURIComponent('"Nations Championship" rugby');
  const url = `https://news.google.com/rss/search?q=${q}&hl=en-AU&gl=AU&ceid=AU:en`;
  try {
    const r = await fetch(url);
    const xml = await r.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 15);
    const pick = (block, tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
      if (!m) return "";
      return m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    };
    const parsed = items.map((it) => {
      const b = it[1];
      const rawTitle = pick(b, "title");
      // Google News titles are "Headline - Source"
      const source = pick(b, "source") || (rawTitle.includes(" - ") ? rawTitle.split(" - ").pop() : "");
      const title = source && rawTitle.endsWith(` - ${source}`)
        ? rawTitle.slice(0, -(source.length + 3))
        : rawTitle;
      return {
        title: decodeEntities(title),
        link: pick(b, "link"),
        source: decodeEntities(source),
        published: pick(b, "pubDate"),
      };
    });
    // Newest-first — Google News returns items in relevance order, not date.
    const ts = (n) => { const t = Date.parse(n.published); return Number.isNaN(t) ? -Infinity : t; };
    return parsed.sort((a, b) => ts(b) - ts(a));
  } catch (e) {
    console.warn("news fetch failed:", e.message);
    return [];
  }
}

// ---- log computation from finished results ----
// Official rules: win 4, draw 2, loss 0; +1 bonus for scoring 4+ tries (win
// or lose); +1 bonus for losing by 7 or fewer. Try counts are scraped from
// ESPN (the api-sports plan doesn't expose them) — see scrape-tries.mjs.
// Tiebreak: table points, then wins, then points difference.
export function computeLog(finished, matchTries) {
  const t = {};
  const row = (team) =>
    (t[team.id] ??= {
      id: team.id, team: team.name, logo: team.logo,
      P: 0, W: 0, D: 0, L: 0, PF: 0, PA: 0, PD: 0, TF: 0, TA: 0, BP: 0, Pts: 0,
    });
  for (const g of finished) {
    const hs = g.scores?.home, as = g.scores?.away;
    if (hs == null || as == null) continue;
    const h = row(g.teams.home), a = row(g.teams.away);
    h.P++; a.P++;
    h.PF += hs; h.PA += as; a.PF += as; a.PA += hs;
    if (hs > as) { h.W++; a.L++; h.Pts += 4; }
    else if (as > hs) { a.W++; h.L++; a.Pts += 4; }
    else { h.D++; a.D++; h.Pts += 2; a.Pts += 2; }
    // losing bonus: beaten by 7 or fewer
    const margin = Math.abs(hs - as);
    if (margin > 0 && margin <= 7) {
      const loser = hs > as ? a : h;
      loser.BP++; loser.Pts++;
    }
    // try bonus: 4+ tries, win or lose
    const tries = matchTries[g.id];
    if (tries) {
      h.TF += tries.home; h.TA += tries.away;
      a.TF += tries.away; a.TA += tries.home;
      if (tries.home >= 4) { h.BP++; h.Pts++; }
      if (tries.away >= 4) { a.BP++; a.Pts++; }
    }
  }
  return Object.values(t)
    .map((r) => ({ ...r, PD: r.PF - r.PA }))
    .sort((x, y) => y.Pts - x.Pts || y.W - x.W || y.PD - x.PD || y.PF - x.PF)
    .map((r, i) => ({ rank: i + 1, ...r }));
}

// ---- pool stage: which finished games the log may count ----
// The Nations Championship log is a POOL table. Each side plays every
// opposing-conference side exactly once in weeks 1-6 (36 North-v-South
// pairings), then finals weekend (27-29 Nov 2026, Twickenham) pairs the
// conferences place for place: 1st v 1st down to 6th v 6th. Every finals game
// is therefore a REPEAT of a pool pairing, and api-sports files it under the
// same league 145 — so without this filter the first final (the 11th-place
// game, Fri 27 Nov 16:40 UTC = Sat 28 Nov 03:40 Sydney time) would put a 7th
// game on two rows of the table every phone reads, and the final would hand
// its winner 4 more points in a table that has already finished.
//
// Rules, over the date-sorted input:
//   - a numeric week outside 1..6 is not pool stage;
//   - a non-numeric week that names a final or play-off ("Final", "Finals",
//     "3rd Place Final", "Play-off") is not pool stage, even with no pool
//     twin in the cache to repeat (a game api-sports never recorded);
//   - anything else (week "1".."6", or a missing/unrecognised label) counts
//     only as the FIRST meeting of its unordered pair; a later meeting of the
//     same two sides is excluded as a repeat.
// Accepts the raw api-sports shape (teams.home.id) and the slim nations.json
// shape (home.id). Returns { kept, excluded: [{ id, reason }] }; on a season
// with no finals, kept is the input unchanged.
const FINALS_WEEK = /final|play-?off|place|semi|quarter|knock/i;
export function poolStageGames(finished) {
  const kept = [];
  const excluded = [];
  const met = new Set();
  for (const g of finished) {
    const week = g.week == null ? "" : String(g.week).trim();
    const n = week === "" ? NaN : Number(week);
    if (Number.isFinite(n) && (n < 1 || n > 6)) {
      excluded.push({ id: g.id, reason: `week ${week} is outside the pool stage (1-6)` });
      continue;
    }
    if (!Number.isFinite(n) && FINALS_WEEK.test(week)) {
      excluded.push({ id: g.id, reason: `week "${week}" is a finals-weekend game` });
      continue;
    }
    const h = g.teams?.home?.id ?? g.home?.id;
    const a = g.teams?.away?.id ?? g.away?.id;
    const pair = [h, a].map(String).sort().join("-");
    if (met.has(pair)) {
      excluded.push({ id: g.id, reason: `repeat pairing ${pair} (first meeting already counted)` });
      continue;
    }
    met.add(pair);
    kept.push(g);
  }
  return { kept, excluded };
}

// How many finished games the log has counted WITHOUT their try counts, so
// without any 4+ try bonus they earned. computeLog scores a game the moment
// api-sports calls it final, but the try bonus waits for scrapeTries, which
// skips a game until ESPN marks it completed with scoring details, never
// matches one whose kickoff minute or home-team name differs between the two
// vendors, and keeps the cached counts when ESPN errors. Each of those leaves
// the table a point short somewhere while P/W/D/L and Pts = 4W + 2D + BP all
// still add up — so nothing downstream can see it unless we say so.
//
// Published as nations.json `triesPending`. The app's "what they need" line
// (rugby-nations-tracker-app src/scenarios.js) sits on 1-point boundaries and
// shows nothing unless this is exactly 0. Same skip rule as computeLog: a
// game without both scores isn't in the log at all, so it isn't pending.
export function countTriesPending(finished, matchTries) {
  return finished.filter(
    (g) => g.scores?.home != null && g.scores?.away != null && !matchTries[g.id],
  ).length;
}

const LIVE = new Set(["1H", "2H", "HT", "ET", "BT", "PT", "SH", "LIVE"]);
const isLive = (g) => LIVE.has((g.status?.short || "").toUpperCase());
const isFinished = (g) => /finish/i.test(g.status?.long || "") || (g.status?.short || "") === "FT";
const isUpcoming = (g) => /not started/i.test(g.status?.long || "") || (g.status?.short || "") === "NS";

// Kickoff display is formatted client-side from `date` in the device timezone.
const slim = (g) => ({
  id: g.id, date: g.date, week: g.week,
  // `via` marks a score ESPN wrote (a stand-in's kept final, espn-finals.mjs):
  // the overlay may still correct such a row, never one api-sports called.
  status: { short: g.status?.short, long: g.status?.long, live: isLive(g), ...(g.status?.via ? { via: g.status.via } : {}) },
  home: { id: g.teams.home.id, name: g.teams.home.name, logo: g.teams.home.logo, score: g.scores?.home ?? null },
  away: { id: g.teams.away.id, name: g.teams.away.name, logo: g.teams.away.logo, score: g.scores?.away ?? null },
});

// Raw cached api-sports games -> the two published arrays, with the kickoff
// corrections (kickoff-overrides.mjs) laid over the SLIM rows only. The raw
// games — the cache, `finished`, computeLog and scrapeTries — keep the
// vendor's times: scrapeTries matches ESPN by kickoff minute
// (scrape-tries.mjs), so a corrected time there would lose the try count.
// A moved row re-sorts; the arrays are otherwise exactly what they were.
// A finished row a vendor scored the wrong way round takes the hand-confirmed
// score (score-overrides.mjs) here too, on the published row only: the pool
// table never counts a finals-weekend game, and a pool game the vendor
// mirrored would need the table's input fixed as well.
export function slimGames(all, { table = KICKOFF_OVERRIDES, scores = allScoreOverrides(), log = console.log } = {}) {
  const keyFn = keyOf.nations(API_SPORTS_CODE_BY_ID);
  const corrected = (rows) => {
    const out = applyKickoffOverrides(rows, keyFn, table, { log });
    return out === rows ? rows : out.sort((a, b) => new Date(a.date) - new Date(b.date));
  };
  return {
    results: applyNationsScoreOverrides(corrected(all.filter((g) => isFinished(g) || isLive(g)).map(slim)), { table: scores, log }),
    fixtures: corrected(mergeStaticFixtures(all.filter(isUpcoming).map(slim), all)),
  };
}

export async function refresh({ dates }) {
  // load cache
  let cache = {};
  try { cache = JSON.parse(await readFile(CACHE, "utf8")); } catch { /* first run */ }

  let remaining = null;
  for (const date of KEY ? dates : []) {
    try {
      const { games, remaining: rem } = await apiGames(date);
      if (rem != null) remaining = rem;
      const nations = games.filter((g) => (g.league?.id === LEAGUE_ID));
      for (const g of nations) cache[g.id] = g; // merge by id
      console.log(`${date}: ${nations.length} Nations games (rate left: ${rem})`);
    } catch (e) {
      console.warn(e.message);
    }
  }

  await writeFile(CACHE, JSON.stringify(cache, null, 0));

  // A game ESPN lists and api-sports has not (finals weekend, whose dates
  // the free plan opens only the day before) stands in until api-sports'
  // own record arrives: espn-finals.mjs. Never written to the cache.
  const cached = Object.values(cache);
  const standIns = standInGames(cached, loadPublishedFixtures(), loadFinalsStore());
  if (standIns.length) {
    console.log(`[espn-finals] standing in for ${standIns.length} game(s) api-sports has not listed: ${standIns.map((g) => `${g.teams.home.name} v ${g.teams.away.name} (${g.status.short})`).join(", ")}`);
  }
  const all = [...cached, ...standIns].sort((a, b) => new Date(a.date) - new Date(b.date));
  // slimGames lays the kickoff corrections over the published rows only;
  // the raw games below (pool filter, try scrape, log) keep vendor times.
  const { results, fixtures } = slimGames(all);
  // Pool stage only: the log, its try scrape and triesPending all see the
  // same games, so a finals-weekend result can neither add a 7th game to the
  // table nor hold triesPending above 0. `results` above still lists every
  // finished game, finals included — only the table is filtered.
  const { kept: finished, excluded } = poolStageGames(all.filter(isFinished));
  for (const x of excluded) console.log(`[log] not counted in the pool table: game ${x.id} — ${x.reason}`);
  const matchTries = await scrapeTries(finished);
  const log = computeLog(finished, matchTries);
  const news = await fetchNews();

  const out = {
    competition: {
      id: LEAGUE_ID, name: "Nations Championship", season: SEASON,
      logo: `https://media.api-sports.io/rugby/leagues/${LEAGUE_ID}.png`,
    },
    updatedAt: new Date().toISOString(),
    counts: { fixtures: fixtures.length, results: results.length, teams: log.length, news: news.length },
    fixtures, results, log, news,
    triesPending: countTriesPending(finished, matchTries),
  };

  // The daily digest workflow writes `digests` into nations.json; this full
  // rebuild would silently wipe it, so carry it forward from the existing file.
  let prev = null;
  try { prev = JSON.parse(await readFile(OUT, "utf8")); } catch { /* no existing file */ }
  const preserved = preserveDigests(out, prev);

  // Guard: never clobber real published data with an empty rebuild. This
  // happens when the games cache (scripts/.cache-games.json, gitignored) is
  // missing — e.g. running in a fresh worktree without RUGBY_API_KEY. Without
  // this check, results + log silently get wiped to zero. News still refreshes.
  if (results.length === 0 && log.length === 0) {
    if (prev && ((prev.results?.length ?? 0) > 0 || (prev.log?.length ?? 0) > 0)) {
      console.error(
        `\nRefusing to overwrite ${OUT}: rebuild produced 0 results and 0 log rows,\n` +
        `but the existing file has ${prev.results?.length ?? 0} results / ${prev.log?.length ?? 0} log rows.\n` +
        `The games cache (${CACHE}) is likely missing or empty. Populate it (set\n` +
        `RUGBY_API_KEY, or copy the cache from a tree that has it) and re-run.`
      );
      process.exit(1);
    }
  }

  await mkdir(join(ROOT, "public"), { recursive: true });
  await writeFile(OUT, JSON.stringify(preserved, null, 2));
  console.log(`\nWrote ${OUT}`);
  console.log(preserved.counts, `| rate remaining: ${remaining}`);
  return { remaining, counts: preserved.counts };
}

// Pure: carry the digest-generator's `digests` block through a full rebuild.
export function preserveDigests(next, prev) {
  return prev && prev.digests ? { ...next, digests: prev.digests } : next;
}

// Merge freshly-scraped headlines into an existing nations.json object. Pure so
// it can be unit-tested. Returns the updated object, or null when the scrape
// came back empty (an RSS hiccup) — callers must NOT write in that case, so a
// transient failure never wipes good headlines off the live feed.
export function applyNews(existing, news, now = new Date()) {
  if (!existing || !Array.isArray(news) || news.length === 0) return null;
  return {
    ...existing,
    updatedAt: now.toISOString(),
    counts: { ...(existing.counts || {}), news: news.length },
    news,
  };
}

// News comes from a free, keyless Google News RSS scrape, so it doesn't need the
// rate-limited api-sports budget and shouldn't be gated behind LIVE/SWEEP runs.
// This refreshes ONLY the news field of the existing nations.json every tick,
// preserving the fixtures/results/log the last full refresh() computed.
export async function refreshNewsOnly() {
  let existing;
  try {
    existing = JSON.parse(await readFile(OUT, "utf8"));
  } catch {
    console.warn("refreshNewsOnly: no existing nations.json — skipping");
    return { skipped: "no-file" };
  }
  // A hand-confirmed score (score-overrides.mjs) goes on here too: a day
  // whose api-sports quota is spent publishes only through this path, and on
  // Sat 28 Nov 2026 a burst that predated the table put Italy v Fiji back
  // the wrong way round with nothing to correct it for hours.
  const results = applyNationsScoreOverrides(existing.results ?? []);
  const fixed = results === (existing.results ?? []) ? existing : { ...existing, results };
  const news = await fetchNews();
  const out = applyNews(fixed, news);
  if (!out) {
    if (fixed !== existing) await writeFile(OUT, JSON.stringify(fixed, null, 2));
    console.warn("refreshNewsOnly: news scrape empty — keeping existing headlines");
    return { skipped: "empty" };
  }
  await writeFile(OUT, JSON.stringify(out, null, 2));
  console.log(`refreshNewsOnly: wrote ${news.length} headlines`);
  return { news: news.length };
}

export { utcDateStr, datesForWindow };

// CLI: `node scripts/fetch-nations.mjs [startUTC] [endUTC]` for manual/backfill
// runs. Defaults to a today..+2 UTC window (api-sports only exposes ~3 days).
// pathToFileURL (not `file://${argv[1]}`) so the guard also matches when the
// script path contains spaces or other characters URLs percent-encode.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const start = process.argv[2] || utcDateStr();
  const end = process.argv[3] || utcDateStr(new Date(Date.now() + 2 * 86400000));
  refresh({ dates: datesForWindow(start, end) })
    .then((r) => console.log(r.counts, `| rate remaining: ${r.remaining}`))
    .catch((e) => { console.error(e); process.exit(1); });
}
