// Is a fan seeing the right thing, right now? The rules of the live Test
// check (Nico, Sun 27 Dec 2026: "when a test is live, a check gets done every
// 5 minutes, checking the app and also emails from fans, because if something
// goes wrong when it's live, then it's quite critical and we need to fix it
// real time").
//
// Everything that watched this app before looked at jobs, or looked the
// morning after. The grand final showed South Africa winning for four hours
// (29 Nov 2026) with every job green. This looks at the game: what a phone
// downloads, against what ESPN says this minute and what a second vendor says.
//
// This file is pure: evaluate() takes one look at the world and what earlier
// looks remembered, and returns the state of each game, the faults, and what
// to do about them. live-check-run.mjs does the looking and the doing.
//
// A fault is { id, rule, game, since, detail, impact, heal, also, publish, over,
// ask, needs }. `heal` names a repair the runner knows and `also` a second one to
// run beside it; `publish` is the score to put on phones and `over` the one it
// replaces; `ask` wants the third source (referee.mjs) before anything is done.
// `needs: "eyes"` marks one nothing here could settle. Since 28 Dec 2026 that is
// the exception: most games are played while Nico sleeps ("you would need to fix
// it while the live games are on and i am sleeping"), so every kind of fault has
// a repair that waits for nobody.

import { gamesOn } from "./live-window.mjs";
import { sidesOf, gameKey, runningScores } from "./score-witness.mjs";
import { sideBy } from "./referee.mjs";

export const PASS_MS = 5 * 60000;
export const LAG_MS = 5 * 60000;          // a change seen on one look and still missing on the next
export const NO_SOURCE_MIN = 12;          // minutes after kickoff with no vendor state at all
export const LATE_START_MIN = 40;         // how long a kickoff may simply be late, by ESPN's own listing
export const NO_FINAL_MIN = 150;          // kickoff + this and still no full time
export const FROZEN_MS = 12 * 60000;      // ESPN's own match clock standing still this long, half time aside
export const STOPPED_MS = 5 * 60000;      // the same, with another source already ahead of ESPN's score
export const OVERTAKEN_MS = 10 * 60000;   // or this long behind another source, whatever the clock says, if the third agrees
export const TABLE_MS = 10 * 60000;
export const PAGE_MS = 15 * 60000;        // a fault fans can see, still there after three looks: ping Nico
const SAME_GAME_MS = 36 * 3600 * 1000;

const n = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const minutes = (ms) => Math.round(ms / 60000);
export const scoreOf = (s) => (s && s.h != null ? `${s.h}-${s.a}` : "no score");
const say = (s) => (!s ? "nothing" : s.final ? `FT ${scoreOf(s)}` : s.live ? `live ${scoreOf(s)}` : "not started");
const TURNED = " (sent with the sides swapped, turned round here)";
// The refresh has had two goes by then: the check puts the score on phones itself.
export const DIRECT_MS = 15 * 60000;
const same = (x, y) => !!x && !!y && x.live === y.live && x.final === y.final && x.h === y.h && x.a === y.a;
// The same two numbers, the other way round. Lag can't do this: a score only
// goes up, so an older one is never ahead on one side and behind on the other
// by the same swap. One sighting is proof that somebody has the sides swapped,
// and it stands until the two are seen to agree on an uneven score; between
// sightings they merely look out of step (the grand final replay shows it).
const mirrored = (x, y) => !!x && !!y && x.h != null && y.h != null && x.h !== x.a && x.h === y.a && x.a === y.h;
export const levelOrAhead = (x, y) => !!x && !!y && x.h != null && x.h >= y.h && x.a >= y.a;
const mirrorOf = (s) => (s ? { ...s, h: s.a, a: s.h } : s);
const agree = (x, y) => !!x && !!y && x.h != null && x.h === y.h && x.a === y.a && x.h !== x.a;
const stillSwapped = (since, x, y, now) => (mirrored(x, y) ? since ?? now : since && !agree(x, y) ? since : null);

// A row of either feed for this pairing, turned to the game's own home and
// away: { live, final, h, a } or null when the feed has no such game. The
// reading is the app's (src/match-state.js there): a score with no "live"
// status is full time.
export function phoneState(game, { fixtures, nations }, codeById = {}) {
  const ko = Date.parse(game.date);
  const rnc = String(game.comp?.key ?? "").startsWith("rnc-");
  const rows = rnc
    ? [...(nations?.results ?? []), ...(nations?.fixtures ?? [])].map((r) => ({
        date: r.date, home: codeById[r.home?.id], away: codeById[r.away?.id], h: n(r.home?.score), a: n(r.away?.score), status: r.status,
      }))
    : (fixtures?.fixtures ?? []).map((r) => ({ id: r.id, date: r.date, home: r.home?.code, away: r.away?.code, h: n(r.homeScore), a: n(r.awayScore), status: r.status }));
  const row = pick(rows, game, ko);
  if (!row) return null;
  const live = !!row.status?.live;
  const started = row.h != null && row.a != null;
  const final = started && !live && (rnc ? /^(FT|AET|AP)$/i.test(row.status?.short ?? "") || /finish/i.test(row.status?.long ?? "") : true);
  return { live, final, h: live || final ? row.h : null, a: live || final ? row.a : null, seed: String(row.id ?? "").startsWith("seed-") };
}

// The one entry of `list` that is this game, whichever way round it is listed.
function pick(list, game, ko) {
  for (const s of list ?? []) {
    if (Math.abs(Date.parse(s.date) - ko) > SAME_GAME_MS) continue;
    if (s.home === game.home.code && s.away === game.away.code) return s;
    if (s.home === game.away.code && s.away === game.home.code) return { ...s, h: s.a, a: s.h };
  }
  return null;
}
export const stateFor = (game, states) => {
  const s = pick(states, game, Date.parse(game.date));
  return s && !s.pre ? { live: !!s.live, final: !!s.final, h: s.h, a: s.a } : null;
};
const total = (s) => (s ? s.h + s.a : -1);
// Of several sources, the one furthest into the game.
const furthest = (...list) => list.filter((s) => s && s.h != null).sort((x, y) => y.final - x.final || total(y) - total(x))[0] ?? null;
// Every game any list knows, each once, the phone's row first. A game that drops
// out of the phone's list must stay under watch: reading that list alone, the
// check answered "no Test is on" and stopped.
export function allGames(...lists) {
  const out = [];
  for (const g of lists.flatMap((l) => l ?? [])) {
    const twin = (o) => [o.home?.code, o.away?.code].sort().join() === [g.home?.code, g.away?.code].sort().join() && Math.abs(Date.parse(o.date) - Date.parse(g.date)) <= SAME_GAME_MS;
    if (g?.home && g?.away && !out.some(twin)) out.push(g);
  }
  return out;
}
const waiting = (game, states) => !!pick(states, game, Date.parse(game.date))?.pre;

// ESPN's scoreboard -> [{ date, home, away, live, final, h, a }], games in
// play or over, and those it lists as still to start ({ pre: true }). Read here from scratch rather than through
// build-fixtures' reader: a check that shares the pipeline's code shares its
// mistakes. "post" with 0-0 is ESPN's "no data", not a result.
export function espnStates(board, codeOf) {
  const out = [];
  for (const e of Array.isArray(board?.events) ? board.events : []) {
    const comp = e.competitions?.[0];
    const state = (comp?.status ?? e.status)?.type?.state;
    const side = (w) => comp?.competitors?.find((c) => c.homeAway === w);
    const who = { date: e.date, home: codeOf(side("home")?.team), away: codeOf(side("away")?.team) };
    if (state === "pre") out.push({ ...who, pre: true });
    if (state !== "in" && state !== "post") continue;
    const pts = (c) => n(typeof c?.score === "object" ? c?.score?.value : c?.score);
    const h = pts(side("home")), a = pts(side("away"));
    if (h == null || a == null || (state === "post" && h === 0 && a === 0)) continue;
    out.push({ ...who, live: state === "in", final: state === "post", h, a, clock: state === "in" ? (comp?.status ?? e.status)?.type?.shortDetail ?? null : null });
  }
  return out;
}

// api-sports' day listing -> the same shape, for the nations we can name.
const PLAYING = /^(1H|HT|2H|ET|BT|PT|LIVE)$/i;
export function secondStates(games, codeById) {
  const out = [];
  for (const g of games ?? []) {
    const home = codeById[g.teams?.home?.id], away = codeById[g.teams?.away?.id];
    const h = n(g.scores?.home), a = n(g.scores?.away);
    if (!home || !away || h == null || a == null) continue;
    const short = String(g.status?.short ?? "");
    const final = /^(FT|AET|AP)$/i.test(short), live = PLAYING.test(short);
    if (final || live) out.push({ date: g.date, home, away, live, final, h, a });
  }
  return out;
}

// How many games each side of a finished table game has played, on the table
// the phone shows. null when the game belongs to no table there.
function tablePlayed(game, standings) {
  const comp = (standings?.competitions ?? []).find((c) => c.key === game.comp?.key);
  if (!comp || String(game.comp?.key ?? "").startsWith("rnc-")) return null;
  for (const g of comp.groups ?? []) {
    const of = (code) => g.rows?.find((r) => r.code === code);
    const h = of(game.home.code), a = of(game.away.code);
    if (h && a) return { [game.home.code]: h.P, [game.away.code]: a.P };
  }
  // `groups` is null until the first result of a season is counted.
  return !comp.groups && (comp.structure === "table" || comp.structure === "pools") ? { [game.home.code]: 0, [game.away.code]: 0 } : null;
}
function tableMisses(game, world) {
  const played = tablePlayed(game, world.phone.standings);
  if (!played) return null;
  const done = (code) => (world.phone.fixtures?.fixtures ?? []).filter((f) =>
    f.comp?.key === game.comp.key && !f.status?.live && f.homeScore != null && (f.home?.code === code || f.away?.code === code)).length;
  const short = Object.entries(played).filter(([code, p]) => p < done(code)).map(([code, p]) => `${code} on ${p} of ${done(code)}`);
  return short.length ? short.join(", ") : null;
}

// world: { now, phone: { fixtures, nations, standings, errors: [name] },
//          main: { fixtures, nations }, espn: [states] | null,
//          second: { at, states } | null, fans: { ok, detail } | null,
//          third: { at, states } | null   the third source, when it was asked,
//          book: { "<day> <HOME>-<AWAY>": { espn: "right"|"swapped" } }   score-sides.json,
//          scoring: { [game id]: [{ team, type }] }   ESPN's list of tries and kicks,
//          refresh: { running: { id, startedAt } | null, queued: bool } | null }
// mem: what evaluate() returned last time (`mem`), {} at the start.
//
// `swapped(game)`: a person has confirmed ESPN has this game's sides the wrong
// way round (SWAPPED_GAMES in score-overrides.mjs), so the truth is its mirror.
export function evaluate(world, mem = {}, { codeById = {}, schedule = null, swapped = () => false } = {}) {
  const { now } = world;
  // The schedule outlives a feed that stops answering: a CDN outage must not
  // read as "no Test on".
  const known = schedule ?? allGames(world.phone.fixtures?.fixtures, world.main?.fixtures?.fixtures, mem.known);
  const games = gamesOn(known, now);
  const next = { known: games, games: {}, faults: {}, heals: mem.heals ?? {}, tries: mem.tries ?? {} };
  const faults = [];
  const raise = (rule, game, f, since = now) => {
    const id = game ? `${rule}:${game}` : rule;
    const first = Math.min(since, mem.faults?.[id] ?? now);
    next.faults[id] = first;
    // A fault that was covered (quiet) and is not any more has only just reached
    // fans: whoever counts how long they have seen it counts from now.
    const loud = f.quiet ? null : mem.loud?.[id] ?? (mem.faults?.[id] != null ? now : first);
    if (loud != null) (next.loud ??= {})[id] = loud;
    faults.push({ id, rule, game: game ?? null, since: first, seenSince: loud ?? now, ...f });
  };

  // The files themselves. One failed read is a blip; two are a fault.
  for (const name of world.phone.errors ?? []) {
    const since = mem.unread?.[name];
    (next.unread ??= {})[name] = since ?? now;
    if (since) raise("feed-unreadable", name, { detail: `${name}.json cannot be read from the app's address`, impact: "phones keep the last copy they have", heal: "pages" }, since);
  }

  const looks = games.map((g) => {
    const key = `${g.home.code}-${g.away.code}`;
    const label = `${g.home.name ?? g.home.code} v ${g.away.name ?? g.away.code}`;
    const minute = (now - Date.parse(g.date)) / 60000;
    const was = mem.games?.[key] ?? {};
    const phone = phoneState(g, world.phone, codeById);
    const onMain = world.main ? phoneState(g, world.main, codeById) : null;
    const listed = stateFor(g, world.espn);
    // Whose points they are is settled by ESPN's list of tries and kicks
    // (score-witness.mjs), for each source on its own; the last clear answer
    // stands while the list can't say. A person's word (`swapped`) beats it.
    const rows = world.scoring?.[g.id] ?? null;
    const heard = world.second ? stateFor(g, world.second.states) : null;
    const asked = world.third ? stateFor(g, world.third.states) : null;
    const booked = world.book?.[gameKey(g)]?.espn ?? null;
    // Two sources with the sides the opposite way round and no list to settle it:
    // the third one has the casting vote, for as long as they still disagree.
    const shown = { espn: [...(was.raw?.espn ?? []), listed].filter(Boolean), second: [...(was.raw?.second ?? []), heard].filter(Boolean) };
    const split = asked && (was.vendorSwap || was.appSwap || mirrored(listed, heard));
    const vote = (source) => (split ? sideBy(asked, shown[source]) : null);
    const answer = (source, st) => (st && sidesOf(st.h, st.a, rows)) ?? vote(source) ?? was.sides?.[source] ?? (source === "espn" ? booked : null);
    const sides = { espn: answer("espn", listed), second: answer("second", heard) };
    // Two against one the other way too: when nobody was in dispute, a third source
    // that has ESPN's own scores the wrong way round is the one that is wrong.
    const seen3 = split ? null : sideBy(asked, shown.espn);
    const odd = seen3 ? seen3 === (sides.espn === "swapped" ? "right" : "swapped") : was.odd ?? false;
    const third = odd ? mirrorOf(asked) : asked;
    const recast = was.sides && (sides.espn !== was.sides.espn || sides.second !== was.sides.second);
    const espn = (swapped(g) || sides.espn === "swapped") ? mirrorOf(listed) : listed;
    const second = sides.second === "swapped" ? mirrorOf(heard) : heard;
    if (sides.second === "swapped") (world.secondTurned ??= new Set()).add(key);
    const appSays = phone && sidesOf(phone.h, phone.a, rows);

    // Every state ESPN has shown for this game and when it was first seen:
    // how old the phone's score is follows from which of them it still shows.
    const truths = recast && sides.espn === "swapped" ? [] : [...(was.truths ?? [])];
    // ESPN can answer and still have stopped: its match clock says so. Only for a
    // game whose clock has moved (the Nations Championship's is stuck at 1').
    const tick = pick(world.espn, g, Date.parse(g.date))?.clock ?? null;
    const moved = tick !== (was.clock?.at ?? null);
    const clock = !tick || /^(HT|half)/i.test(tick) ? { at: tick, since: now, moves: was.clock?.moves ?? 0 } : { at: tick, since: moved ? now : was.clock?.since ?? now, moves: (was.clock?.moves ?? 0) + (moved ? 1 : 0) };
    // ESPN is the measure, except where it has stopped or got the result wrong and
    // another source shows it: then that one is.
    const rnc = String(g.comp?.key ?? "").startsWith("rnc-");
    const frozen = !!espn?.live && clock.moves >= 3 && now - clock.since >= FROZEN_MS;
    const overdue = minute >= NO_FINAL_MIN && !!espn && !espn.final;
    const spare = furthest(second, third);
    // The other sources are the slower ones, so one ahead of ESPN says more than a
    // clock that may only be waiting for the referee.
    const leads = (st) => !!st && !!espn?.live && !same(st, espn) && levelOrAhead(st, espn);
    const leadSince = leads(spare) ? was.leadSince ?? now : null;
    const stopped = clock.moves >= 3 && now - clock.since >= STOPPED_MS;
    const passed = leadSince != null && now - leadSince >= OVERTAKEN_MS;
    const further = leads(spare) && (frozen || stopped || overdue || (passed && leads(second) && leads(third))) ? spare : null;
    // Two different full times, still there a look later. The third source decides,
    // else ESPN's own list of tries and kicks when it adds up to one of them.
    const differ = !!espn?.final && !!second?.final && !same(espn, second) && !mirrored(espn, second);
    const differSince = differ ? was.differSince ?? now : null;
    const sum = rows?.length ? runningScores(rows).at(-1) : null;
    const pick2 = (test) => (test(espn) ? "espn" : test(second) ? "second" : null);
    const winner = !differ ? null : (third?.final && pick2((s) => same(s, third))) || was.winner || (sum && now - differSince >= LAG_MS ? pick2((s) => scoreOf(s) === sum) : null);
    const truth = winner === "second" ? second : further ?? espn;
    if (truth && !same(truths.at(-1), truth)) truths.push({ t: now, ...truth });
    const raw = (source, st) => { const old = was.raw?.[source] ?? []; return st && !same(old.at(-1), st) ? [...old, st].slice(-60) : old; };
    const me = {
      clock,
      raw: { espn: raw("espn", listed), second: raw("second", heard) },
      differSince, winner, leadSince, odd, direct: was.direct,
      truths: truths.slice(-60),
      darkSince: espn ? null : was.darkSince ?? now,
      sides,
      appSwap: appSays === "swapped" ? was.appSwap ?? now : appSays === "right" ? null : stillSwapped(recast ? null : was.appSwap, phone, espn, now),
      vendorSwap: second ? stillSwapped(recast ? null : was.vendorSwap, espn, second, now) : recast ? null : was.vendorSwap ?? null,
    };
    next.games[key] = me;
    // What the published list shows, for a score that has to replace it. The
    // Nations Championship's scores live in another file, with their own repairs.
    const replace = (state, over = onMain) => (rnc || !state ? {} : { publish: state, over: over?.h != null && !same(over, state) ? { h: over.h, a: over.a } : null });

    if (!phone && !world.phone.errors?.length) {
      const since = mem.faults?.[`not-listed:${key}`] ?? now;
      const real = listed || heard || waiting(g, world.espn);
      // Put back by hand only when a source still has the game: one called off is
      // rightly gone.
      raise("not-listed", key, { detail: `${label} is not in the app's list`, impact: "fans can't find the game", heal: "refresh", ...(real && !rnc && now - since >= LAG_MS ? { also: "second-score", publish: truth, row: g } : {}) });
    } else if (me.appSwap) {
      raise("mirrored", key, {
        detail: `the app has the two sides' points the wrong way round: it shows ${say(phone)}, ESPN has ${say(espn)}`,
        impact: "the app shows the wrong side winning",
        // With the sides settled, the next score refresh puts it right by itself.
        ...(onMain && same(onMain, espn) ? { heal: "pages" }
          : sides.espn || swapped(g) ? { heal: "refresh", also: "second-score", ...replace(espn), side: sides.espn !== booked && !rows?.length ? sides.espn : null }
          : { heal: null, ask: true, needs: "eyes" }),
      }, me.appSwap);
    } else if (truth !== espn && phone) {
      const covered = same(phone, truth) || (!truth.final && !!phone?.live && levelOrAhead(phone, truth));
      raise(winner ? "vendors-differ" : overdue ? "no-final" : "source-frozen", key, {
        quiet: covered,
        detail: winner ? `full time is ${scoreOf(espn)} on ESPN and ${scoreOf(second)} on the second source, and ${third ? "the third source" : "the list of tries and kicks"} has ${scoreOf(second)}`
          : `ESPN has stopped at ${say(espn)}${clock.at ? ` (its match clock says ${clock.at})` : ""}; another source has ${say(truth)}`,
        impact: covered ? "none: the app shows the settled score" : winner ? "the result is wrong" : "the score has stopped moving",
        heal: "second-score", ask: !world.third, ...replace(truth, espn),
      }, winner ? differSince : now);
    } else if (phone && espn && !same(phone, espn)) {
      const shown = truths.findLastIndex((t) => same(t, phone));
      me.behindSince = shown >= 0 && truths[shown + 1] ? truths[shown + 1].t : was.behindSince ?? now;
      // Once the check has had to publish a score itself, the refresh has shown it
      // can't: the next score is not left to it for another quarter of an hour.
      const direct = !rnc && (was.direct || now - me.behindSince >= DIRECT_MS);
      if (now - me.behindSince >= LAG_MS) {
        if (direct) me.direct = true;
        raise("behind", key, {
          detail: `the app shows ${say(phone)}, ESPN ${say(espn)}, for ${minutes(now - me.behindSince)} minutes`,
          impact: phone.live || phone.final ? "the score is old" : "the game has started and the app does not show it",
          ...(onMain && same(onMain, espn) ? { heal: "pages" } : { heal: "refresh", ...(direct ? { also: "second-score", ...replace(espn) } : {}) }),
        }, me.behindSince);
      }
    }

    // No vendor state: ESPN down, or the game never listed there.
    const late = !espn && !second && waiting(g, world.espn) && minute < LATE_START_MIN;
    // Two looks running: one unanswered request is a blip, and the second
    // vendor is the slower of the two.
    if (!espn && now - me.darkSince >= LAG_MS && minute >= NO_SOURCE_MIN && !late && !phone?.final) {
      // Covered: the phone shows the second source's score, or a newer one. It stays
      // open, so the score keeps being carried over, and pings nobody.
      const covered = !!phone?.live && !!spare && !spare.final && levelOrAhead(phone, spare);
      raise("no-source", key, {
        quiet: covered,
        detail: `${minutes(minute * 60000)} minutes in and ESPN has no score for ${label}${covered ? `; the app shows ${say(phone)}, the ${second ? "second" : "third"} source ${say(spare)}` : spare ? `; the ${second ? "second" : "third"} source says ${say(spare)}` : `, nor has any other source`}`,
        impact: covered ? "none: the score is still moving" : "the app has no fresh score", heal: spare ? "second-score" : null, needs: spare ? undefined : "eyes",
        ask: !second, ...(spare && !rnc ? { publish: spare, over: phone?.live && !levelOrAhead(phone, spare) ? { h: phone.h, a: phone.a } : null } : {}),
      });
    }
    if (minute >= NO_FINAL_MIN && phone && !phone.final && !espn?.final && truth === espn) {
      raise("no-final", key, { detail: `${minutes(minute * 60000)} minutes after kickoff the app still shows ${say(phone)}`, impact: "no result", ask: true, ...(espn ? { heal: null } : spare?.final ? { heal: "second-score", ...replace(spare, phone) } : { heal: "refresh" }), needs: "eyes" });
    }

    if (passed && truth === espn && !frozen) {
      raise("source-frozen", key, { quiet: true, ask: true, detail: `another source has been ahead of ESPN for ${minutes(now - leadSince)} minutes: ${say(spare)} against ${say(espn)}`, impact: "the score may be late" }, leadSince);
    }
    // Stopped, and nobody is ahead of it: the score on phones is the newest there
    // is, so this only asks the third source.
    if (frozen && truth === espn) {
      const level = !!spare && spare.h != null;
      raise("source-frozen", key, {
        quiet: level, ask: true,
        detail: `ESPN's match clock has stood at ${clock.at} for ${minutes(now - clock.since)} minutes${spare ? `; another source says ${say(spare)}` : ""}`,
        impact: level ? "none: no other source is ahead of it" : "the score may have stopped moving", needs: level ? undefined : "eyes",
      }, clock.since);
    }

    // Two vendors. The second one is slower, so only a mirror (the same two
    // numbers swapped) or two different full times mean anything.
    if (me.vendorSwap) {
      raise("vendors-mirrored", key, {
        detail: `ESPN and the second source have the sides the opposite way round (ESPN ${say(espn)}, second source ${say(second)})`,
        impact: "the app may show the wrong side winning", ask: true, needs: "eyes",
      }, me.vendorSwap);
    } else if (differ && !winner) {
      raise("vendors-differ", key, { detail: `full time is ${scoreOf(espn)} on ESPN and ${scoreOf(second)} on the second source`, impact: "the result may be wrong", ask: true, needs: "eyes" }, differSince);
    }

    // The table follows the result.
    if (phone?.final) {
      me.finalSince = was.finalSince ?? now;
      const miss = tableMisses(g, world);
      if (miss && now - me.finalSince >= TABLE_MS) {
        raise("table", key, { detail: `the table has not counted the result: ${miss}`, impact: "the table is a game short", heal: "refresh" }, me.finalSince);
      }
    }
    return { key, label, third: third ? say(third) : null, minute: Math.round(minute), phone: say(phone), espn: say(espn) + (sides.espn === "swapped" ? TURNED : ""), second: world.second ? say(second) + (sides.second === "swapped" ? TURNED : "") : "not asked", late: late && minute >= 5, seed: !!phone?.seed };
  });

  if (games.length && world.refresh && !world.refresh.running && !world.refresh.queued) {
    raise("refresh-idle", null, { detail: "no score refresh is running", impact: "scores would stop moving", heal: "refresh" });
  }
  if (games.length && world.fans && !world.fans.ok) {
    if (mem.fansDown) raise("fans-down", null, { detail: `the fans counter is not answering (${world.fans.detail ?? "no detail"})`, impact: "votes and the online count fail", heal: "fans", quiet: true }, mem.fansDown);
    next.fansDown = mem.fansDown ?? now;
  }
  // Anything a repair has not cleared in two looks is for whoever is on duty.
  for (const f of faults) if (!f.quiet && now - f.seenSince >= 2 * PASS_MS) f.needs = "eyes";
  return { games: looks, faults, mem: next };
}

// ---- what to do about it ----------------------------------------------------

// The same repair this many times in a row without the fault clearing has not
// worked, and restarting a refresh again only costs the score its next pass. It is
// then tried only now and then: an outage at GitHub ends, and nobody is awake to
// press the button again.
export const MAX_TRIES = 3;
export const SLOW_MS = 25 * 60000;
// How long to leave a repair before trying it again.
export const COOLDOWN_MS = { refresh: 9 * 60000, pages: 9 * 60000, fans: 30 * 60000, "second-score": 0 };

// Which repairs to run now, each once however many faults ask for it. Updates
// `mem.heals`. A refresh that is already running gets one look's grace, then
// it is stopped and a new one started: a hung run holds the queue, and every
// later one waits behind it. "second-score" carries the scores to publish.
export function planHeals(faults, world, mem) {
  const out = [];
  for (const kind of ["second-score", "pages", "refresh", "fans"]) {
    const asking = faults.filter((f) => f.heal === kind || f.also === kind);
    if (!asking.length) {
      // One stale score can ask for a new build on one look and a publish on
      // the next: the count starts again only when neither is wanted.
      if (!faults.some((f) => f.heal && !f.quiet)) mem.tries[kind] = 0;
      continue;
    }
    const worn = kind !== "second-score" && (mem.tries[kind] ?? 0) >= MAX_TRIES;
    if (worn) for (const f of asking) if (!f.quiet) f.needs = "eyes";
    const last = mem.heals[kind] ?? 0;
    if (world.now - last < (worn ? SLOW_MS : COOLDOWN_MS[kind])) continue;
    const action = { kind, for: asking.map((f) => f.id) };
    if (kind === "second-score") {
      action.entries = asking.filter((f) => f.publish || f.row).map((f) => ({ game: f.game, state: f.publish ?? null, over: f.over ?? null, side: f.side ?? null, row: f.row ?? null }));
      if (!action.entries.length) continue;
    }
    if (kind === "refresh") {
      const run = world.refresh?.running;
      const oldest = Math.min(...asking.map((f) => f.since));
      if (run) {
        // Only a score that has stopped moving says the run itself is hung.
        const stuck = asking.some((f) => f.rule === "behind" || f.rule === "no-final" || f.rule === "mirrored") && world.now - oldest >= LAG_MS + PASS_MS && world.now - run.startedAt >= 8 * 60000;
        if (!stuck) continue;
        action.cancel = run.id;
      } else if (world.refresh?.queued) continue;
    }
    mem.heals[kind] = world.now;
    mem.tries[kind] = (mem.tries[kind] ?? 0) + 1;
    out.push(action);
  }
  return out;
}

// The faults that ping Nico: seen by fans, and still there after the repairs
// have had their turn.
export const pageable = (faults, now) => faults.filter((f) => !f.quiet && now - (f.seenSince ?? f.since) >= PAGE_MS);

// ---- how good was the app, per game --------------------------------------------
//
// One row a game for the scorecard (games.json on the trust-log branch): the
// longest the app's score ran behind ESPN's, how long it had the wrong side
// winning, how long after full time the result came, all in minutes and all as
// seen from a phone. A look is every five minutes, so each is right to about five.
export function recordLook(rec, { games, faults, mem }, world, { sides = {} } = {}) {
  const out = { ...rec }, { now } = world;
  for (const g of games) {
    if (g.minute < 0) continue;
    const r = { label: g.label, date: sides[g.key] ?? null, looks: 0, behind: 0, wrongSide: 0, finalLate: null, faults: [], last: now, ...(out[g.key] ?? {}) };
    const mine = faults.filter((f) => f.game === g.key), me = mem.games?.[g.key];
    r.looks++;
    if (me?.behindSince && mine.some((f) => f.rule === "behind")) r.behind = Math.max(r.behind, minutes(now - me.behindSince));
    if (mine.some((f) => f.rule === "mirrored")) r.wrongSide += minutes(Math.min(now - r.last, 2 * PASS_MS)) || minutes(PASS_MS);
    const over = me?.truths?.find((t) => t.final);
    if (r.finalLate == null && over && g.phone.startsWith("FT")) { r.finalLate = Math.max(0, minutes(now - over.t)); r.final = g.phone; }
    r.faults = [...new Set([...r.faults, ...mine.filter((f) => !f.quiet).map((f) => f.rule)])];
    r.last = now;
    out[g.key] = r;
  }
  return out;
}
