// When is a Test on? One answer for everything that watches a game while it
// is being played: the cron Worker (worker/src/index.js, which decides whether
// to start "Live Test check"), the check itself (live-check.mjs) and the plan
// of match blocks Claude is on duty for.
//
// Pure and dependency-free on purpose: the Worker bundles this file.
//
// It reads fixtures.json as published. That file carries every game the app
// lists, the Nations Championship included until a day after kickoff, with
// the kickoff corrections already laid over it.

export const PRE_MS = 20 * 60000;     // look before kickoff: the feeds, the refresh, the fans counter
export const POST_MS = 190 * 60000;   // play, half time, stoppages, full time and the table after it

// A game that can be watched: it has a confirmed kickoff and real sides. A
// date-only row carries an invented hour, and a projected final has no teams.
export function watchable(f) {
  return !!f && !f.timeTBC && !f.final?.projected && Number.isFinite(Date.parse(f.date))
    && !!(f.home?.tracked || f.away?.tracked || f.comp?.kind === "competition");
}

export const inWindow = (f, nowMs, { pre = PRE_MS, post = POST_MS } = {}) => {
  const ko = Date.parse(f?.date);
  return nowMs >= ko - pre && nowMs <= ko + post;
};

export const gamesOn = (fixtures, nowMs = Date.now(), opts) =>
  (Array.isArray(fixtures) ? fixtures : []).filter((f) => watchable(f) && inWindow(f, nowMs, opts));

// The stretches of time with a Test on, games that overlap or nearly touch
// joined into one: [{ from, to, games: ["IRE v ENG", ...] }], in ms.
export function matchBlocks(fixtures, { from = Date.now(), days = 60, joinMs = 30 * 60000 } = {}) {
  const to = from + days * 86400000;
  const rows = (Array.isArray(fixtures) ? fixtures : [])
    .filter(watchable)
    .map((f) => ({ start: Date.parse(f.date) - PRE_MS, end: Date.parse(f.date) + POST_MS, name: `${f.home.code} v ${f.away.code}` }))
    .filter((r) => r.end >= from && r.start <= to)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last && r.start <= last.to + joinMs) {
      last.to = Math.max(last.to, r.end);
      last.games.push(r.name);
    } else out.push({ from: r.start, to: r.end, games: [r.name] });
  }
  return out;
}
