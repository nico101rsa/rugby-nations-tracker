// The refresh scheduler "brain". decideMode() is a pure function of (now,
// schedule, remaining budget) → which UTC dates to fetch. main() runs it and
// drives the fetcher. Fires every 15 min from GitHub Actions (UTC).
import { pathToFileURL } from "node:url";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { scheduleKickoffs } from "./static-fixtures.mjs";
import { refresh, refreshNewsOnly, utcDateStr, datesForWindow } from "./fetch-nations.mjs";
import { runTourProbe } from "./probe-tour.mjs";
import { holdBadFeeds } from "./feed-contract.mjs";
import { pushWithRetries, BOT_IDENTITY } from "./git-push-retry.mjs";
import { makeOverlayPass, OVERLAY_INTERVAL_MS } from "./espn-live-overlay.mjs";
import { syncProjectedFinals } from "./build-fixtures.mjs";
import { standInAwaitingFinal } from "./espn-finals.mjs";

const PRE_MS = 15 * 60000;    // start polling 15 min before kickoff
// Keep polling 170 min after kickoff (play + HT + FT settle). 150 until
// 2026-10-04: the app's opt-in full-time alert fires at kickoff + 160 and says
// "Result in the app", so the final has to have landed by then. api-sports
// finals reached the feed 111-144 min after kickoff in July's rounds; the extra
// 20 min costs at most two 12-min polls at the tail of a round, inside the
// GUARD_FLOOR budget.
const POST_MS = 170 * 60000;
const GUARD_FLOOR = 10;       // never spend the last ~10 requests of the day
const SWEEP_WINDOW_DAYS = 2;  // today..+2 UTC = 3 calls per sweep
// Live-burst tuning. A Round has up to 6 matches staggered across a ~17h UTC
// window (near-continuous "live"), and api-sports free tier is 100 calls/day.
// 12-min polling ≈ the nominal */15 cron's spend (~today's ~76/Sat) but fires
// RELIABLY once a run latches, instead of the cron dropping into 1.5-4h gaps.
// The GUARD_FLOOR backstop stops a burst before the daily budget is exhausted.
const LIVE_POLL_INTERVAL_MS = 12 * 60000;   // 12 min between live fetches (quota-safe)
const LIVE_BURST_MAX_MS = 2 * 60 * 60000;   // one landed fire covers ~a full match (<6h job cap)
const MAX_CONSECUTIVE_FAILURES = 3;         // 3 x 12 min — past that nothing is working

// mode: "live" | "sweep" | "idle" | "guard"
export function decideMode({ now, schedule, remaining, guardFloor = GUARD_FLOOR }) {
  if (remaining != null && remaining < guardFloor) {
    return { mode: "guard", dates: [], reason: `budget ${remaining} < ${guardFloor}` };
  }

  const t = now.getTime();
  const liveDates = new Set();
  for (const m of schedule) {
    if (!m.timeConfirmed) continue; // TBC kickoffs get sweep-only coverage
    const ko = new Date(m.date).getTime();
    if (t >= ko - PRE_MS && t <= ko + POST_MS) {
      liveDates.add(utcDateStr(new Date(ko)));
    }
  }
  if (liveDates.size) {
    return { mode: "live", dates: [...liveDates].sort(), reason: "match live/imminent" };
  }

  // Sweep at 00/06/12/18 UTC (cron fires every 15 min; take the first tick).
  const isSweepSlot = now.getUTCHours() % 6 === 0 && now.getUTCMinutes() < 15;
  if (isSweepSlot) {
    const start = utcDateStr(now);
    const end = utcDateStr(new Date(t + SWEEP_WINDOW_DAYS * 86400000));
    return { mode: "sweep", dates: datesForWindow(start, end), reason: "6-hourly sweep slot" };
  }

  return { mode: "idle", dates: [], reason: "no live match, not a sweep slot" };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function defaultIsLive() {
  return decideMode({ now: new Date(), schedule: scheduleKickoffs(), remaining: null }).mode === "live";
}

// Publish the freshly-written data to the public repo mid-burst. Only runs in
// CI (GITHUB_ACTIONS) — locally it's a no-op so a live-window run just writes
// the file, as before. The CDN serves the site-ROOT nations.json (the workflow
// normally cp's it once at the end); during a live burst we must mirror it per
// iteration or the phone sees nothing until the run exits.
//
// The push goes through pushWithRetries, shared with the fixtures burst. This
// used to retry once and then throw, which is the fault that killed the
// fixtures burst's run 4349 mid-match on 2026-08-22 — the same three lines,
// the same failure, waiting here for a November round.
function gitPublish(msg) {
  if (!process.env.GITHUB_ACTIONS) return;
  execSync("cp public/nations.json nations.json");   // mirror the file the CDN serves
  holdBadFeeds({ names: ["nations.json"] });
  execSync("git add -A");
  const staged = execSync("git diff --cached --name-only").toString().trim();
  if (!staged) return;                               // nothing changed → no Pages build
  execSync(`git ${BOT_IDENTITY} commit -m ${JSON.stringify(msg)}`);
  pushWithRetries();
}

// When a match is live, one landed cron run polls in a loop — publishing each
// iteration — for up to burstMs (default ~2h), instead of a single fetch-and-
// exit. This turns a single scheduled fire (GitHub drops most) into a full
// match's worth of reliable coverage. Deps are injectable for tests.
export async function runLiveBurst({
  dates,
  refresh: doRefresh = refresh,
  sleep = wait,
  now = () => Date.now(),
  isLive = defaultIsLive,
  publish = gitPublish,
  intervalMs = LIVE_POLL_INTERVAL_MS,
  burstMs = LIVE_BURST_MAX_MS,
  guardFloor = GUARD_FLOOR,
  maxConsecutiveFailures = MAX_CONSECUTIVE_FAILURES,
  // The keyless ESPN top-up (espn-live-overlay.mjs): an async function that
  // lifts any row ESPN is ahead on and returns how many it changed. It never
  // throws. null (the default, and every test that doesn't pass one) leaves
  // the burst exactly as it was: one api-sports fetch per interval.
  overlay = null,
  overlayMs = OVERLAY_INTERVAL_MS,
} = {}) {
  const started = now();
  let iterations = 0;
  let consecutiveFailures = 0;
  let overlayPublishes = 0;
  // Between two api-sports fetches: sleep the interval in overlay-sized
  // slices and top up from ESPN after each but the last (the api-sports pass
  // that follows lays the overlay itself). A fixed slice count, so the loop
  // ends on the sleeps alone. A failed publish here costs one slice: the
  // commit stays local and the next publish carries it.
  const waitForNextPoll = async () => {
    const slices = overlay ? Math.max(1, Math.round(intervalMs / overlayMs)) : 1;
    for (let i = 0; i < slices; i++) {
      await sleep(intervalMs / slices);
      if (i === slices - 1 || !isLive()) break;
      try {
        if (await overlay()) {
          publish(`data: live refresh, ESPN (${new Date().toISOString()})`);
          overlayPublishes++;
        }
      } catch (err) {
        console.warn(`[refresh] ESPN top-up not published: ${err.message}`);
      }
    }
  };
  while (true) {
    try {
      const result = await doRefresh({ dates });
      iterations++;
      // Lay ESPN over what api-sports just wrote, before the publish, so a
      // slower vendor answer never drags a fresher score back onto phones.
      if (overlay) await overlay();
      publish(`data: live refresh (${new Date().toISOString()})`);
      // Reset only once the pass has fully landed, publish included, so a
      // persistently broken publish still escalates to the failure cap
      // instead of resetting the streak every time round.
      consecutiveFailures = 0;
      if (result.remaining != null && result.remaining < guardFloor) {
        console.warn(`[refresh] live burst stop: budget ${result.remaining} < ${guardFloor}`);
        break;
      }
    } catch (err) {
      // A vendor blip or a lost push race must not end the burst — the next
      // poll republishes anyway, so a bad pass costs one interval rather than
      // the rest of the match. The cap is tighter than the fixtures burst's
      // because each pass here spends real api-sports quota and the interval
      // is four times longer: 3 x 12 min is already 36 minutes of nothing
      // working, which is long enough to stop pretending.
      consecutiveFailures++;
      console.warn(`[refresh] live pass failed (${consecutiveFailures} in a row): ${err.message}`);
      if (consecutiveFailures >= maxConsecutiveFailures) {
        console.error(`[refresh] live burst stop: ${consecutiveFailures} consecutive failures`);
        break;
      }
    }
    if (now() - started >= burstMs) break;   // burst window elapsed
    if (!isLive()) break;                     // match window closed
    await waitForNextPoll();
  }
  return { iterations, consecutiveFailures, overlayPublishes };
}

// A refresh rebuilds the table, and the finals pairings in fixtures.json
// are read off the table: re-pair them in the same pass, so the publish that
// carries a full-time result carries the pairings it made too. Never costs
// the refresh: a failure here is a line in the log and the next pass retries.
export async function refreshWithFinals(args, { doRefresh = refresh, sync = syncProjectedFinals } = {}) {
  const result = await doRefresh(args);
  try {
    await sync();
  } catch (err) {
    console.warn(`[refresh] finals not re-paired: ${err.message}`);
  }
  return result;
}

async function mainRun() {
  // SCHEDULE plus any confirmed Nations Championship kickoff fixtures.json
  // carries that SCHEDULE doesn't (finals weekend, once ESPN publishes it) —
  // a local file read, no vendor call. See scheduleKickoffs().
  const schedule = scheduleKickoffs();
  const decision = decideMode({
    now: new Date(),
    schedule,
    remaining: null, // first run of the process has no prior header; guard applies next time
  });
  const confirmed = schedule.filter((m) => m.timeConfirmed).length;
  console.log(`[refresh] mode=${decision.mode} — ${decision.reason} — dates=${decision.dates.join(",") || "none"} — schedule: ${schedule.length} kickoffs, ${confirmed} confirmed`);

  // NZ-tour match days: one api-sports request after the final whistle to
  // learn coverage + auto-fill the score (scripts/probe-tour.mjs — its own
  // ledger caps spend at 1 request/day, independent of the mode above).
  try {
    const probe = await runTourProbe();
    if (probe.probed) console.log(`[refresh] tour probe: found=${probe.found}`, probe.result ?? "");
  } catch (e) {
    console.warn(`[refresh] tour probe failed (non-fatal): ${e.message}`);
  }

  if (decision.mode === "live") {
    // Live: poll in a loop, publishing each fetch, so one landed fire covers
    // ~a full match even when GitHub drops the following scheduled runs.
    const { iterations, overlayPublishes } = await runLiveBurst({ dates: decision.dates, refresh: refreshWithFinals, overlay: makeOverlayPass() });
    console.log(`[refresh] live burst done — ${iterations} fetch(es), ${overlayPublishes} ESPN top-up(s) published`);
    return;
  }

  if (decision.dates.length === 0) {
    // idle / guard: no api-sports spend, but the news scrape is free + keyless,
    // so keep the headlines fresh on every tick instead of only on sweeps.
    const n = await refreshNewsOnly();
    console.log(`[refresh] news-only`, n);
    return;
  }

  const result = await refreshWithFinals({ dates: decision.dates });
  console.log(`[refresh] done`, result.counts, `| rate remaining: ${result.remaining}`);

  // A stand-in final (espn-finals.mjs) still without its full-time score
  // after the live window: ask ESPN once per sweep, keyless. Never throws.
  try {
    const doc = JSON.parse(readFileSync("public/nations.json", "utf8"));
    if (standInAwaitingFinal(doc)) {
      const moved = await makeOverlayPass()();
      console.log(`[refresh] stand-in final asked of ESPN outside the live window: ${moved} change(s)`);
    }
  } catch (e) {
    console.warn(`[refresh] stand-in check skipped: ${e.message}`);
  }

  if (result.remaining != null && result.remaining < GUARD_FLOOR) {
    console.warn(`[refresh] WARNING: only ${result.remaining} requests left today`);
  }
}

// pathToFileURL (not `file://${argv[1]}`) so the guard also matches when the
// script path contains spaces or other characters URLs percent-encode.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mainRun().catch((e) => { console.error(e); process.exit(1); });
}
