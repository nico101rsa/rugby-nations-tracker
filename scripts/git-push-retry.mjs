// One push, retried against the other jobs pushing to main.
//
// main is shared by half a dozen scheduled jobs — the two live bursts, the
// news harvest, rankings, team-events and the daily digests — so a rejected
// push is routine here, not exceptional. One rebase-and-retry was not enough:
// on 2026-08-22 the fixtures burst's retry lost a SECOND race and threw,
// killing run 4349 twenty-five minutes into the match it existed to cover.
// That day's digests commit is even labelled "(reapplied over live refresh)".
//
// Both bursts call this. The bug existed in two places because the logic did.
import { execSync } from "node:child_process";

export const PUSH_ATTEMPTS = 4;

// The rebase REPLAYS this pass's commit, and replaying a commit needs a
// committer. The bursts commit with `git -c user.name=…` and nothing in the
// job sets an identity before them (refresh-data.yml's `git config` is in its
// last step), so every rebase died on "Committer identity unknown", was read
// below as a conflict, and the pass was dropped: on Mon 16 Nov 2026 (Sydney)
// Scotland v Australia lost a pass mid-game (12 minutes without a score) and
// the burst after it published nothing for 48 minutes. The pull carries the
// identity itself, so no caller can forget it.
export const BOT_IDENTITY =
  '-c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com"';
export const PULL_REBASE = `git ${BOT_IDENTITY} pull --rebase --autostash`;

// True when the push landed, false when it kept losing. NEVER throws: an
// unpushed commit stays local and the next pass carries it along with fresher
// data, which beats ending a burst mid-match every time.
//
// A rebase that CONFLICTS is the other way to lose a burst, and a quieter one.
// `git pull --rebase` stops mid-rebase and leaves the checkout there; every
// later add, commit and pull in the same burst then fails ("unmerged paths",
// "rebase in progress"), so the burst carries on polling and publishes nothing
// for the rest of the match. Two writers of one file are enough: the digests
// job rewrites nations.json during Saturday windows, and team-events commits
// fixtures.json, standings.json (whose `updatedAt` is wall-clock) and the
// ESPN try cache while the fixtures burst does. So when the rebase fails AND
// a rebase is in progress, abort it and drop this pass's unpushed commit by
// moving to the upstream (moveToUpstream, below). Everything the bursts
// publish is rebuilt from fresh inputs on every pass, so the next pass
// republishes on top of the other writer's commit; the loss is one pass.
export function pushWithRetries(opts) {
  return pushOutcome(opts) === "pushed";
}

// The same push, saying how it ended, for a caller that must tell a conflict
// from a real failure: "pushed"; "dropped" (a conflicting rebase was aborted
// and this pass's commit dropped) or "kept" (aborted, commit left local)
// when another writer just landed the same file; "lost" when every attempt
// lost a race. The final commit step of refresh-data.yml exits green on the
// two conflict outcomes and red only on "lost" (scripts/push-data.mjs).
export function pushOutcome({
  run = (cmd) => execSync(cmd),
  attempts = PUSH_ATTEMPTS,
  log = console.warn,
} = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      run("git push");
      return "pushed";
    } catch {
      if (attempt === attempts) break;
      // Rebase onto whoever beat us, then try again. If the rebase itself
      // loses a race, don't give up on its account — just push again.
      try {
        run(PULL_REBASE);
      } catch {
        if (abortRebase(run)) {
          if (moveToUpstream(run)) {
            log("[git] rebase conflicted; aborted it and dropped this pass's commit — the next pass rebuilds on top of main");
            return "dropped";
          }
          log("[git] rebase conflicted; aborted it, commit stays local for the next pass");
          return "kept";
        }
        /* not a conflict (a fetch or race failure): next attempt */
      }
    }
  }
  log(`[git] push lost ${attempts} races; commit stays local for the next pass`);
  return "lost";
}

// Bring a fix merged while a burst is running into the burst. A burst holds
// one checkout for up to two hours and only pulls when a push loses a race, so
// on a quiet stretch a corrected score or kickoff merged mid-match waited for
// the next lost race, or the next run. Called before each pass; it pulls only
// when main's scripts/ differs from this checkout's, so an ordinary pass costs
// one fetch and never touches the tree. Never throws: the pass goes ahead on
// the code it has.
export function pickUpFixes({ run = (cmd) => execSync(cmd, { stdio: "pipe" }), log = console.log } = {}) {
  try {
    run("git fetch -q origin main");
    try {
      run("git diff --quiet HEAD FETCH_HEAD -- scripts/*.mjs scripts/second-scores.json scripts/score-sides.json");
      return false;   // nothing new
    } catch { /* differs: pull it in */ }
    try {
      run(PULL_REBASE);
    } catch {
      if (!abortRebase(run) || !moveToUpstream(run)) throw new Error("the pull failed");
    }
    log("[git] picked up a change to scripts/ merged while this burst was running");
    return true;
  } catch (err) {
    log(`[git] could not look for merged fixes (${String(err.message).split("\n")[0]}); carrying on with this checkout`);
    return false;
  }
}

// Drop this checkout's own commits and stand on main. An uncommitted file
// another step wrote (refresh.mjs runs before the fixtures burst in the same
// job) is carried over with `--keep`; git refuses that when main changed the
// same file, and until 27 Dec 2026 the refusal left the commit where it was.
// It then conflicted again on every later pass. Australia v New Zealand, Sat
// 17 Oct 2026: the burst that took over at 66 minutes had headlines waiting in
// nations.json, ran 24 passes, published none of them, and phones stood on
// 14-43 for 74 minutes, past full time. So: set those files aside, move, put
// back what still fits. A file main changed too is main's; the step that wrote
// ours writes it again on its next run.
function moveToUpstream(run) {
  try { run("git reset --keep @{u}"); return true; } catch { /* a file both sides changed */ }
  try {
    run("git stash");
    run("git reset --hard @{u}");
    try { run("git stash pop"); } catch { run("git reset --hard @{u}"); run("git stash drop"); }
    return true;
  } catch { return false; }
}

// True when a rebase was in progress and is now aborted (the checkout is back
// on its own branch, autostash restored); false when there was none to abort.
function abortRebase(run) {
  try {
    run("git rebase --abort");
    return true;
  } catch {
    return false;
  }
}
