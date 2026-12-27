// The trust check: once an hour, is the app reliable, accurate and timely?
//
// WHY. Fans use a score app only while they trust it, and every other check here
// asks about one job or one file. This one starts from the fan: it downloads what a phone
// downloads, from the address a phone uses, and asks three questions of it.
//
//   reliable   does every file arrive, whole, and is it the newest one made?
//   timely     is anything older than it should be, or a finished game without
//              its result?
//   accurate   do the files agree with each other, with ESPN asked afresh, and
//              with Wikipedia (which shares nothing with our vendors) on who
//              plays, when, and what the score was?
//
// It works every day of the year and for every competition; "Live Test check"
// (live-check.mjs) does the same job every five minutes while a Test is on, and
// this one leaves a running game to it. Rules only, all pure: the reading, the
// repairs and the record are in trust-check-run.mjs. CLAUDE.md, "The trust
// standard", says who acts on what.
//
// A problem: { id, goal, seen, title, detail, heal, lead }
//   seen   true when a fan can see it now; it counts against the measure
//   heal   a keyless repair the run may start by itself, or null
//   lead   an outside source disagrees: Claude settles it from the union or the
//          competition's own page, never from the other vendor alone

import { CONTRACTS, breaches } from "./feed-contract.mjs";
import { nationsRows } from "./trust-rows.mjs";
import { gamesOn, watchable } from "./live-window.mjs";

const HOUR = 3600000, DAY = 24 * HOUR;
export const SAME_GAME = 4 * DAY;            // two sources' rows for one game
export const KICKOFF_GAP = 6 * 60000;        // a kickoff further apart than this is another time
export const RESULT_AFTER = 3 * HOUR;        // kickoff + this and still no result: something is stuck
export const TEAM_RESULT_AFTER = 26 * HOUR;  // the Team page's own job runs daily, with catch-ups
export const BEHIND = 40 * 60000;            // the phones' copy may trail the newest by this (a deploy, a cache)
export const READY_DAYS = 7;
export const ACK_FILE = "scripts/trust-acks.json";

// How old each file may be. Twice what it took on a bad day of December 2026.
// standings and storylines change only when a game is played, so their age says
// nothing; the results rules cover them.
export const MAX_AGE = {
  "nations.json": 2 * HOUR, "fixtures.json": 31 * HOUR, "team-events.json": 31 * HOUR, "competitions.json": 31 * HOUR,
  "stats.json": 36 * HOUR, "rankings.json": 50 * HOUR, "ranking-stats.json": 50 * HOUR,
};
const HEAL = { "nations.json": "refresh", "fixtures.json": "fixtures", "competitions.json": "fixtures", "rankings.json": "rankings", "ranking-stats.json": "rankings" };

const at = (v) => Date.parse(v);
const vs = (g) => `${g.home} v ${g.away}`;
const dayOf = (g) => String(g.date ?? g.day).slice(0, 10);
const score = (g) => `${g.home} ${g.h}-${g.a} ${g.away}`;
const hours = (ms) => (ms < 2 * HOUR ? `${Math.round(ms / 60000)} minutes` : ms < 2 * DAY ? `${Math.round(ms / HOUR)} hours` : `${Math.round(ms / DAY)} days`);

// Our three lists of games in one shape: { from, date, home, away, h, a, tbc }.
export function appGames(files) {
  const out = [];
  for (const f of files["fixtures.json"]?.fixtures ?? []) {
    if (f.final?.projected) continue;
    out.push({ from: "fixtures", id: f.id, date: f.date, home: f.home?.code, away: f.away?.code, h: f.homeScore ?? null, a: f.awayScore ?? null, tbc: !!f.timeTBC, live: !!f.status?.live, row: f });
  }
  out.push(...nationsRows(files["nations.json"]));
  for (const [code, t] of Object.entries(files["team-events.json"]?.teams ?? {})) {
    for (const e of [...(t.last ?? []), ...(t.next ?? [])]) {
      if (!e.opponentCode) continue;
      const home = e.homeAway !== "A";
      out.push({ from: `${code}'s page`, id: e.id, date: e.date, home: home ? code : e.opponentCode, away: home ? e.opponentCode : code, h: (home ? e.us : e.them) ?? null, a: (home ? e.them : e.us) ?? null, tbc: !!e.timeTBC });
    }
  }
  return out;
}

// The entry of `list` that is this game, turned to the game's own home and away.
export function find(game, list, within = SAME_GAME) {
  let best = null, gap = within + 1;
  const t = at(game.date ?? game.day);
  for (const g of list) {
    const straight = g.home === game.home && g.away === game.away, turned = g.home === game.away && g.away === game.home;
    if (!straight && !turned) continue;
    const d = Math.abs(at(g.date ?? g.day) - t);
    // Two teams that meet home and away a week apart: the same way round first.
    if (d < gap || (d === gap && straight)) { gap = d; best = straight ? { ...g, turned: false } : { ...g, turned: true, home: g.away, away: g.home, h: g.a, a: g.h }; }
  }
  return best;
}
const differs = (x, y) => x.h != null && y.h != null && (x.h !== y.h || x.a !== y.a);

// world: { now, phone: { name: doc | null }, errors: { name: why },
//          main: { name: doc },
//          espn: [{ date, home, away, h, a, final, live, pre }] | null,
//          wiki: [{ day, at, home, away, h, a, page }] | null,
//          fans: { ok, detail } | null, acks: { id: why } }
export function trustProblems(world) {
  const { now, phone, main = {}, errors = {}, espn, wiki, fans, acks = {} } = world;
  const out = [];
  const add = (goal, id, title, detail, { seen = true, heal = null, lead = false } = {}) => {
    if (!acks[id] && !out.some((p) => p.id === id)) out.push({ id, goal, seen, title, detail, heal, lead });
  };
  const live = new Set(gamesOn(phone["fixtures.json"]?.fixtures ?? main["fixtures.json"]?.fixtures, now).map((f) => `${f.home.code}-${f.away.code}`));
  const watched = (g) => live.has(`${g.home}-${g.away}`) || live.has(`${g.away}-${g.home}`);

  // ---- reliable ----
  for (const name of Object.keys(CONTRACTS)) {
    if (!phone[name]) { add("reliable", `unreadable ${name}`, `phones can't download ${name}`, errors[name] ?? "no answer", { heal: "pages" }); continue; }
    const wrong = breaches(name, phone[name], main[name] ?? null);
    if (wrong.length) { add("reliable", `broken ${name}`, `${name} is broken on phones`, wrong.join("; "), { heal: main[name] && !breaches(name, main[name]).length ? "pages" : HEAL[name] ?? null }); continue; }
    const mine = at(main[name]?.updatedAt), theirs = at(phone[name].updatedAt);
    // Ours has been newer for a while; or, for a file made anew every few
    // minutes, whose newest copy is always young, theirs is past its own limit.
    if (mine - theirs > 60000 && (now - mine > BEHIND || now - theirs > (MAX_AGE[name] ?? Infinity))) {
      add("reliable", `unpublished ${name}`, `phones are on an old ${name}`, `theirs is from ${phone[name].updatedAt}, the newest was made ${main[name].updatedAt}`, { heal: "pages" });
    }
  }
  if (fans && !fans.ok) add("reliable", "fans", "the live fan count is down", fans.detail ?? "no answer", { heal: "fans" });

  // ---- timely ----
  for (const [name, limit] of Object.entries(MAX_AGE)) {
    const newest = Math.max(at(phone[name]?.updatedAt) || 0, at(main[name]?.updatedAt) || 0);
    if (newest && now - newest > limit) add("timely", `stale ${name}`, `${name} has stopped updating`, `last made ${hours(now - newest)} ago; its limit is ${hours(limit)}`, { heal: HEAL[name] ?? null });
  }
  // A broken or missing file is one problem, not one per game it lacks: go on with ours.
  const files = Object.fromEntries(Object.keys(CONTRACTS).map((n) => [n, (out.some((p) => p.id === `broken ${n}`) ? null : phone[n]) ?? main[n] ?? null]));
  const games = appGames(files);
  for (const g of games) {
    const age = now - at(g.date), page = g.from.endsWith("page");
    if (g.tbc || watched(g) || age < (page ? TEAM_RESULT_AFTER : RESULT_AFTER) || age > 10 * DAY) continue;
    if (g.h == null || g.live) add("timely", `no-result ${g.from} ${dayOf(g)} ${g.home}-${g.away}`, `${vs(g)} has no result`, `${g.from}: kicked off ${hours(age)} ago and still ${g.live ? "shows as being played" : "has no score"}`, { heal: page ? null : g.from === "nations" ? "refresh" : "fixtures" });
  }

  // ---- accurate ----
  const listed = games.filter((g) => g.from === "fixtures"), own = [...listed, ...games.filter((g) => g.from === "nations")];
  const heal = "refresh";
  // Our own files against each other, then against each outside source.
  for (const g of games) {
    if (watched(g)) continue;
    const key = `${dayOf(g)} ${[g.home, g.away].sort().join("-")}`;
    const f = g.from === "fixtures" ? null : find(g, own.filter((o) => o.from !== g.from));
    if (f && differs(g, f)) add("accurate", `score-feeds ${key}`, `the app gives two results for ${vs(g)}`, `${g.from}: ${score(g)}; ${f.from}: ${score(f)}`, { heal });
    if (f && at(g.date) > now && !g.tbc && !f.tbc && Math.abs(at(g.date) - at(f.date)) > KICKOFF_GAP) {
      add("accurate", `time-feeds ${key}`, `the app gives two kickoff times for ${vs(g)}`, `${g.from}: ${g.date}; ${f.from}: ${f.date}`);
    }
    // Both finals shown the wrong way round in November were games two vendors
    // gave opposite home sides. Seen before kickoff, it says where to look.
    if (f?.turned && at(g.date) > now && at(g.date) - now < 30 * DAY) add("accurate", `home-feeds ${key}`, `the app gives two home sides for ${vs(g)}`, `${g.from}: ${g.home} at home; ${f.from}: ${f.away}`, { lead: true });
    const e = espn && find(g, espn, DAY);
    if (e?.final && differs(g, e)) add("accurate", `score-espn ${key}`, `${vs(g)}: the app and ESPN have different results`, `${g.from}: ${score(g)}; ESPN: ${score(e)}`, { heal, lead: true });
    if (e?.pre && at(g.date) > now && !g.tbc && Math.abs(at(g.date) - at(e.date)) > KICKOFF_GAP) {
      add("accurate", `time-espn ${key}`, `${vs(g)}: ESPN has another kickoff time`, `${g.from}: ${g.date}; ESPN: ${e.date}`, { seen: false, lead: true });
    }
    const w = wiki && find(g, wiki);
    if (!w) continue;
    if (differs(g, w)) add("accurate", `score-wiki ${key}`, `${vs(g)}: the app and Wikipedia have different results`, `${g.from}: ${score(g)}; Wikipedia: ${score(w)} (${w.page})`, { lead: true });
    if (at(g.date) <= now || g.from !== "fixtures") continue;
    if (w.at && !g.tbc && Math.abs(at(g.date) - at(w.at)) > KICKOFF_GAP) add("accurate", `time-wiki ${key}`, `${vs(g)}: Wikipedia has another kickoff time`, `the app: ${g.date}; Wikipedia: ${w.at} (${w.page})`, { seen: false, lead: true });
    else if (w.at && g.tbc) add("accurate", `time-known ${key}`, `${vs(g)} now has a kickoff time`, `the app shows TBC; Wikipedia: ${w.at} (${w.page})`, { seen: false, lead: true });
    else if (Math.abs(at(g.date) - at(w.day)) > 1.6 * DAY || at(w.day) - at(g.date) > DAY) add("accurate", `day-wiki ${key}`, `${vs(g)}: Wikipedia has another day`, `the app: ${dayOf(g)}; Wikipedia: ${w.day} (${w.page})`, { seen: false, lead: true });
    if (w.turned) add("accurate", `home-wiki ${key}`, `${vs(g)}: Wikipedia has the other side at home`, `${w.page}, ${w.day}`, { seen: false, lead: true });
  }
  // A game they list and we don't.
  for (const [from, list] of [["ESPN", espn], ["Wikipedia", wiki]]) {
    for (const w of list ?? []) {
      const t = at(w.at ?? w.date ?? w.day), key = `${dayOf(w)} ${[w.home, w.away].sort().join("-")}`;
      if (t < now - HOUR || (from === "ESPN" && t > now + 60 * DAY) || find(w, listed)) continue;
      add("accurate", `missing ${key}`, `${vs(w)} on ${dayOf(w)} is not in the app`, `listed by ${from}${w.page ? ` (${w.page})` : ""}`, { seen: t < now + 60 * DAY, lead: true });
    }
  }

  // ---- ready for the next games ----
  for (const f of files["fixtures.json"]?.fixtures ?? []) {
    const t = at(f.date);
    if (f.final?.projected || t < now || t - now > READY_DAYS * DAY || !(f.home?.tracked || f.away?.tracked)) continue;
    const g = { home: f.home.code, away: f.away.code, date: f.date }, id = `ready ${dayOf(g)} ${g.home}-${g.away}`;
    if (!watchable(f)) add("reliable", id, `${vs(g)} is days away with no kickoff time`, "no reminder goes out and the live check won't start for it", { lead: true });
    else if (espn && !find(g, espn, DAY)) add("reliable", id, `${vs(g)} is days away and ESPN doesn't list it`, "its live score has nowhere to come from", { seen: false, lead: true });
  }
  return out;
}

// ---- the measures ----------------------------------------------------------------
//
// One simple number each (CLAUDE.md, "The trust standard"):
//   reliable   the share of looks on which every file arrived, whole and newest
//   accurate   hours a fact fans can see was known to be wrong
//   timely     the share of looks with nothing stale and no result missing
//              (how far live scores ran behind is per game: live-games.json)
export const tally = (days, day, problems, hoursSince) => {
  const d = { looks: 0, reliable: 0, timely: 0, accurate: 0, wrongHours: 0, ...(days[day] ?? {}) };
  const bad = (goal) => problems.some((p) => p.goal === goal && p.seen);
  d.looks++;
  for (const goal of ["reliable", "timely", "accurate"]) if (!bad(goal)) d[goal]++;
  if (bad("accurate")) d.wrongHours = Math.round((d.wrongHours + Math.min(hoursSince, 6)) * 10) / 10;
  return { ...days, [day]: d };
};

export const MAX_TRIES = 3;
export const HEAL_WAIT = { pages: 50 * 60000, refresh: 50 * 60000, fixtures: 3 * HOUR, rankings: 6 * HOUR, fans: 3 * HOUR };

// What this look does with what it found: which repairs to start, and what to
// remember. `mem`: { problems: { id: { since, tries, last } } }.
export function plan(problems, mem = {}, now = Date.now()) {
  const was = mem.problems ?? {}, next = {}, heals = new Set();
  for (const p of problems) {
    const m = { since: now, tries: 0, last: 0, ...was[p.id] };
    if (p.heal && m.tries < MAX_TRIES && now - m.last >= HEAL_WAIT[p.heal]) { heals.add(p.heal); m.tries++; m.last = now; }
    next[p.id] = m;
  }
  return { heals: [...heals], problems: next, cleared: Object.keys(was).filter((id) => !next[id]) };
}

// Who has to look: a problem with no repair, or one its repairs didn't clear.
export const needsClaude = (p, m, now) => (p.lead ? now - m.since >= 50 * 60000 : p.heal ? m.tries >= 2 && now - m.last >= 50 * 60000 : now - m.since >= 50 * 60000);
