// Which side scored what: a score checked against its own list of tries and
// kicks.
//
// WHY. Twice on finals weekend 2026 phones showed the losing side winning:
// Italy v Fiji (27 Nov, about 2.5 hours) and the grand final, France v South
// Africa (29 Nov, 3 hours 35 minutes of wrong scores, and the reviews to match). In both, one vendor had the two
// sides' points the wrong way round, and the notes afterwards said that nothing
// in a feed can say so. Something can. ESPN's event summary lists every try and
// kick with the team that scored it, and in both games that list was right from
// the first try. Read back over the 13 finals-season games this repo recorded
// play for (27 Dec 2026): 29 of 29 uneven live scores in the two bad games
// where the app was wrong are called "swapped", and none of the 231 uneven
// scores of the other eleven games is.
//
// HOW. Add the list up as it happened: 5-0, 7-0, 10-0 ... Every true score is
// one of those running scores, however late it arrives. A swapped one is the
// mirror of one of them and is not one itself. That holds for a vendor two
// tries behind, which comparing two vendors' latest scores does not: the first
// fix for the grand final (30 Nov) compared the latest scores and was right only
// while the slow vendor happened to be level.
//
// On 27 Dec 2026 it was also run over 109 finals of past seasons (the Six
// Nations of 2025 and 2026, the 2025 Rugby Championship, the 2026 tests, the 2023
// World Cup): ESPN had none of them swapped and the check turned none round. Six
// tests had no list at all; there the second vendor is the only cover.
//
// Can it be wrong the other way, and turn a right score round? A list that is
// short (a row not in yet) can't do it: a right score is never below the list
// on one side and above it on the other in just that way. A penalty try, which
// ESPN never lists, is read from the running score on the rows after it
// (espnPenaltyTries). Level scores and anything that fits both ways round are
// "unclear", and the last clear answer for the game stands.
//
// THE MEMORY. scripts/score-sides.json holds the last clear answer per game and
// source, so a burst that restarts mid-game, or a summary ESPN doesn't answer
// for, keeps it:
//   { "<UTC day> <HOME>-<AWAY>": { espn: "right", vendor: "swapped", at } }
// Written by the live builds; don't hand-edit it. To overrule it for one game
// use SWAPPED_GAMES (score-overrides.mjs), which switches it off for that game.
import { readFileSync, writeFileSync } from "node:fs";
import { parseEspnDetails, espnPenaltyTries, POINTS } from "./fetch-stats.mjs";

export const SIDES_STORE = "scripts/score-sides.json";
const KEEP_MS = 4 * 86400000;       // "right" answers; a swapped one is kept, because the source stays wrong
const ASK_MS = 36 * 3600 * 1000;    // the list is asked for until a day and a half after kickoff

// ESPN summary -> [{ min, team: "home" | "away", type }] in the order played.
// null when the answer carries no list at all.
export function scoringFrom(summary) {
  const comp = summary?.header?.competitions?.[0];
  if (!Array.isArray(comp?.details)) return null;
  const ids = (side) => {
    const c = comp.competitors?.find((x) => x.homeAway === side);
    return [c?.id, c?.team?.id].filter((x) => x != null);
  };
  const home = ids("home"), away = ids("away");
  const { scoring } = parseEspnDetails(comp.details, home, away);
  return withPenaltyTries(scoring, espnPenaltyTries(comp.details, home, away));
}
const at = (e) => e.min ?? Number.MAX_SAFE_INTEGER;
// A penalty try carries the minute of the first row that shows it, so it goes
// before that row.
const withPenaltyTries = (scoring, extra) =>
  (extra.length ? [...extra, ...scoring].sort((a, b) => at(a) - at(b)) : scoring).map(({ min, team, type }) => ({ min, team, type }));

// The running scores the list adds up to, "home-away", 0-0 first.
export function runningScores(events) {
  const out = ["0-0"];
  let h = 0, a = 0;
  for (const e of events ?? []) {
    if (e.team === "home") h += POINTS[e.type] ?? 0; else a += POINTS[e.type] ?? 0;
    out.push(`${h}-${a}`);
  }
  return out;
}

// "right" | "swapped" | null (can't say), for a score in the list's own home
// and away.
export function sidesOf(home, away, events) {
  if (home == null || away == null || Number(home) === Number(away) || !events?.length) return null;
  const seen = new Set(runningScores(events));
  const right = seen.has(`${home}-${away}`), swapped = seen.has(`${away}-${home}`);
  if (right !== swapped) return right ? "right" : "swapped";
  // Neither: most often a penalty try that no row shows yet. Seven points short
  // on one side of a true score is still the right way round. Only ever used to
  // clear a score, never to turn one.
  const short = (h, a) => seen.has(`${h - 7}-${a}`) || seen.has(`${h}-${a - 7}`);
  return !right && short(home, away) && !short(away, home) ? "right" : null;
}

export const flipEvents = (events) => events?.map((e) => ({ ...e, team: e.team === "home" ? "away" : "home" }));

export function loadSides(path = SIDES_STORE) {
  try {
    const t = JSON.parse(readFileSync(path, "utf8"));
    return t && typeof t === "object" && !Array.isArray(t) ? t : {};
  } catch { return {}; }
}

// What one source says about one game: the clear answer now, else the last one
// kept. `book` is the store, updated in place; `book.moved` marks a change.
export function openBook({ path = SIDES_STORE, store = loadSides(path), now = Date.now(), log = console.log } = {}) {
  const book = { store: { ...store }, moved: false };
  book.verdict = (key, source, home, away, events) => {
    const seen = sidesOf(home, away, events);
    const kept = book.store[key]?.[source] ?? null;
    if (seen && seen !== kept) {
      book.store[key] = { ...book.store[key], [source]: seen, at: new Date(now).toISOString() };
      book.moved = true;
      if (seen === "swapped") log(`::warning::[sides] ${key}: ${source} has the two sides' points the wrong way round (${home}-${away} against its own scoring list, now ${runningScores(events).at(-1)}): turned round`);
      else if (kept) log(`[sides] ${key}: ${source} has its sides right again (${home}-${away})`);
    }
    return seen ?? kept;
  };
  book.save = () => {
    const fresh = Object.fromEntries(Object.entries(book.store).filter(([, v]) =>
      now - Date.parse(v.at) < KEEP_MS || Object.values(v).includes("swapped")));
    if (!book.moved && Object.keys(fresh).length === Object.keys(book.store).length) return false;
    writeFileSync(path, JSON.stringify(fresh, null, 1) + "\n");
    book.moved = false;
    return true;
  };
  return book;
}

// The scores of the games ESPN alone supplies (fixtures.json: the Six Nations,
// the World Cup, tests and series), each held against its own scoring list and
// turned round when it is swapped. `states` is build-fixtures' map
// { [row id]: { home, away, live } }, `rows` the fixtures they belong to,
// `leagueOf(row)` ESPN's league id. One keyless request per game in play or
// finished within ASK_MS; an older one goes by its last answer. A summary that can't be read leaves the last answer standing;
// nothing here can fail a build. `skip(row)`: a person has settled this game by
// hand (SWAPPED_GAMES).
const SITE = "https://site.api.espn.com/apis/site/v2/sports/rugby";
export async function settleStates(states, rows, { leagueOf, fetchJson, book, skip = () => false, now = Date.now(), log = console.log } = {}) {
  const out = { ...states };
  await Promise.all((rows ?? []).map(async (f) => {
    const s = out[f.id], league = leagueOf(f), event = /^espn-(\d+)$/.exec(f.id)?.[1];
    if (!s || !league || !event || skip(f)) return;
    let events = null;
    if (now - Date.parse(f.date) < ASK_MS) try { events = scoringFrom(await fetchJson(`${SITE}/${league}/summary?event=${event}`)); }
    catch (err) { log(`[sides] ${f.home.code} v ${f.away.code}: no scoring list (${err.message})`); }
    if (book.verdict(gameKey(f), "espn", s.home, s.away, events) !== "swapped") return;
    out[f.id] = { ...s, home: s.away, away: s.home };
  }));
  return out;
}
export const gameKey = (f) => `${new Date(f.date).toISOString().slice(0, 10)} ${f.home.code}-${f.away.code}`;

// `node scripts/score-witness.mjs --audit <league> <year>`: every finished game
// of a season held against its own list, to see how often a list can answer and
// whether ESPN has ever had a final the wrong way round. Reads only.
if (process.argv[2] === "--audit" && process.argv[1]?.endsWith("score-witness.mjs")) {
  const [league, year] = process.argv.slice(3);
  const get = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  const tally = {};
  const board = await get(`${SITE}/${league}/scoreboard?dates=${year}`).catch((e) => ({ why: e.message }));
  if (board.why) console.log(`league ${league}, ${year}: ${board.why}`);
  for (const e of board.events ?? []) {
    const c = e.competitions?.[0];
    if ((c?.status ?? e.status)?.type?.state !== "post") continue;
    const side = (w) => c.competitors.find((x) => x.homeAway === w);
    const h = Number(side("home").score), a = Number(side("away").score);
    const events = await get(`${SITE}/${league}/summary?event=${e.id}`).then(scoringFrom).catch(() => null);
    const said = h === a ? "level" : !events?.length ? "no list" : sidesOf(h, a, events) ?? "unclear";
    tally[said] = (tally[said] ?? 0) + 1;
    if (said === "swapped" || said === "unclear") console.log(`  ${said}: ${e.date} ${side("home").team.displayName} ${h}-${a} ${side("away").team.displayName}, list adds up to ${runningScores(events).at(-1)}`);
  }
  console.log(`league ${league}, ${year}: ${JSON.stringify(tally)}`);
}
