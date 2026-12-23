// Has ESPN taken a whole league out of its API?
//
// 23 Dec 2026 (Sydney): some time after Tuesday evening's Team events run, ESPN
// dropped the Nations Championship (league 17567), three weeks after its final.
// Every dated scoreboard request for it answers HTTP 400, and the core API says
// why: "Invalid sport/league combination (rugby/17567)." The Six Nations, World
// Cup and Test leagues still answered. The app repo's archive job failed on it
// first; here it would have stopped every Team events run, and with it the
// World Cup, Six Nations and team pages, over a competition that had finished.
//
// So a 400 is put to the core API once, and only that exact answer counts as
// "withdrawn". Any other refusal, or no answer, stays the error it was.
//
// Being withdrawn is not by itself forgiven. Each caller decides: a competition
// that is over is left as last published; one still in the app must fail
// loudly (buildRegistry, fetchLeagueFixtures).
const CORE = "https://sports.core.api.espn.com/v2/sports/rugby/leagues";

const asked = new Map(); // league id -> Promise<boolean>, one request a process

export async function askWithdrawn(leagueId, { fetchImpl = fetch, year = new Date().getUTCFullYear() } = {}) {
  try {
    const res = await fetchImpl(`${CORE}/${leagueId}/seasons/${year}`);
    if (res.status !== 400) return false;
    return /invalid sport\/league/i.test(await res.text());
  } catch {
    return false;
  }
}

export function leagueWithdrawn(leagueId) {
  const id = String(leagueId);
  if (!asked.has(id)) {
    asked.set(id, askWithdrawn(id).then((gone) => {
      if (gone) console.log(`::warning::ESPN no longer offers rugby league ${id}`);
      return gone;
    }));
  }
  return asked.get(id);
}

// The error every ESPN reader here throws for a refusal it can't explain.
export const isRefusal = (err) => /^HTTP 400\b/.test(String(err?.message ?? ""));
