import { gamesOn } from "../../scripts/live-window.mjs";

const FIXTURES_URL = "https://nico101rsa.github.io/rugby-nations-tracker/fixtures.json";

// Is a Test on (or 20 minutes away)? Then the live check should be running:
// scripts/live-check-run.mjs, one run per block of games. It is asked for on
// every quarter hour of the block, because a run that finds another on watch
// stops at once, and one that died is replaced within 15 minutes. If the app's
// own file can't be read, ask anyway: that is a fault worth looking at in a
// game, and with no game on the run ends in seconds.
export async function liveCheckDue(nowMs, get = fetch) {
  try {
    const res = await get(FIXTURES_URL, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return true;
    return gamesOn((await res.json()).fixtures, nowMs).length > 0;
  } catch {
    return true;
  }
}
