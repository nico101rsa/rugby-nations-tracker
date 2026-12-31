// Daily team-briefing generator: one fact-checked edition per team from the
// publisher spine (editorial/news-pool.json), publishing a `digests` block into
// public/nations.json that the app's digestFor() prefers over the bundled
// fallback. Daily cadence is Nico's locked call (2026-07-10). Which model
// answers which call (writer, checker, review, …) is decided in
// model-router.mjs: Haiku 5.5 writes and checks, Sonnet 5.5 reviews, Gemini's
// free ladder is the fallback (switched 2026-10-11 on the news shadow test).
// Pure helpers are exported for node:test; every model call goes through
// `calls[role](prompt)` so everything else tests offline.
//
// Template source of truth: docs/news-digest-generation-prompt.md (private repo,
// v1 dry-run validated 2026-07-09). The public repo has no docs/, so the template
// is embedded here — keep the two in sync when the editorial rules change.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { FEEDS, buildShortlist, dropLeague, dropOffCode, isWomens, isQuiet, renderShortlist } from "./news-sources.mjs";
import { ROLES, REQUEST_TIMEOUT_MS, modelPlan, buildCallers, describePlan } from "./model-router.mjs";
import { readCandidates, addCandidates, renderCandidatesForReview } from "./source-candidates.mjs";
import {
  extractionCandidates, buildExtractionPrompt, parseStorylines, mergeBacklog,
  pickStoryline, markUsed, renderStorylineEdition, recheckQuery,
} from "./storylines.mjs";
import { buildDataEdition, renderDataEdition } from "./data-edition.mjs";
import { BANNED_COPY, words } from "./copy-rules.mjs";
import { rncPoolStage } from "./build-standings.mjs";
import { rankingIssues, rankingsLine, recentResultsLine } from "./trusted-form.mjs";
import { roundupCandidates, worldRoundup, attachWorldSections } from "./world-roundup.mjs";
import {
  previousLeadsFor,
  findRepeat,
  renderAlreadyReported,
  buildNoveltyFeedback,
  previousWorldLines,
} from "./novelty.mjs";
import { pulseKey, pulseLine, pulseTold } from "./pulse-archive.mjs";

// Re-exported: the rules moved to copy-rules.mjs so the roundup can share them,
// but the tests and compare script still read them from here.
export { BANNED_COPY };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "public", "nations.json");

const TZ = "Australia/Sydney"; // editions are dated for the reader's day

// Teamsheets (the app's "Squad · next game" card) are PAUSED — 2026-07-15.
// The only authoritative source is ESPN's match summary, and republishing an
// official numbered XV is the single highest-signal ESPN exposure (see the
// options paper: docs/DATA_RIGHTS.md in the app repo — decision was Option A,
// stay free, but pull the most-visible borrowed surface). This flag is the
// whole switch: false = no teamsheet is fetched, and any teamsheet already in
// nations.json is stripped on the next write, so squads vanish for every user
// (the live app reads this feed). Flip to true to restore — no app release
// needed, since SquadCard still ships and just shows its "not announced" state.
export const PUBLISH_TEAMSHEETS = false;

// api-sports team id → names + masthead (mirrors src/teams.js + src/digest.js;
// duplicated because the public repo has no src/).
//
// `code` is the three-letter key used by BOTH team-events-archive.json and
// ranking-stats.json, which the quiet-day data edition reads. Those two files
// are keyed by code while everything else here is keyed by api-sports id, so
// this is the only join between them — a wrong code yields a silently empty
// data edition rather than an error, which is why it is asserted in the tests.
export const TEAMS = {
  386: { name: "England", masthead: "Rose Watch", code: "ENG" },
  387: { name: "France", masthead: "Bleus Watch", code: "FRA" },
  388: { name: "Ireland", masthead: "Shamrock Watch", code: "IRE" },
  389: { name: "Italy", masthead: "Azzurri Watch", code: "ITA" },
  390: { name: "Scotland", masthead: "Thistle Watch", code: "SCO" },
  391: { name: "Wales", masthead: "Dragon Watch", code: "WAL" },
  460: { name: "Argentina", masthead: "Puma Watch", code: "ARG" },
  461: { name: "Australia", masthead: "Wallaby Watch", code: "AUS" },
  463: { name: "Japan", masthead: "Blossom Watch", code: "JPN" },
  465: { name: "New Zealand", masthead: "All Blacks Watch", code: "NZL" },
  467: { name: "South Africa", masthead: "Bok Watch", code: "RSA" },
  28: { name: "Fiji", masthead: "Flying Fijians Watch", code: "FIJ" },
};

// The WRITER produces ONE section. Its `kicker` is a short topical label the
// writer chooses ("Coaching scrutiny", "Injury blow", "Team news") — the app
// renders it verbatim above the heading. A second section, the "Around the
// world" roundup of the other nations' stories, is appended in code at the
// write boundary (world-roundup.mjs) — it never passes through this gate, and
// the review and run report only ever see the writer's story.
//
// The kicker was a fixed enum when editions had four fixed sections; pinning
// it to a literal after the single-story switch made 9/12 teams fail
// validation on 2026-07-20 (the model naturally labels the story it wrote),
// so the contract is now shape-only.
export const SECTION_COUNT = 1;
const KICKER_MAX = 30;

export const TEMPLATE = `You write **{MASTHEAD}**, the daily {TEAM_NAME} briefing inside Rugby Nations
Tracker, an iOS app covering men's international rugby (all competitions —
Nations Championship, test series, tours, Rugby Championship, Six Nations,
World Cup). Your reader is a knowledgeable {TEAM_NAME} fan who checks the app
once a day. Today is {DAY_NAME} {DATE_LONG}.

## App data (trusted — do not re-verify, do not contradict)

- Next fixture: {HOME_TEAM} v {AWAY_TEAM}, {ROUND}, kickoff {KICKOFF_ISO}.
- Log: {TEAM_NAME} are {RANK} of 12 — P{P} W{W} D{D} L{L}, PF {PF}, PA {PA}, PD {PD}.
- Last result: {LAST_RESULT}.
- World Rugby rankings: {WORLD_RANKINGS}.
- Results in the last year: {RECENT_RESULTS}.
- An article's rankings, form or head-to-head count are as old as the article.
  Where the lines above say otherwise, they are right and the article is out of date.
- The app renders the kickoff line (opponent, local time, countdown), the log
  table and fixtures from live data right next to your copy. **Never write
  kickoff times, kickoff dates or timezones into section bodies.**

## Process — fact sheet first

1. **Research before writing.** Web-search the team's current news: squad/team
   announcement, injuries and availability, coach quotes, the next opponent's
   news and form, notable player storylines. Build an internal fact sheet;
   every fact you intend to use must have a source you actually read today.
2. **Write only what the sheet supports, or softer.** Opinion-voice colour is
   fine ("a bench built for the final quarter"); factual claims must trace to
   the sheet. Expectations and rumours stay attributed ("Townsend expects…"),
   never asserted. No unverifiable superlatives ("biggest ever", "first on
   record") and no uncorroborated statistics (cap counts, streaks) — cut or
   soften anything you cannot source.
3. **Lead with the day's actual story — a reported EVENT about {TEAM_NAME}.**
   A squad or team selection, an injury, a result, a coach's decision. Take a
   NEW shortlist item over a BACKGROUND one; a fresh event beats an old
   appointment, a pundit's verdict or a backward-looking quote. A rival's
   injury, a club derby or a transfer that only MENTIONS {TEAM_NAME} is not a
   {TEAM_NAME} story, and a shortlist item marked ANOTHER TEAM'S STORY never
   leads while an item about {TEAM_NAME} is on offer. If opinion is all there is, name the pundit or outlet
   in the heading and state the news fact the opinion rests on.
4. **Men's 15s only.** The app is men's 15-a-side rugby; a reader assumes
   every story is about the men's XV. **Women's rugby (the women's side,
   WXV, Red Roses, Black Ferns, Wallaroos, Fijiana…) and sevens are never
   your story**, labelled or not, however big; on a day with nothing else,
   write a shorter men's edition. If the story you lead with is about an
   age-grade team (U20) or a club, the heading AND the first sentence must
   say so ("France U20"); an unlabelled U20 story misinforms the reader and
   fails fact-check.
   **Rugby league is a different sport and never your story**, labelled as
   league or not. A Rugby League World Cup, NRL, Kangaroos, Kumuls, Kiwi
   Ferns or Jillaroos story presented as union is a material error, even
   when the headline only says "New Zealand" or "Fiji". There is no union
   World Cup, men's or women's, in 2026 (the women's tournament was in
   August and September 2025; the men's opens Fri 1 Oct 2027), so a story
   about a World Cup played in 2026 (a match, squad, debut or place in it)
   is rugby league and never a lead.

## Format — ONE section: heading + one paragraph

The edition is a single story: the most interesting, talked-about {TEAM_NAME}
story in today's coverage, from ANY current men's 15s competition — never
limit yourself to one tournament. A selection bombshell, an injury to a key
man, a coach's barb before a big test, a rivalry series storyline — pick the
one a fan would text a mate about.

- **Kicker:** a 1–3 word topical label for the story, ≤30 characters, rendered
  in small caps above the heading ("Coaching scrutiny", "Injury blow",
  "Selection call", "Team news"). Label THIS story — don't reuse a generic
  default when something sharper fits.
- **Heading: 10-12 words.** It must (a) NAME someone — a player, a coach, or
  the team — and (b) state WHAT HAPPENED. A heading that names nobody, or that
  describes a situation rather than an event, has failed: "Moving up the table",
  "Questions persist over long-term identity" and "Squad managing end-of-season
  toll" are all real headings from this brief and all three are unusable.
  You MAY carry a short quoted fragment when the pack gives you one worth
  carrying ("Rassie Erasmus' honest 'pressure' admission over certain
  Springboks") — permitted, never required, and never manufactured to seem
  livelier than the story is.
- **Angle it at {TEAM_NAME}.** Big incidents involve two nations, and the other
  side's edition is written from the same pack — so a heading that would serve
  either team equally has failed. Write it from {TEAM_NAME}'s stake in the
  story. After the England-Argentina press-room row on 2026-07-20 BOTH editions
  ran the identical heading "Felipe Contepomi storms out of press conference
  accusing England of disrespect". That is Argentina's story; England's edition
  needed Borthwick's side of it.
- **Body: one paragraph, 55–90 words.** Lead with the story, then the one or
  two supporting facts that give it weight. If the story is match-pinned,
  say which match ("Saturday's second test"), never a vague "this season".
  Count before you finish: a body over 90 words is a failed edition — cut a
  supporting fact rather than run long.
- **The reader never sees your inputs.** Never describe the press pack, the
  shortlist, the sources' freshness or your own process in the copy ("today's
  pack contains no fresh team news", "this is a backwards look", "according
  to the shortlist"). Never describe how the material was gathered either
  ("according to a search-results headline"). Write the story as a desk
  would print it; if it is an older story, date it plainly ("July's 73-8
  defeat") and move on. A kicker
  like "Background check" that labels your process rather than the story has
  failed.
- Standings claims stay **edition-relative** ("goes into the weekend top of
  the log") — earlier kickoffs can move the live table while your copy is up.
- At most **one direct coach quote** per edition, verbatim and sourced.
- Register: knowing fan, dry, confident sports desk. Second reference to a
  well-known coach may be informal ("Rassie", "Razor") if that's how the
  team's press corps writes. No manufactured hype, no "mouth-watering clash".
- Re-read for name echoes across sentences (two different Gregors back-to-back
  reads like a glitch).
- **The heading promises only what the body delivers.** Every name and claim
  in it (scorers, "debutant", durations) must appear in, and be supported by,
  the paragraph.
- **Don't restate the heading** in the first sentence, and don't repeat a fact
  later in the paragraph; spend the words on what was said or what happened.
- **End on the last sourced fact.** No generic closer ("the question is
  whether…", "margins matter", "plenty to ponder", "the bigger horizon").

## Style

**British English (en-GB) throughout** — "prioritise", "organised",
"defence", "criticised", "favourite". This is a British-register rugby desk and
US spellings read as a different publication ("prioritize" reached a live
edition on 2026-07-20).

Words for one–nine and any heading/sentence-initial number; numerals for 10+;
numerals always for scores and splits ("45-21", "6-2"); "No. 1" fixed form.
Hyphen in scores; spaced em dash for asides. Terminal punctuation inside
quotes. Diacritics correct (Handré, Nché, Córdoba) — they are the easiest
thing to mangle.

## Output — strict JSON, nothing else

\`\`\`json
{
  "date": "{DATE_ISO}",
  "edition": "{DAY_NAME} {DAY_NUMBER} {MONTH}",
  "match": { "venue": "<venue, City — only if verified today>", "referee": "<name — only if verified today>" },
  "lead": { "candidate": <the shortlist number you led with>, "why": "<one short sentence: why this one>" },
  "sections": [
    { "kicker": "<1-3 word topical label>", "heading": "…", "body": "…" }
  ],
  "teamsheet": {
    "starters": [{ "no": 1, "name": "…" }, … exactly 15, jerseys 1-15 …],
    "bench": [{ "no": 16, "name": "…" }, … the named replacements, 16 upward …]
  }
}
\`\`\`

\`teamsheet\` is OPTIONAL and held to a hard rule: include it ONLY if a source
in your pack prints an explicit numbered {TEAM_NAME} lineup for the next
fixture (1-15, usually with replacements 16-23). Copy names verbatim,
diacritics intact. NEVER reconstruct a lineup from prose mentions, and never
carry over a previous match's team — if today's pack has no numbered lineup,
omit the \`teamsheet\` key entirely.

Omit \`venue\`/\`referee\`/\`teamsheet\` keys rather than guessing. Output no prose
outside the JSON object.`;

// ---- pure helpers -----------------------------------------------------------

// Sydney-local date parts for "today", independent of the runner's timezone
// (GitHub runners are UTC; a 20:00 UTC run is already the next AEST day).
function sydneyDateParts(now) {
  const get = (opts) => new Intl.DateTimeFormat("en-AU", { timeZone: TZ, ...opts }).format(now);
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return {
    DATE_ISO: iso,
    DAY_NAME: get({ weekday: "long" }),
    DAY_NUMBER: String(Number(get({ day: "numeric" }))),
    MONTH: get({ month: "long" }),
    DATE_LONG: `${Number(get({ day: "numeric" }))} ${get({ month: "long" })} ${get({ year: "numeric" })}`,
  };
}

// Earliest upcoming fixture for the team (2h in-play window, like src/digest.js).
function nextFixtureFor(fixtures, teamId, now) {
  const IN_PLAY_MS = 2 * 60 * 60 * 1000;
  return (Array.isArray(fixtures) ? fixtures : [])
    .filter((f) => f?.home?.id === teamId || f?.away?.id === teamId)
    .filter((f) => Date.parse(f.date) + IN_PLAY_MS > now.getTime())
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))[0] || null;
}

// ---- which round: a pool round, or a named final ------------------------------
//
// Finals weekend (from Sat 28 Nov 2026, 03:40 Sydney time) pairs the two
// conferences place for place under the same api-sports league, so its rows
// carry a week label that is not a round number ("Final", "3rd Place Final",
// a week 7, or a repeat of a pool pairing under week "6"). Printed as
// "Round ${week}" that read "Round Final" in the writer's trusted data. The
// finals are recognised by the SAME rule that keeps them out of the table
// (rncPoolStage in build-standings.mjs, pinned to fetch-nations'
// poolStageGames), and named in the app's words (rugby-nations-tracker-app
// src/fixtures-list.js FINALS: "Grand final", "3rd-place final" …), place k
// being North k v South k.
export const FINALS_LABELS = ["Grand final", "3rd-place final", "5th-place final", "7th-place final", "9th-place final", "11th-place final"];
export const FINALS_WEEKEND = "finals weekend";
const NORTH_IDS = new Set([386, 387, 388, 389, 390, 391]); // the Six Nations sides (the app's conferences.js)
const POOL_ROUNDS = 6;
const sideId = (g, side) => g?.[side]?.id ?? g?.teams?.[side]?.id;

// The specific final, or "finals weekend" whenever the log cannot prove it:
// the pool stage unfinished, the two sides at different conference places, or
// either place resting on a points tie (the tiebreak order is computeLog's and
// unverified, CLAUDE.md "standings.json"). Never a guess in trusted data.
export function finalsLabel(game, log = []) {
  const rows = Array.isArray(log) ? log : [];
  if (rows.length !== 12 || !rows.every((r) => (r?.P ?? 0) >= POOL_ROUNDS)) return FINALS_WEEKEND;
  const place = (id) => {
    const conf = rows.filter((r) => NORTH_IDS.has(r.id) === NORTH_IDS.has(id));
    const i = conf.findIndex((r) => r.id === id);
    if (i < 0) return null;
    const tied = [conf[i - 1], conf[i + 1]].some((n) => n && n.Pts === conf[i].Pts);
    return tied ? null : i + 1;
  };
  const h = sideId(game, "home");
  const a = sideId(game, "away");
  if (NORTH_IDS.has(h) === NORTH_IDS.has(a)) return FINALS_WEEKEND;
  const ph = place(h);
  return ph != null && ph === place(a) ? FINALS_LABELS[ph - 1] ?? FINALS_WEEKEND : FINALS_WEEKEND;
}

// A nations.json row (result or fixture) -> "Round 4", a finals label, the
// vendor's own label for anything else (as the app's result cards pass it
// through), or null with no week at all. `results` are the games before it,
// which is how a repeat pairing is told apart from a first meeting.
export function roundLabel(game, { results = [], log = [] } = {}) {
  if (!game) return null;
  const t = Date.parse(game.date);
  const earlier = (Array.isArray(results) ? results : [])
    .filter((g) => g && g.id !== game.id && Date.parse(g.date) < t)
    .sort((x, y) => Date.parse(x.date) - Date.parse(y.date));
  const { excluded } = rncPoolStage([...earlier, game]);
  if (excluded.some((x) => x.id === game.id)) return finalsLabel(game, log);
  const week = game.week == null ? "" : String(game.week).trim();
  if (/^\d+$/.test(week)) return `Round ${Number(week)}`;
  return week || null;
}

// nations.json carries only the Nations Championship, so on its own this read
// a team's last championship game as its last result: Japan's 18 Oct 2026
// data edition said "Their last result was a 15-42 defeat to France", after
// two Australia tests and a 20-15 win over Fiji (app #318). The team-events
// archive holds every test a team played, so the later of the two wins; a
// championship game keeps its round label.
const ARCHIVE_SAME_GAME_MS = 6 * 3600 * 1000;
function lastArchiveGame(games) {
  const list = Array.isArray(games) ? games : games && typeof games === "object" ? Object.values(games) : [];
  return list
    .filter((g) => g && Number.isFinite(Date.parse(g.date)) && Number.isFinite(g.us) && Number.isFinite(g.them) && g.opponent)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0] ?? null;
}
function competitionLabel(league) {
  const name = typeof league === "string" ? league.split(",")[0].trim() : "";
  return name && !/friendl/i.test(name) ? name : null;
}

// How long after a game its fans' pulse is still worth a line in an edition.
const PULSE_NEWS_DAYS = 4;

// The fans' verdict on that result, from editorial/pulse.json (the app's
// full-time pulse, archived by scripts/pulse-archive.mjs), as an instruction
// added to the trusted "Last result" fact — so the writer and the fact-checker
// both see it, and neither prompt needs to know it exists. Empty unless enough
// of THIS team's fans answered, the game is recent, and no edition since the
// game has told it (`runs`, the recent run reports): told once, then dropped.
function pulseForResult(r, teamId, pulse, now, runs) {
  if (!pulse || !r || !(now instanceof Date)) return "";
  if (now.getTime() - Date.parse(r.date) > PULSE_NEWS_DAYS * 86_400_000) return "";
  if (pulseTold(runs, TEAMS[teamId]?.name, r.date)) return "";
  const key = pulseKey(r.date, TEAMS[r.home?.id]?.code, TEAMS[r.away?.id]?.code);
  const line = pulseLine(pulse, key, TEAMS[teamId]?.code, TEAMS[teamId]?.name);
  return line ? `. ${line}` : "";
}

function lastResultFor(results, teamId, log, archiveGames = null, pulse = null, now = null, runs = []) {
  const r = (Array.isArray(results) ? results : [])
    .filter((g) => g?.home?.id === teamId || g?.away?.id === teamId)
    .filter((g) => g?.status?.short === "FT")
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
  const a = lastArchiveGame(archiveGames);
  if (a && (!r || Date.parse(a.date) > Date.parse(r.date) + ARCHIVE_SAME_GAME_MS)) {
    const verb = a.us > a.them ? "beat" : a.us < a.them ? "lost to" : "drew with";
    const label = competitionLabel(a.league);
    return `${verb} ${a.opponent} ${a.us}-${a.them}${label ? ` (${label})` : ""}`;
  }
  if (!r) return "no completed match yet this season";
  const home = r.home.id === teamId;
  const us = home ? r.home : r.away;
  const them = home ? r.away : r.home;
  const verb = us.score > them.score ? "beat" : us.score < them.score ? "lost to" : "drew with";
  const label = roundLabel(r, { results, log });
  return `${verb} ${them.name} ${us.score}-${them.score}${label ? ` (${label})` : ""}${pulseForResult(r, teamId, pulse, now, runs)}`;
}

export function buildParams(data, teamId, now = new Date(), archiveGames = null, pulse = null, recentRuns = [], rankings = null) {
  const team = TEAMS[teamId];
  const fixture = nextFixtureFor(data?.fixtures, teamId, now);
  const row = (data?.log || []).find((l) => l.id === teamId) || {};
  const pd = row.PD ?? 0;
  return {
    ...sydneyDateParts(now),
    MASTHEAD: team.masthead,
    TEAM_NAME: team.name,
    HOME_TEAM: fixture?.home?.name ?? "TBC",
    AWAY_TEAM: fixture?.away?.name ?? "TBC",
    // The whole label ("Round 4", "Grand final", "finals weekend"); the
    // templates print it bare.
    ROUND: (fixture && roundLabel(fixture, { results: data?.results, log: data?.log })) ?? "Round TBC",
    KICKOFF_ISO: fixture?.date ?? "TBC",
    RANK: String(row.rank ?? "?"),
    P: String(row.P ?? 0), W: String(row.W ?? 0), D: String(row.D ?? 0), L: String(row.L ?? 0),
    PF: String(row.PF ?? 0), PA: String(row.PA ?? 0),
    PD: pd > 0 ? `+${pd}` : String(pd),
    LAST_RESULT: lastResultFor(data?.results, teamId, data?.log, archiveGames, pulse, now, recentRuns),
    WORLD_RANKINGS: rankingsLine(rankings, TEAMS),
    RECENT_RESULTS: recentResultsLine(archiveGames, now),
  };
}

export function fillTemplate(template, params) {
  const out = template.replace(/\{([A-Z_]+)\}/g, (_, key) => {
    if (!(key in params)) throw new Error(`unfilled placeholder: ${key}`);
    return params[key];
  });
  return out;
}

// The prompt demands bare JSON, but tolerate a fence or stray prose around it.
export function extractJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

// Shape gate before anything reaches the app: exactly today's date, the
// expected kickers in order, sane word counts. Returns a *clean* object (unknown keys
// dropped) so the published JSON is exactly the shape digestFor() expects.
export function validateDigest(raw, { dateISO }) {
  const errors = [];
  if (!raw || typeof raw !== "object") return { ok: false, errors: ["not an object"] };
  if (raw.date !== dateISO) errors.push(`date ${raw.date} !== ${dateISO}`);
  if (typeof raw.edition !== "string" || !raw.edition.trim()) errors.push("missing edition");
  const sections = Array.isArray(raw.sections) ? raw.sections : [];
  if (sections.length !== SECTION_COUNT) errors.push(`expected ${SECTION_COUNT} section(s), got ${sections.length}`);
  else {
    sections.forEach((s, i) => {
      const kicker = typeof s?.kicker === "string" ? s.kicker.trim() : "";
      if (!kicker) errors.push(`section ${i} missing kicker`);
      else if (kicker.length > KICKER_MAX) errors.push(`section ${i} kicker "${kicker}" over ${KICKER_MAX} chars`);
      if (typeof s?.heading !== "string" || !s.heading.trim()) errors.push(`section ${i} missing heading`);
      const n = typeof s?.body === "string" ? words(s.body) : 0;
      if (n < 20 || n > 120) errors.push(`section ${i} body ${n} words (want ~55-90)`);
      for (const [re, label] of BANNED_COPY) {
        const copy = `${s?.heading ?? ""} ${s?.body ?? ""}`;
        if (re.test(copy)) errors.push(`section ${i} contains ${label}`);
      }
    });
  }
  // Teamsheet is OPTIONAL — absence must never fail an edition. When present
  // it must be a real numbered lineup: exactly 15 starters wearing 1-15, and
  // an optional bench of unique numbers from 16 up. A malformed teamsheet
  // fails the edition (better a retry than a wrong lineup in the app).
  let teamsheet = null;
  if (raw.teamsheet != null) {
    const t = raw.teamsheet;
    const player = (p) => p && typeof p === "object" && Number.isInteger(p.no) && typeof p.name === "string" && p.name.trim();
    const starters = Array.isArray(t?.starters) ? t.starters : [];
    const bench = Array.isArray(t?.bench) ? t.bench : [];
    if (starters.length !== 15) errors.push(`teamsheet has ${starters.length} starters (want 15)`);
    if (![...starters, ...bench].every(player)) errors.push("teamsheet has malformed players");
    else {
      const startNos = starters.map((p) => p.no);
      if (new Set(startNos).size !== 15 || startNos.some((n) => n < 1 || n > 15)) errors.push("starter jerseys must be unique 1-15");
      const benchNos = bench.map((p) => p.no);
      if (new Set(benchNos).size !== benchNos.length || benchNos.some((n) => n < 16)) errors.push("bench jerseys must be unique, 16 up");
    }
    if (!errors.length) {
      const clean = (list) => list.slice().sort((a, b) => a.no - b.no).map((p) => ({ no: p.no, name: p.name.trim() }));
      teamsheet = { starters: clean(starters) };
      if (bench.length) teamsheet.bench = clean(bench);
    }
  }
  if (errors.length) return { ok: false, errors };
  const digest = {
    date: raw.date,
    edition: raw.edition.trim(),
    sections: sections.map((s) => ({ kicker: s.kicker.trim(), heading: s.heading.trim(), body: s.body.trim() })),
  };
  // `lead` records WHICH shortlist candidate the writer led with and why. It is
  // never published to the app — it exists so the daily review can tell a
  // retrieval famine from a badly-chosen lead, which it could not do while it
  // saw only finished editions (and so spent three days prescribing style
  // patches for a retrieval problem). Missing `lead` never fails an edition.
  const candidate = Number(raw.lead?.candidate);
  if (Number.isInteger(candidate) && candidate > 0) {
    digest.lead = { candidate, why: typeof raw.lead?.why === "string" ? raw.lead.why.trim().slice(0, 200) : "" };
  }
  const match = {};
  if (typeof raw.match?.venue === "string" && raw.match.venue.trim()) match.venue = raw.match.venue.trim();
  if (typeof raw.match?.referee === "string" && raw.match.referee.trim()) match.referee = raw.match.referee.trim();
  if (Object.keys(match).length) digest.match = match;
  if (teamsheet) digest.teamsheet = teamsheet;
  return { ok: true, digest, errors: [] };
}

// A team that failed today keeps yesterday's edition (its dated masthead makes
// the staleness visible) rather than falling back to the placeholder.
export function mergeDigests(existing = {}, generated = {}) {
  return { ...existing, ...generated };
}

// Drop the `teamsheet` key from every digest. Runs at the write boundary when
// PUBLISH_TEAMSHEETS is off, so a teamsheet already published for a team we did
// NOT regenerate this run (e.g. SA's XV from a prior round) is removed too —
// generation-side guards alone would leave it stranded in nations.json.
// `lead` is editorial telemetry for the daily review, not app content. Strip it
// at the write boundary so it never reaches nations.json (which the live app
// reads) — same pattern as stripTeamsheets, and for the same reason: a
// generation-side guard alone would strand it for any team not regenerated.
export function stripLeads(digests = {}) {
  return Object.fromEntries(
    Object.entries(digests).map(([id, d]) => {
      if (!d || d.lead == null) return [id, d];
      const { lead, ...rest } = d;
      return [id, rest];
    }),
  );
}

// A per-run record of what retrieval offered and what the writer did with it.
// Pure so it can be tested; the caller writes it.
export function buildRunReport(dateISO, teams, generated, retrieval, failed = [], world = [], worldDropped = [], extra = {}) {
  const rows = Object.entries(generated).map(([id, digest]) => {
    const { shortlist = [], quiet = false, ladder = null, repeatLead = null, noveltyRevised = false } = retrieval[id] ?? {};
    const led = digest.lead ? shortlist[digest.lead.candidate - 1] : null;
    return {
      team: teams[id]?.name ?? id,
      quiet,
      // Which rung of the quiet-day ladder carried this edition. Without it a
      // thin edition is indistinguishable from a thin STORYLINE edition, and
      // the two need opposite fixes (docs/adr/0002).
      rung: ladder?.rung ?? "news",
      storyline: ladder?.rung === "storyline"
        ? { subject: ladder.storyline.subject, resolution: ladder.storyline.resolution, recheckHits: ladder.freshCount }
        : null,
      dataAngle: ladder?.rung === "data" ? ladder.angle : null,
      heading: digest.sections?.[0]?.heading ?? "",
      kicker: digest.sections?.[0]?.kicker ?? "",
      body: digest.sections?.[0]?.body ?? "",
      source: digest.source?.name ?? null,
      lead: digest.lead ?? null,
      // The article the writer led from. Tomorrow's novelty gate reads it:
      // the same link leading two days running is a repeat whatever the
      // heading says (novelty.mjs).
      leadLink: led?.link ?? null,
      // The novelty gate's verdict. `repeatLead` is set when the edition went
      // out REPEATING a recent lead (the one revision did not shift it);
      // `noveltyRevised` when the revision produced the new lead that shipped.
      repeatLead,
      noveltyRevised,
      candidates: shortlist.map((s) => ({
        title: s.title, link: s.link ?? null, score: s.score, corroboration: s.corroboration, outlets: s.outlets,
        ...(s.fresh === undefined ? {} : { fresh: s.fresh }),
        ...(s.otherTeam ? { otherTeam: s.otherTeam } : {}),
      })),
    };
  });
  return {
    date: dateISO,
    counts: {
      editions: rows.length,
      quiet: rows.filter((r) => r.quiet).length,
      storyline: rows.filter((r) => r.rung === "storyline").length,
      dataEdition: rows.filter((r) => r.rung === "data").length,
      failed: failed.length,
      noLead: rows.filter((r) => !r.lead).length,
      repeatLead: rows.filter((r) => r.repeatLead).length,
      world: world.length,
    },
    failed,
    teams: rows,
    // The "Around the world" roundup as published: which nations cleared the
    // bar and the line each got. Empty means the roundup call failed or nothing
    // was notable — the run log says which. `repeat` marks a line that still
    // reads as one a recent roundup carried (novelty.mjs).
    world: world.map((h) => ({ team: h.team, text: h.text, ...(h.repeat ? { repeat: h.repeat } : {}) })),
    // Which model served the run and whether that was the LAST rung of the
    // ladder (geminiUsage). The watchdog reads this: a run completing on the
    // last rung has no spare left, and a warning in an Actions log nobody
    // opens is not an alert.
    ...(extra.model ? { model: extra.model } : {}),
    // Lines the code gate or the checker removed, with the reason — the only
    // record of WHY a nation is missing from the roundup.
    worldDropped: worldDropped.map((d) => ({ team: d.team, text: d.text, problem: d.problem })),
  };
}

// ---- writer inputs for the news shadow test ---------------------------------
//
// What the writer step was given, and what it produced, per team, so the
// shadow test (news-shadow.mjs) can replay the SAME prompt on a paid model
// after the run and compare like with like. Written only when
// DIGEST_PROMPTS_DIR is set; generate-digests.yml points it at the runner's
// temp directory, OUTSIDE the checkout, so it is never committed. That matters:
// each prompt carries up to five article bodies copied from publishers' sites,
// and this repo is served publicly by GitHub Pages. The shadow file that IS
// committed records only each prompt's hash and length.
export const WRITER_INPUTS_FILE = "writer-inputs.json";

export const sha256 = (text) => createHash("sha256").update(String(text)).digest("hex");

// The directory to write writer inputs to, or null with the reason. A path
// inside the repo is refused: the publish step runs `git add editorial/`, and
// the pack must never be committed.
export function writerInputsDir(value, root = ROOT) {
  if (!value || !String(value).trim()) return { dir: null, reason: "DIGEST_PROMPTS_DIR not set" };
  const dir = resolve(String(value));
  const rel = relative(resolve(root), dir);
  const outside = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (!outside) {
    return { dir: null, reason: `DIGEST_PROMPTS_DIR (${dir}) is inside the repo, which is published; refusing to write source packs there` };
  }
  return { dir, reason: null };
}

const ladderSummary = (ladder) => ladder
  ? {
      rung: ladder.rung,
      ...(ladder.angle ? { angle: ladder.angle } : {}),
      ...(ladder.freshCount != null ? { freshCount: ladder.freshCount } : {}),
      ...(ladder.storyline ? { storyline: { subject: ladder.storyline.subject, resolution: ladder.storyline.resolution } } : {}),
    }
  : null;

// Pure. `traces` is { [teamId]: trace } as filled by generateEdition;
// `generated` the editions that passed, `failed` the run's failure list.
export function buildWriterInputs({ dateISO, generatedAt, provider = "gemini", servedBy = null, traces = {}, generated = {}, failed = [], teams = TEAMS }) {
  const failedBy = new Map(failed.map((f) => [f.team, f.reason]));
  return {
    kind: "digest-writer-inputs",
    date: dateISO,
    generatedAt,
    provider,
    servedBy,
    teams: Object.entries(traces)
      .filter(([, t]) => typeof t?.prompt === "string" && t.prompt.length > 0)
      .map(([id, t]) => {
        const name = teams[id]?.name ?? String(id);
        return {
          teamId: Number(id),
          team: name,
          date: t.dateISO ?? dateISO,
          prompt: t.prompt,
          promptSha256: sha256(t.prompt),
          quiet: Boolean(t.quiet),
          ladder: ladderSummary(t.ladder),
          shortlist: (t.shortlist ?? []).map((c) => ({
            title: c.title, link: c.link ?? null, score: c.score, corroboration: c.corroboration, outlets: c.outlets,
          })),
          production: {
            firstDraft: t.firstDraft ?? null,
            firstCheck: t.firstCheck ?? null,
            revisions: t.revisions ?? null,
            published: generated[id] ?? null,
            failed: failedBy.get(name) ?? null,
          },
        };
      }),
  };
}

async function writeRunReport(now, generated, retrieval, failed, world = [], worldDropped = [], extra = {}) {
  try {
    const dateISO = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(RUNS_DIR, { recursive: true });
    await writeFile(join(RUNS_DIR, `${dateISO}.json`), JSON.stringify(buildRunReport(dateISO, TEAMS, generated, retrieval, failed, world, worldDropped, extra), null, 2));
  } catch (e) {
    // Diagnostics must never cost an edition.
    console.warn(`run report not written: ${e.message}`);
  }
}

// Read a JSON file, or null. Used for the data-edition inputs, which are
// optional: a missing archive costs that rung, never the run.
export async function readJsonOrNull(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

const RUNS_DIR = join(ROOT, "editorial", "runs");

// The most recent run reports, newest first — what the novelty gate and the
// roundup read to know what was already reported. Today's own report counts
// when it exists (a second Saturday run must not re-tell the morning's
// story). Absent or unreadable reports are skipped: this is telemetry, and
// a day with none simply means the gate has less to compare against.
export async function readRecentRunReports(max = 3, dir = RUNS_DIR) {
  let names = [];
  try {
    const { readdir } = await import("node:fs/promises");
    names = (await readdir(dir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (out.length >= max) break;
    const report = await readJsonOrNull(join(dir, name));
    if (report && typeof report === "object") out.push(report);
  }
  return out;
}

// The hourly harvest's pool. Absent or unreadable is survivable — the widener
// still runs, which is exactly the position Japan and Fiji are in every day.
export async function readNewsPool(path = join(ROOT, "editorial", "news-pool.json")) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

export function stripTeamsheets(digests = {}) {
  return Object.fromEntries(
    Object.entries(digests).map(([id, d]) => {
      if (!d || d.teamsheet == null) return [id, d];
      const { teamsheet, ...rest } = d;
      return [id, rest];
    }),
  );
}

// ---- Storyline backlog file ---------------------------------------------------

const BACKLOG_FILE = join(ROOT, "editorial", "storylines.json");

// Missing or corrupt is survivable and expected on the first run — an empty
// backlog just means every quiet team drops to the data edition.
export async function readBacklog(path = BACKLOG_FILE) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return Array.isArray(parsed?.storylines) ? parsed.storylines : [];
  } catch {
    return [];
  }
}

export async function writeBacklog(storylines, now, path = BACKLOG_FILE) {
  const payload = {
    updatedAt: now.toISOString(),
    note: "Open editorial storylines — the quiet-day backlog. See docs/adr/0002 in the app repo. Relevance is re-checked by a live search at use time; the dates here are housekeeping only.",
    count: storylines.length,
    storylines,
  };
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`);
}

// One extraction call for ALL twelve teams. The pool is a single shared spine,
// so per-team calls would re-read the same ~120 headlines twelve times for no
// extra signal (docs/adr/0002).
export async function extractBacklog(call, pool, existing, now, dateISO) {
  const items = extractionCandidates(pool);
  if (!items.length) return existing;
  const names = Object.fromEntries(Object.entries(TEAMS).map(([id, t]) => [id, t.name]));
  const text = await call(buildExtractionPrompt(items, names, dateISO));
  const parsed = parseStorylines(extractJson(text), items, dateISO);
  return mergeBacklog(existing, parsed, dateISO, now);
}

// ---- source pack (free news retrieval) ---------------------------------------
//
// Model-side web search is a paid feature on both vendors (it sank the Sonnet
// budget, and Gemini's grounding is paid-tier for new accounts). So the news
// comes to the model instead: Bing News RSS (free, direct publisher links,
// no key) plus the top article bodies. This also fixes the 2026-07-10 "no team
// announced" failure mode — the model can't miss an announcement that's in its
// prompt, and the fact-checker rejects claims that go beyond the pack.

const NEWS_ITEMS = 12; // headlines + snippets per team
const NEWS_ARTICLES = 5; // full article bodies fetched (most recent first)
const ARTICLE_CHARS = 3000; // per-article cap in the model PACK keeps prompt ~15-20K tokens
// Lineup detection + code extraction scan a larger window than the pack: a
// numbered XV often sits below 3000 chars of preamble (rugbypass prints SA's at
// ~2600 and it runs ~700 more), so the pack slice truncates it mid-list. The
// model still sees only ARTICLE_CHARS; the code parser gets the whole XV.
const LINEUP_SCAN_CHARS = 12000;

export function parseRss(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
    const g = (tag) => (it.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)) || [])[1] ?? "";
    const strip = (s) =>
      s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&")
        .replace(/&#8216;|&#8217;|&apos;/g, "'").replace(/&#8220;|&#8221;|&quot;/g, '"')
        .replace(/&#8211;|&#8212;/g, "–").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    return { title: strip(g("title")), link: strip(g("link")), desc: strip(g("description")), date: g("pubDate") };
  }).filter((i) => i.title && i.link);
}

export function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<nav[\s\S]*?<\/nav>|<header[\s\S]*?<\/header>|<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&#8216;|&#8217;|&apos;/g, "'").replace(/&#8220;|&#8221;|&quot;/g, '"')
    .replace(/&nbsp;/g, " ").replace(/&#\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const UA = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" };

export async function fetchWithTimeout(url, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { headers: UA, redirect: "follow", signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

// Detect an explicit numbered lineup in article text: at least 10 distinct
// "jersey-number Name" hits (e.g. "15 Aphelele Fassi" / "9. Grant Williams").
// Code-level ground truth for whether a teamsheet is actually available —
// the writer's judgement is checked against this, never trusted alone.
export function hasNumberedLineup(text) {
  const hits = String(text).match(/\b(1[0-5]|[1-9])[.\s]+(?=[A-Z][A-Za-zÀ-ž'’-]+\s+[A-Z])/g) || [];
  return new Set(hits.map((h) => parseInt(h, 10))).size >= 10;
}

// Code-side teamsheet parser — the deterministic fallback for when a numbered XV
// is verifiably in the pack but the writer model won't transcribe it (England +
// Argentina were "lineup in pack but NOT extracted" on 2026-07-14). Pulls
// "N Name" pairs directly and returns { starters, bench? } ONLY when all of 1-15
// are present; an incomplete parse yields null, honouring the same "never a
// partial / never reconstructed" contract the whole feature is built on.
const _PARTICLE = "(?:van|von|der|den|de|del|di|du|da|dos|le|la|el|bin|al)";
const _NAMEWORD = "[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.\\-]*";
// "N Name" — the name is 1-4 words (Capitalised, with optional lowercase
// particles), stopping at the next number, a club parenthetical or a delimiter.
const _LINEUP_RE = new RegExp(
  `\\b(\\d{1,2})[.\\)]?\\s+(${_NAMEWORD}(?:\\s+(?:${_PARTICLE}\\s+){0,2}${_NAMEWORD}){0,3})`,
  "g",
);
// A printed XV is compact (~700 chars for 15) and prints full names. Numbers
// scattered through prose satisfy neither — these two thresholds are what stops
// extractLineup inventing a squad (see the gates in extractLineup).
const MAX_XV_SPAN = 1200;
const MIN_FULL_NAMES = 13; // of 15 must be "First Last", not a bare word

// Trailing tokens that are list labels / page chrome, not part of a name.
const _NAME_STOP = /^(Replacements?|Reserves?|Bench|Substitutes?|Subs|Starters?|Captain|Coach|Date|Comments?|Share|Watch|Read|More|Related|News|Rugby|Team|Squad|XV|FT|HT|AEST|SAST|GMT|BST|CET|CEST|[A-Z]{2,})$/;

function _cleanName(raw) {
  const words = raw.replace(/[\s.,;:]+$/, "").replace(/\s+/g, " ").trim().split(" ");
  while (words.length > 1 && _NAME_STOP.test(words[words.length - 1])) words.pop();
  // Strip again: popping a trailing label ("… Steenekamp. Replacements") can
  // re-expose punctuation that was interior a moment ago.
  return words.join(" ").replace(/[\s.,;:]+$/, "");
}

export function extractLineup(text) {
  // Candidate "N Name" hits with their positions. Real articles carry numeric
  // noise (scoreboards, dates, nav) so we don't trust the whole page — we find
  // the tightest character-span window that contains all of 1-15, which is the
  // actual XV block, and read starters/bench from there (first mention wins).
  const cands = [];
  for (const m of String(text).matchAll(_LINEUP_RE)) {
    const no = parseInt(m[1], 10);
    const name = _cleanName(m[2]);
    if (no >= 1 && no <= 23 && name) cands.push({ no, name, idx: m.index });
  }

  // Minimum window over candidates covering distinct jerseys 1-15.
  const count = new Map();
  let have = 0, l = 0, best = null;
  for (let r = 0; r < cands.length; r++) {
    const nr = cands[r].no;
    if (nr <= 15) { count.set(nr, (count.get(nr) || 0) + 1); if (count.get(nr) === 1) have++; }
    while (have === 15) {
      const span = cands[r].idx - cands[l].idx;
      if (!best || span < best.span) best = { l, r, span, start: cands[l].idx, end: cands[r].idx };
      const nl = cands[l].no;
      if (nl <= 15) { count.set(nl, count.get(nl) - 1); if (count.get(nl) === 0) have--; }
      l++;
    }
  }
  if (!best) return null; // never a full XV present → honest blank, not a guess

  // Two gates against hallucinating a lineup out of prose. On 2026-07-15 the
  // parser shipped a fabricated Wales XV ("4 Can, 5 Tidy, 6 Got, 7 The") by
  // finding numbers beside capitalised sentence-openers. A printed XV is (a)
  // COMPACT — 15 players inside ~700 chars — and (b) made of REAL NAMES, i.e.
  // "First Last". Prose satisfies neither. A false positive is worse than a
  // blank card, so anything that fails these is discarded outright.
  if (best.span > MAX_XV_SPAN) return null;

  const byNo = new Map();
  for (const c of cands.slice(best.l, best.r + 1)) if (!byNo.has(c.no)) byNo.set(c.no, c.name);
  const starters = [];
  for (let n = 1; n <= 15; n++) starters.push({ no: n, name: byNo.get(n) });
  if (starters.filter((p) => p.name.includes(" ")).length < MIN_FULL_NAMES) return null;

  // Bench 16-23 immediately follows the starters block (within ~800 chars).
  const bench = [];
  for (let n = 16; n <= 23; n++) {
    const c = cands.find((c) => c.no === n && c.idx >= best.start && c.idx <= best.end + 800);
    if (c) bench.push({ no: n, name: c.name });
  }
  const sheet = { starters };
  if (bench.length) sheet.bench = bench;
  return sheet;
}

// Teamsheet precedence. The model's free-text transcription is the weak link:
// once SA's article fetch was repaired (2026-07-14) the writer produced the XV
// itself and shipped it with jerseys 4/5 and 11/14 swapped. extractLineup reads
// the jerseys verbatim from the article, so a successful code parse OVERRIDES
// the model rather than merely backfilling it. The model's sheet is kept only
// when no numbered XV can be parsed at all.
// Age-grade / non-senior sides print numbered XVs too, and a "Wales U20 team
// named" piece answers the same lineup query as the senior one — on 2026-07-15
// the parser lifted a Wales U20 side into the senior squad card. Never parse a
// lineup out of one of these.
const NON_SENIOR = /\b(u-?\d{2}|under[- ]?\d{2}|women|women's|academy|schools?|sevens|7s|development|barbarians)\b/i;

// ESPN's match summary carries the OFFICIAL announced lineup with jersey numbers
// — structured, keyless, uncapped debutants included, and EMPTY until a squad is
// actually named. It cannot fabricate an XV the way prose parsing can (which on
// 2026-07-15 invented "4 Can, 5 Tidy, 6 Got, 7 The" and lifted a U20 side), so
// it outranks every other source. Absence here is a truthful "not named yet".
export function espnTeamsheet(summary, teamName) {
  const entry = (summary?.rosters || []).find((r) => r?.team?.displayName === teamName);
  if (!entry) return null;
  const byNo = new Map();
  for (const p of entry.roster || []) {
    const no = parseInt(p?.jersey, 10);
    const name = p?.athlete?.displayName?.trim();
    if (!Number.isInteger(no) || no < 1 || no > 23 || !name) continue;
    if (!byNo.has(no)) byNo.set(no, name);
  }
  const starters = [];
  for (let n = 1; n <= 15; n++) {
    if (!byNo.has(n)) return null; // not named yet (or partial) → honest blank
    starters.push({ no: n, name: byNo.get(n) });
  }
  const bench = [];
  for (let n = 16; n <= 23; n++) if (byNo.has(n)) bench.push({ no: n, name: byNo.get(n) });
  const sheet = { starters };
  if (bench.length) sheet.bench = bench;
  return sheet;
}

export function resolveTeamsheet(modelSheet, lineupArticles = [], espnSheet = null) {
  // ESPN is authoritative; the prose parser and the model are fallbacks for when
  // it hasn't published yet.
  if (espnSheet) return { sheet: espnSheet, note: ", teamsheet from ESPN (official)" };
  const senior = (lineupArticles || []).filter((a) => !NON_SENIOR.test(a.title || ""));
  const parsed = senior.map((a) => extractLineup(a.text)).find(Boolean) || null;
  if (parsed) {
    const corrected = modelSheet && JSON.stringify(modelSheet) !== JSON.stringify(parsed);
    return { sheet: parsed, note: corrected ? ", teamsheet parsed in code (model transcription corrected)" : ", teamsheet parsed in code" };
  }
  if (modelSheet) return { sheet: modelSheet, note: ", teamsheet (model, unverified)" };
  return { sheet: null, note: "" };
}

// Fetch ordering: float likely team-selection headlines to the front so the
// article that prints the numbered XV always gets a body pulled. SA's XV was
// published but its run got "0 articles" (2026-07-14) because Bing ranked local
// outlets that fail to fetch above the planetrugby/rugbypass lineup piece, which
// then sat past the fetch cutoff. Array.sort is stable, so non-lineup items keep
// their recency order.
const _LINEUP_TITLE =
  /\b(team (named|to (face|play|meet)|announced)|side to (face|play)|xv to (face|play)|line[- ]?up|starting (xv|line)|name[ds]?\s+(his |the |their )?(side|team|xv)|team news)\b/i;

export function prioritiseByLineup(items) {
  return [...items].sort(
    (a, b) => (_LINEUP_TITLE.test(b.title) ? 1 : 0) - (_LINEUP_TITLE.test(a.title) ? 1 : 0),
  );
}

// The safeguard that was missing: which teams play inside the match-week window
// with no published squad. Pure so both the generator's end-of-run audit and the
// daily watchdog email share one definition (the old check warned only within
// 48h and only to the unread Actions log).
export function teamsheetGaps(fixtures, digests = {}, now = new Date(), windowMs = 5 * 24 * 60 * 60 * 1000) {
  const nowMs = now.getTime();
  const seen = new Set();
  const gaps = [];
  for (const f of Array.isArray(fixtures) ? fixtures : []) {
    const dt = Date.parse(f?.date) - nowMs;
    if (!(dt > 0 && dt < windowMs)) continue;
    for (const side of [f?.home, f?.away]) {
      const id = side?.id;
      if (id == null || seen.has(id)) continue;
      seen.add(id);
      if (!digests?.[id]?.teamsheet) gaps.push({ teamId: id, kickoff: f.date });
    }
  }
  return gaps;
}

// ESPN lineup retrieval. The Nations Championship is league 17567 (the same one
// the ratings harvester uses). Two hops: the scoreboard for the fixture's UTC
// date gives the event id, the summary gives the announced rosters. Summaries
// are cached per run — 6 events cover all 12 teams.
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/rugby/17567";
const _espnCache = new Map();

async function espnJson(url) {
  if (_espnCache.has(url)) return _espnCache.get(url);
  const res = await fetchWithTimeout(url);
  const json = res.ok ? await res.json() : null;
  _espnCache.set(url, json);
  return json;
}

export async function fetchEspnTeamsheet(teamName, fixtureDateISO) {
  try {
    if (!fixtureDateISO) return null;
    const ymd = new Date(fixtureDateISO).toISOString().slice(0, 10).replace(/-/g, "");
    const board = await espnJson(`${ESPN}/scoreboard?dates=${ymd}`);
    const event = (board?.events || []).find((e) =>
      (e?.competitions?.[0]?.competitors || []).some((c) => c?.team?.displayName === teamName),
    );
    if (!event) return null;
    const summary = await espnJson(`${ESPN}/summary?event=${event.id}`);
    return espnTeamsheet(summary, teamName);
  } catch {
    return null; // ESPN is best-effort; the prose fallback still applies
  }
}

// The WIDENER (docs/adr/0001 in the app repo). The publisher spine sets the
// agenda; this catches what its five-outlet roster misses, and for teams the
// roster does not cover it is the only source at all — Japan and Fiji drew 0 of
// 99 spine headlines on 2026-07-20.
//
// ONE query, team-anchored. The previous three were all anchored on the NEXT
// FIXTURE'S OPPONENT, which made a team's biggest current story structurally
// unreachable unless it happened to concern that opponent, and two of the three
// hunted numbered lineups for a feature that is switched off
// (PUBLISH_TEAMSHEETS). That is why the 2026-07-20 Bok edition led with the log
// table while the press led with Erasmus on Feinberg-Mngomezulu's fitness.
// Exported for build-storylines.mjs, which widens each fixture's pack with the
// same search (its argument is then a query, as in resolveLadder's re-check).
export async function fetchTeamNews(teamName) {
  const queries = [`${teamName} rugby news`];
  const seen = new Set();
  const items = [];
  // Two passes: Bing's RSS intermittently returns empty (cost NZ its edition
  // on 2026-07-11); one retry after a pause rescues the transient case.
  for (let pass = 0; pass < 2 && !items.length; pass++) {
    if (pass) await sleep(10000);
    for (const query of queries) {
      try {
        const res = await fetchWithTimeout(`https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss`);
        if (!res.ok) continue;
        for (const item of parseRss(await res.text())) {
          const k = item.title.toLowerCase();
          if (!seen.has(k)) {
            seen.add(k);
            items.push(item);
          }
        }
      } catch {
        // timeout — next query / next pass
      }
    }
  }
  // The widener is best-effort. An empty Bing response is no longer fatal —
  // the spine pool carries the edition. It WAS fatal when Bing was the only
  // source (it cost NZ its edition on 2026-07-11).
  // League stories are dropped here as well as in buildShortlist, because
  // the storyline rung's re-check search hands these items to the writer
  // without a shortlist.
  // Women's stories too (dropOffCode): the app is men's 15s.
  return dropOffCode(items).slice(0, NEWS_ITEMS).map((item, n) => ({
    title: item.title,
    link: item.link,
    desc: item.desc,
    date: item.date,
    feedId: "search",
    feedName: "Web search",
    // Search results sit BELOW the spine on position: a hit ranked third by Bing
    // is not the editorial signal that third in Planet Rugby's feed is.
    position: n + 12,
  }));
}

// Build the source pack for one team: spine pool + widener, ranked into a
// shortlist, with article bodies for the top candidates.
//
// The writer may only lead with something on this shortlist. That constraint is
// the point of the redesign, not a detail — handed an unranked pack, a cheap
// model retreats to the safest thing in the prompt (the fixture, the log), which
// is what three days of style notes failed to fix.
// `resolveLadder` is an optional async callback the CALLER supplies, invoked
// only when the day reads Quiet. It exists because rungs 2 and 3 of the
// quiet-day ladder (Storyline backlog, data edition) need the backlog file, the
// match archive and a live re-check search — all I/O this function has no
// business owning. It returns { rung, block } or null.
export async function buildSourcePack(teamId, teamName, now, pool = [], resolveLadder = null) {
  let widened = [];
  try {
    widened = await fetchTeamNews(teamName);
  } catch {
    // Spine-only is a perfectly good pack; carry on.
  }
  const shortlist = buildShortlist([...pool, ...widened], teamId, now);
  const quiet = isQuiet(shortlist);
  const ladder = quiet && resolveLadder ? await resolveLadder(shortlist) : null;

  // Bodies for the top candidates only. The old code fetched every headline and
  // re-sorted for numbered lineups (prioritiseByLineup) — dead weight while
  // teamsheets are paused, and it pushed the actual story down the pack.
  const articles = [];
  for (const candidate of shortlist.slice(0, NEWS_ARTICLES)) {
    try {
      const a = await fetchWithTimeout(candidate.link);
      if (!a.ok) continue;
      const full = htmlToText(await a.text());
      if (full.length > 400) articles.push({ title: candidate.title, url: a.url, text: full.slice(0, ARTICLE_CHARS) });
    } catch {
      // paywalled/slow publishers just drop out of the pack
    }
  }

  const bodies = articles.map((a, n) => `### Article ${n + 1}: ${a.title}\n(${a.url})\n${a.text}`);
  const pack = `## Source pack — today's coverage (your ONLY factual sources)

You have no web access. The shortlist and articles below are your entire fact
sheet. Every factual claim in your edition must trace to this pack or to the
trusted app data. If the pack doesn't cover something, say so honestly rather
than guessing; never invent or assume "no news".

Quotes: quotation marks are a verbatim contract — only use words that appear
inside quotation marks in the pack, character for character. If the pack only
paraphrases what someone said, paraphrase too, without quote marks.

Where the pack is silent, attribute the silence to the COVERAGE — "no coverage
of that in today's press" — never to reality ("the camp is clean", "everyone is
available"). You know what was reported, not what is true in camp. Never pad an
edition with unsourced routine ("recovery protocols", "training intensity") to
fill space.

## Today's shortlist${ladder ? " — background only" : " — lead with ONE of these"}

Candidates marked NEW broke since the previous edition and sit above
BACKGROUND ones whatever their score; within each group they are ranked by how
much the rugby press is making of the story: corroboration across outlets
first, then where the outlet placed it, then how fresh it is.${ladder ? `

**Nothing here cleared the bar today, so do NOT lead from this list.** It is
printed only so you know what was available. Your instructions are in the
section below, and they override the shortlist rule.` : ` **You must lead with one of these candidates.** Pick the one a fan
would text a mate about — not the most routine one, and not the league table.
Record which you picked in the \`lead\` field.`}

${renderShortlist(shortlist)}
${quiet && !ladder ? `
**Coverage of this team is thin today.** Write the best real story on the
shortlist, shorter and plainer than usual, and do not inflate it.

NEVER write ABOUT the thinness. The reader does not know or care what our news
cycle looked like — references to the day, the week, the volume of coverage or
the state of the sport are meta-commentary and are banned outright: no "on a
quiet Monday of reflection", no "today's quiet French rugby landscape", no
"with the window wrapped up". Open on the story itself.
` : ""}
${ladder ? `\n${ladder.block}\n` : ""}
${bodies.join("\n\n")}`;

  return {
    pack, shortlist, quiet, ladder,
    articleCount: articles.length, poolCount: pool.length, widenedCount: widened.length,
  };
}

// ---- Gemini provider (free tier) ----------------------------------------------
//
// Flash is cheaper than Sonnet but sloppier, so every edition passes a second
// fact-check call (fresh context, same source pack) before it's accepted, with
// one bounded revision loop. Worst case 4 calls/team = 48/day, well inside the
// free quota; a ~7s pause between calls respects the free-tier RPM cap.

export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash";
const GEMINI_URL = (model) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const GEMINI_PAUSE_MS = 7000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Free-tier traffic is shed first under load (503) and rate-limited hard
// (429). Retry with backoff, then fall back down the flash family — a sibling
// model beats a failed edition.
const GEMINI_FALLBACKS = [
  GEMINI_MODEL,
  "gemini-3-flash-preview",
  "gemini-3.1-flash-lite",
  // Added 2026-07-25 after measurement: the run was completing on what used
  // to be the LAST rung every single day, so a bad afternoon on
  // 3.1-flash-lite would have taken the whole digest down with nothing left
  // to fall to. This rung exists to be the spare, not to be used.
  //
  // Every entry above was re-verified against the live API on 2026-07-25, and
  // the obvious older-generation choice for this slot, gemini-2.5-flash-lite,
  // was rejected: it answers 404 "no longer available to new accounts". A
  // fallback that 404s is worse than no fallback, because it burns the retry
  // ladder before failing.
  "gemini-3.5-flash-lite",
]; // ordered best -> most available
// Sticky start index: once a model serves a request, later calls skip straight
// to it instead of re-burning the retry ladder on a throttled sibling.
let geminiStickyIdx = 0;

// Per-model call tally, so a run can SAY how much of the ladder it burned
// (map #198). Measured 2026-07-25 across four consecutive scheduled runs:
// gemini-3.5-flash and gemini-3-flash-preview exhausted on EVERY one, and
// every digest completed on gemini-3.1-flash-lite — the last rung. The
// standing comment "worst case 4 calls/team = 48/day, well inside the free
// quota" was describing call VOLUME, which is fine; the constraint is
// AVAILABILITY, and there is currently no rung left below the one serving us.
const geminiTally = new Map(); // model -> { ok, 429, 503, other }
const bump = (model, key) => {
  const row = geminiTally.get(model) ?? { ok: 0, 429: 0, 503: 0, other: 0 };
  row[key] = (row[key] ?? 0) + 1;
  geminiTally.set(model, row);
};

// { rows, servedBy, onLastRung } — servedBy is the model that answered the
// most calls, which after the sticky fallback is the one that carried the run.
export function geminiUsage() {
  const rows = [...geminiTally.entries()].map(([model, r]) => ({ model, ...r }));
  const served = rows.filter((r) => r.ok > 0).sort((a, b) => b.ok - a.ok)[0] ?? null;
  return {
    rows,
    servedBy: served?.model ?? null,
    totalCalls: rows.reduce((n, r) => n + r.ok, 0),
    totalRejections: rows.reduce((n, r) => n + r[429] + r[503] + r.other, 0),
    onLastRung: served?.model === GEMINI_FALLBACKS[GEMINI_FALLBACKS.length - 1],
  };
}

export function resetGeminiUsage() {
  geminiTally.clear();
  geminiStickyIdx = 0;
}

// A request the model takes and never answers. Node waits five minutes for the
// first byte and then throws a bare "fetch failed", which nothing retried: from
// 18 to 29 Dec 2026 that cost fifteen editions, each 5 minutes after its last
// log line, and a team without a later run that day kept yesterday's news. So
// a request gets its own limit (a whole edition's two calls usually take 35
// seconds), and no answer, or a dropped connection, is tried again like a 503:
// twice on a model, then on the next one, four times in all, so a service that
// is really down costs a team about nine minutes and not the whole ladder.
export const GEMINI_ANSWER_MS = 120_000;
const NO_ANSWER_PER_MODEL = 2;
const NO_ANSWER_IN_ALL = 4;

export async function geminiCall(apiKey, prompt, { fetchFn = fetch, wait = sleep, answerMs = GEMINI_ANSWER_MS } = {}) {
  const waits = [15000, 45000];
  let lastErr;
  let silent = 0;
  for (let mi = geminiStickyIdx; mi < GEMINI_FALLBACKS.length; mi++) {
    const model = GEMINI_FALLBACKS[mi];
    let silentHere = 0;
    for (let attempt = 0; attempt <= waits.length; attempt++) {
      await wait(GEMINI_PAUSE_MS);
      let res, body;
      try {
        res = await fetchFn(GEMINI_URL(model), {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] }),
          signal: AbortSignal.timeout(answerMs), // covers reading the body too
        });
        body = res.ok ? await res.json() : await res.text();
      } catch (e) {
        bump(model, "other");
        lastErr = new Error(`gemini(${model}) no answer: ${String(e?.cause?.code ?? e?.message ?? e).slice(0, 120)}`);
        silent++;
        silentHere++;
        if (silent >= NO_ANSWER_IN_ALL) throw lastErr;
        if (silentHere >= NO_ANSWER_PER_MODEL || attempt === waits.length) break;
        console.warn(`  ${lastErr.message}, retrying in ${waits[attempt] / 1000}s`);
        await wait(waits[attempt]);
        continue;
      }
      if (res.ok) {
        geminiStickyIdx = mi;
        bump(model, "ok");
        return (body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("\n");
      }
      bump(model, res.status === 429 || res.status === 503 ? String(res.status) : "other");
      lastErr = new Error(`gemini(${model}) ${res.status}: ${body.slice(0, 200)}`);
      if (res.status !== 429 && res.status !== 503) throw lastErr;
      if (attempt < waits.length) {
        console.warn(`  gemini(${model}) ${res.status}, retrying in ${waits[attempt] / 1000}s`);
        await wait(waits[attempt]);
      }
    }
    console.warn(`  ${model} exhausted, trying next model`);
  }
  throw lastErr;
}

// The checker's rugby-league bullet, shared with the fixture storylines'
// checker (build-storylines.mjs) so the two can never drift apart.
export const LEAGUE_CHECK_RULE = `- a rugby league story (Rugby League World Cup, NRL, Kangaroos, Kumuls,
  Kiwi Ferns, Jillaroos), labelled as league or not. The app is rugby union
  only, so this fails even when the pack reports the story accurately and
  the draft says it is league. There is no union World Cup, men's or
  women's, in 2026 (the women's tournament was in August and September 2025;
  the men's opens Fri 1 Oct 2027), so a story about a World Cup played in
  2026 (a match, squad, debut or place in it) is rugby league;`;

// The checker gets the same trusted data and source pack the writer had, in a
// fresh context — its job is to catch claims the pack doesn't actually support.
// checkerNotes: standing calibration notes maintained by the post-run tuner
// (editorial/checker-notes.md) — the lever that keeps strictness balanced.
export function buildFactCheckPrompt(params, digest, sourcePack, checkerNotes = "") {
  const notesBlock = checkerNotes
    ? `\n\n## Standing calibration notes (from previous runs' reviews — follow them)\n${checkerNotes}`
    : "";
  return `You are the fact-checker for **${params.MASTHEAD}**, a daily ${params.TEAM_NAME}
rugby briefing. Today is ${params.DAY_NAME} ${params.DATE_LONG}. Below is a draft edition.${notesBlock}

## Trusted app data (the draft must not contradict this)
- Next fixture: ${params.HOME_TEAM} v ${params.AWAY_TEAM}, ${params.ROUND}.
- Log: ${params.TEAM_NAME} are ${params.RANK} of 12 — P${params.P} W${params.W} D${params.D} L${params.L}, PF ${params.PF}, PA ${params.PA}, PD ${params.PD}.
- Last result: ${params.LAST_RESULT}.
- World Rugby rankings: ${params.WORLD_RANKINGS}.
- Results in the last year: ${params.RECENT_RESULTS}.

${sourcePack}

## Draft edition
${JSON.stringify(digest, null, 2)}

## Your job
Check every factual claim in the draft against the source pack and trusted
data above. **Only material errors fail an edition** — a reader must be
misinformed for you to flag it. Material errors:
- an invented fact: a claim (selection, injury, result, record, milestone)
  nothing in the pack supports, or that a source contradicts;
- a wrong number, score, name or attribution (check against trusted data);
- words inside quotation marks that are not character-for-character in the
  pack (an accurate paraphrase WITHOUT quote marks is fine and never an issue);
- a rumour or expectation asserted as settled fact;
- stale news presented as this week's development;
- a world ranking, rating, recent form or head-to-head run that the trusted
  data contradicts, even when an article in the pack says it (the article is
  older than the data), or a run of results that leaves out a later meeting
  listed in the trusted data;
- a story about women's rugby or sevens, labelled or not — the app is
  men's 15s only (check the pack: if the sources say Red Roses, women, WXV,
  Black Ferns, Wallaroos, Fijiana or sevens, the story fails);
- a story about an age-grade side (U20) or a club whose heading or first
  sentence does not say so — the app is men's internationals by default;
${LEAGUE_CHECK_RULE}
- a \`teamsheet\` entry (name or jersey number) that does not match an explicit
  numbered lineup printed in the pack, or a teamsheet included when the pack
  prints no numbered lineup at all (each wrong name/number is one issue).

Do NOT flag — these are never issues:
- honest absence statements attributed to the coverage ("no fresh injury news
  in today's coverage") when the pack is indeed silent on the topic;
- accurate paraphrase, compression or reordering of source prose;
- tense/deixis adjustments ("this weekend" rendered as "today" when the dates
  agree), synonyms, or stylistic word choices;
- opinion, colour and tactical reading;
- anything you would describe as "technically true but could be phrased
  closer to the source";
- claims drawn from the TRUSTED APP DATA (log position, points, records, last
  result) — trusted data needs no corroboration from the pack, and a pack
  article contradicting trusted data is a defect of the pack, not the draft;
- disagreements BETWEEN pack sources: if ANY pack source supports the draft's
  version of a claim, the claim passes — prefer the most recent and most
  specific article; never fail a draft for a conflict among its own sources;
- incompleteness: a true fact the draft left out (a fourth debutant, an
  unexplained points system) is not an error.

Teamsheet rule: if the draft's teamsheet matches ANY explicit numbered lineup
printed in the pack, it passes in full. If sources print conflicting lineups,
flag ONLY the specific disputed entries (severity "minor", fix = the most
recent lineup article's version) — never fail the whole edition over a
disputed jersey.

One more rule: **the source pack is the authority.** If the draft accurately
reflects what the pack says, it passes — even if you suspect the pack itself
is wrong about the real world. You are checking draft-against-pack, not
pack-against-reality, except that the trusted app data beats the pack. The other
exception is the rugby league rule above: a
league story fails however faithfully the draft reflects the pack.

## Output — strict JSON, nothing else
{"issues": [{"kicker": "<section kicker>", "claim": "<the claim>", "problem": "<what is wrong>", "fix": "<corrected wording, or 'cut'>", "severity": "material" | "minor"}]}
severity "material" = a reader would be misinformed (invented fact, wrong
number/score/name, fake verbatim quote, stale news as fresh). severity
"minor" = everything else (phrasing preferences, incompleteness, could-be-
closer-to-source). When unsure, or when your reasoning contains "however" /
"actually" / "while not strictly false", the severity is "minor". Empty
issues array if the draft is clean.`;
}

// ---- the quiet-day ladder ------------------------------------------------------
//
// Rung 1 (news) is handled by the shortlist and never reaches here. This walks
// the two rungs below it, in order, and returns the prompt block for whichever
// answers first — or null, which lands the edition on the honest bottom rung
// ("no coverage today"). See docs/adr/0002 in the app repo.
//
// The Storyline rung re-checks relevance with a LIVE SEARCH on the storyline's
// subject rather than trusting any stored date. That is the whole design: a
// date can only tell you a thread is old, while a search tells you what
// happened to it — and a thread that resolved yesterday is usually a better
// edition than the open question was.
async function resolveLadder(ctx, teamId, params, now) {
  const { backlog, archive, rankingStats } = ctx;

  const storyline = pickStoryline(backlog, teamId, now);
  if (storyline) {
    let freshItems = [];
    try {
      freshItems = await fetchTeamNews(recheckQuery(storyline, params.TEAM_NAME));
    } catch {
      // A failed re-check is not a failed edition: the writer is told plainly
      // that the search returned nothing and must not dress the stored headline
      // up as today's news.
    }
    ctx.used.push({ teamId, storylineId: storyline.id });
    return {
      rung: "storyline",
      storyline,
      freshCount: freshItems.length,
      block: renderStorylineEdition(storyline, freshItems, params.TEAM_NAME),
    };
  }

  const teamCode = TEAMS[teamId]?.code;
  const edition = buildDataEdition({
    teamCode,
    teamName: params.TEAM_NAME,
    games: archive?.games?.[teamCode],
    rankingStats: rankingStats?.teams?.[teamCode],
    // The opponent NAME, never a code — four of Fiji's eleven archived games
    // carry a null opponentCode (docs/adr/0002).
    nextOpponent: params.TEAM_NAME === params.HOME_TEAM ? params.AWAY_TEAM : params.HOME_TEAM,
    dateISO: params.DATE_ISO,
  });
  if (edition) {
    return { rung: "data", angle: edition.angle, block: renderDataEdition(edition, params.TEAM_NAME) };
  }
  return null;
}

// Code gate: a women's edition is a material failure whatever the checker
// thinks (the app is men's 15s; sevens is left to the checker, see WOMENS). Read from the kicker, the heading
// and the body's first sentence, which is where a lead names its subject; a
// men's story can mention the women's side further down.
export function offCodeIssues(digest) {
  return (digest?.sections || []).flatMap((s) => {
    const first = String(s?.body || "").split(/(?<=[.!?])\s/)[0];
    return isWomens(`${s?.kicker ?? ""} ${s?.heading ?? ""} ${first}`)
      ? [{ kicker: s?.kicker, claim: s?.heading, severity: "material",
          problem: "women's rugby story: the app is men's 15s only",
          fix: "lead with a men's 15s story instead, or write a shorter men's edition" }]
      : [];
  });
}

export function withCodeGate(check, digest, rankings = null) {
  const extra = [...offCodeIssues(digest), ...rankingIssues(digest, rankings, TEAMS)];
  if (!extra.length) return check;
  return { verdict: "fail", issues: [...extra, ...(check?.issues || [])] };
}

// The verdict is computed here, not trusted from the model: only material
// issues fail an edition (Flash's own global verdicts contradicted its
// per-issue reasoning in testing). Minor issues are dropped.
export function parseVerdict(raw) {
  if (!raw || typeof raw !== "object") return { verdict: "fail", issues: [{ problem: "checker returned no JSON" }] };
  const all = Array.isArray(raw.issues) ? raw.issues.filter((i) => i && typeof i === "object") : [];
  const issues = all.filter((i) => i.severity === "material");
  return { verdict: issues.length ? "fail" : "pass", issues };
}

// ---- lead gate: a BACKGROUND lead while NEW candidates sit above it ---------
//
// The commonest defect in the daily reviews (Oct-Nov 2026): the writer leads
// with an older story (an appointment, a pundit column, a 'no regrets' quote)
// while the shortlist carries a NEW one about the team. The review kept
// re-proposing "lead with the NEW item" as a standing note — about six
// wordings since mid-October, each pushed out of the 8-note list within days —
// and the grade never moved. The shortlist already says which items are NEW,
// and the draft says which one it led with, so this is checked here instead.
//
// Pure. Returns null when the lead is fine (NEW, untagged, or no NEW item on
// offer), else the chosen candidate and the NEW ones it passed over.
export function findPassedOverNew(digest, shortlist = []) {
  const n = digest?.lead?.candidate;
  const chosen = Number.isInteger(n) ? shortlist[n - 1] : null;
  if (!chosen || chosen.fresh !== false) return null;
  const fresh = shortlist
    .map((s, i) => ({ n: i + 1, title: s?.title ?? "", fresh: s?.fresh }))
    .filter((s) => s.fresh === true);
  return fresh.length ? { chosen: { n, title: chosen.title ?? "" }, fresh: fresh.slice(0, 3) } : null;
}

export function buildLeadFeedback(passed, teamName) {
  const list = passed.fresh.map((s) => `- #${s.n} (NEW): ${s.title}`).join("\n");
  return `## Your lead is BACKGROUND while NEW candidates sit above it — reconsider
You led with #${passed.chosen.n} (BACKGROUND): ${passed.chosen.title}
The shortlist has fresher items:
${list}
Lead with the highest of these that is genuinely about ${teamName} (its squad,
selection, result, injury or coach) and that you have not already reported.
Keep #${passed.chosen.n} ONLY if every NEW item fails that test (it is about another
team, a club derby, opinion with no news, or a story already run), and then
say which test it failed in \`lead.why\`. Keep every rule from the brief: only
facts the pack supports, one section, strict JSON. Output the complete JSON again.`;
}

// ---- lead gate: another team's story while the team has its own ----------
//
// The other half of "badly chosen" (3 Nov 2026: Italy led with the Springbok
// XV while "Azzurri bring in ex-Pumas playmaker" sat at #1). The shortlist
// marks a story another team owns (ownership() in news-sources.mjs); leading
// with one while the team has a story of its own earns the same single
// redraft as a BACKGROUND lead. Checked first: a fresh rival story is the
// worse defect of the two. Pure; null when the lead is fine.
export function findOtherTeamLead(digest, shortlist = []) {
  const n = digest?.lead?.candidate;
  const chosen = Number.isInteger(n) ? shortlist[n - 1] : null;
  if (!chosen?.otherTeam) return null;
  const own = shortlist
    .map((s, i) => ({ n: i + 1, title: s?.title ?? "", fresh: s?.fresh, otherTeam: s?.otherTeam }))
    .filter((s) => !s.otherTeam);
  return own.length
    ? { kind: "other-team", chosen: { n, title: chosen.title ?? "", otherTeam: chosen.otherTeam }, own: own.slice(0, 3) }
    : null;
}

export function buildOtherTeamFeedback(found, teamName) {
  const list = found.own
    .map((s) => `- #${s.n}${s.fresh === true ? " (NEW)" : s.fresh === false ? " (BACKGROUND)" : ""}: ${s.title}`)
    .join("\n");
  return `## Your lead is ${found.chosen.otherTeam}'s story, not ${teamName}'s — reconsider
You led with #${found.chosen.n}: ${found.chosen.title}
The shortlist marks it as ANOTHER TEAM'S STORY. These are about ${teamName}:
${list}
Lead with the best of these: prefer a NEW one, and skip any you have already
reported. Keep #${found.chosen.n} ONLY if every one of them fails (women's,
sevens, league, already reported), and then lead from ${teamName}'s side
(what it means for ${teamName}), naming that test in \`lead.why\`. Keep every
rule from the brief: only facts the pack supports, one section, strict JSON.
Output the complete JSON again.`;
}

// `trace`, when given, is filled in as the edition is written: the exact
// first-draft writer prompt, the first draft, its first fact-check verdict and
// the revision count. Record only. It changes nothing this function returns or
// publishes, and it is filled even when the edition then fails (the prompt is
// recorded before any model call). The news shadow test (news-shadow.mjs)
// replays the recorded prompt on a paid model; main() passes a trace only when
// DIGEST_PROMPTS_DIR is set.
export async function generateEdition(calls, data, teamId, now, editorNotes, checkerNotes = "", pool = [], ladderCtx = null, recentRuns = [], trace = null) {
  const params = buildParams(data, teamId, now, ladderCtx?.archive?.games?.[TEAMS[teamId]?.code], ladderCtx?.pulse, recentRuns, ladderCtx?.rankings);
  const { pack, shortlist, quiet, ladder, articleCount, poolCount, widenedCount } =
    await buildSourcePack(teamId, params.TEAM_NAME, now, pool, ladderCtx ? () => resolveLadder(ladderCtx, teamId, params, now) : null);
  const notesBlock = editorNotes
    ? `\n\n## Standing editor notes (distilled from previous editions' reviews — follow them)\n${editorNotes}`
    : "";
  // What this tab's reader has already been shown: the published edition
  // plus the recent run reports' leads (novelty.mjs). Goes into the prompt as
  // a rule, and is what the novelty gate below holds the draft to.
  const previous = previousLeadsFor(data, recentRuns, teamId, params.TEAM_NAME);
  const reportedBlock = renderAlreadyReported(previous);
  const prompt = `${fillTemplate(TEMPLATE, params)}${notesBlock}${reportedBlock ? `\n\n${reportedBlock}` : ""}\n\n${pack}`;
  if (trace) Object.assign(trace, { dateISO: params.DATE_ISO, prompt, shortlist, quiet, ladder });

  const draft = async (feedback) => {
    const text = await calls.writer(feedback ? `${prompt}\n\n${feedback}` : prompt);
    const raw = extractJson(text);
    const { ok, digest, errors } = validateDigest(raw, { dateISO: params.DATE_ISO });
    if (!ok) throw new Error(`invalid edition: ${errors.join("; ")} | tail: …${text.slice(-200).replace(/\s+/g, " ")}`);
    return digest;
  };

  const factCheck = async (d) =>
    withCodeGate(parseVerdict(extractJson(await calls.checker(buildFactCheckPrompt(params, d, pack, checkerNotes)))), d, ladderCtx?.rankings);

  const MAX_REVISIONS = 2;
  const issueList = (issues) => issues
    .map((i) => `- [${i.kicker ?? "?"}] ${i.claim ?? ""}: ${i.problem ?? ""} → ${i.fix ?? "cut"}`)
    .join("\n");

  let digest = await draft();
  if (trace) trace.firstDraft = digest;
  let check = await factCheck(digest);
  if (trace) trace.firstCheck = { verdict: check.verdict, materialIssues: check.issues.length };
  let revisions = 0;

  while (check.verdict !== "pass" && revisions < MAX_REVISIONS) {
    revisions++;
    const feedback = `## Fact-check failures in your previous draft — fix all of these
${issueList(check.issues)}
Rewrite the full edition. Drop or soften any claim the source pack does not
support. If a quote was flagged, either use the exact verbatim wording the
fact-checker cites or remove the quotation marks and paraphrase — do not
re-word a quote a third way. Output the complete JSON again.`;
    digest = await draft(feedback);
    check = await factCheck(digest);
  }

  if (check.verdict !== "pass") {
    // Last resort before failing the team: a maximally conservative rewrite.
    // Plainer copy that ships beats colourful copy that doesn't.
    revisions++;
    const feedback = `## STRICT MODE — your drafts kept failing fact-check. Final attempt.
Unresolved issues:
${issueList(check.issues)}
Rewrite the edition with zero flair: remove every flagged claim entirely, use
no quotation marks anywhere, no records or streaks, no assumptions about
availability or camp mood. Drop the "teamsheet" field entirely. State only
what headlines and articles in the source pack plainly report, plus the
trusted app data. Bodies may run short (around 50 words). Output the complete
JSON again.`;
    digest = await draft(feedback);
    check = await factCheck(digest);
  }
  if (trace) trace.revisions = revisions;
  if (check.verdict !== "pass") {
    const remaining = check.issues.map((i) => i.problem).join("; ");
    throw new Error(`fact-check failed after ${revisions} revisions: ${remaining}`);
  }

  // Lead gate (findPassedOverNew above): a BACKGROUND lead with NEW items on
  // offer earns ONE redraft, fact-checked like any other. If the writer keeps
  // its lead (it may: the NEW items can be about someone else) or the redraft
  // fails, the first draft stands and the note says so.
  // The other-team gate (findOtherTeamLead) runs first, with the same one
  // redraft; a lead can't trip both, so at most one redraft per edition.
  let leadNote = "";
  const other = ladder ? null : findOtherTeamLead(digest, shortlist);
  const passed = ladder || other ? null : findPassedOverNew(digest, shortlist);
  const gate = other
    ? { found: other, feedback: buildOtherTeamFeedback(other, params.TEAM_NAME), stillBad: findOtherTeamLead, kept: "kept-other-team" }
    : passed
      ? { found: passed, feedback: buildLeadFeedback(passed, params.TEAM_NAME), stillBad: findPassedOverNew, kept: "kept-background" }
      : null;
  if (gate) {
    try {
      const alt = await draft(gate.feedback);
      const altCheck = await factCheck(alt);
      if (altCheck.verdict !== "pass") {
        leadNote = `, lead=${gate.kept} (redraft failed fact-check)`;
      } else if (gate.stillBad(alt, shortlist)) {
        digest = alt; // the writer reconsidered and gave its reason in lead.why
        leadNote = `, lead=${gate.kept} (${(alt.lead?.why ?? "no reason").slice(0, 80)})`;
      } else {
        digest = alt;
        leadNote = `, lead=revised #${gate.found.chosen.n}→#${alt.lead?.candidate ?? "?"}`;
      }
    } catch (e) {
      leadNote = `, lead=${gate.kept} (redraft unusable: ${e.message.slice(0, 60)})`;
    }
  }
  if (trace) trace.leadGate = gate ? leadNote.slice(2) : null;

  // Novelty gate. The prompt has already said "not these again"; this is the
  // deterministic check that the writer listened, because on 23-25 Sep 2026
  // it did not — three Springbok editions, one story. Same story as a recent
  // lead → ONE revision asking for a different lead (fact-checked like any
  // draft). Still the same after that → publish anyway, flagged REPEAT_LEAD:
  // a repeat beats a blank tab, and the flag is what makes it visible in the
  // log, the run report, the daily email and the watchdog.
  //
  // Ladder editions are exempt: a storyline or data edition is written to a
  // brief the code chose, and "pick a different lead" means nothing there.
  const asStory = (d) => ({
    heading: d.sections?.[0]?.heading ?? "",
    body: d.sections?.[0]?.body ?? "",
    link: d.lead ? shortlist[d.lead.candidate - 1]?.link ?? null : null,
  });
  let repeat = null;
  let noveltyRevised = false;
  let noveltyNote = "";
  if (!ladder && previous.length) {
    repeat = findRepeat(asStory(digest), previous);
    if (repeat) {
      try {
        const alt = await draft(buildNoveltyFeedback(repeat));
        const altCheck = await factCheck(alt);
        if (altCheck.verdict === "pass") {
          digest = alt;
          noveltyRevised = true;
          repeat = findRepeat(asStory(alt), previous);
        } else {
          noveltyNote = "; novelty revision failed fact-check, kept the first draft";
        }
      } catch (e) {
        noveltyNote = `; novelty revision unusable (${e.message.slice(0, 80)}), kept the first draft`;
      }
    }
  }
  const novelty = !previous.length
    ? "novelty=n/a (no previous edition)"
    : ladder
      ? "novelty=n/a (ladder edition)"
      : repeat
        ? `novelty=REPEAT_LEAD (${repeat.reason} vs ${repeat.entry.date ?? "previous"})`
        : noveltyRevised
          ? "novelty=revised (first draft repeated a recent lead)"
          : "novelty=new";

  // Teamsheet: only ESPN's official XV, and only when teamsheets are published.
  //
  // The pack-scanning half of this is GONE with the old retrieval — the source
  // pack no longer fetches every headline looking for a printed numbered lineup
  // (prioritiseByLineup / hasNumberedLineup / LINEUP_SCAN_CHARS), because that
  // machinery served a feature switched off since 2026-07-15 and it pushed the
  // day's actual story down the pack. If PUBLISH_TEAMSHEETS is ever flipped back
  // on, lineup scanning has to be re-added to buildSourcePack — flipping the
  // flag alone now yields ESPN-only squads, not the prose fallback.
  let sheetNote = "";
  if (PUBLISH_TEAMSHEETS) {
    const espnSheet = await fetchEspnTeamsheet(params.TEAM_NAME, params.KICKOFF_ISO);
    const resolved = resolveTeamsheet(digest.teamsheet, [], espnSheet);
    sheetNote = resolved.note;
    if (resolved.sheet) digest = { ...digest, teamsheet: resolved.sheet };
  }

  // Attribution. Agreed mitigation for leaning the product on a five-outlet
  // spine we have no relationship with: name the outlet in the card. Derived
  // from the candidate the writer actually led with, never from the model — it
  // would guess, and a wrong byline is worse than none.
  //
  // GUARDED ON THE LADDER: on a quiet day the writer is told to ignore the
  // shortlist, but it may still emit a `lead` number out of habit. Indexing the
  // shortlist with it would then byline an outlet the edition was NOT written
  // from — precisely the wrong-byline failure this block exists to avoid. A
  // ladder edition takes its attribution from the rung, or none at all.
  if (ladder?.rung === "storyline") {
    // Written from a live re-check search plus the remembered sources, so the
    // honest attribution is the storyline's own outlet.
    const outlet = ladder.storyline?.sources?.[0]?.feedName;
    if (outlet) digest = { ...digest, source: { name: outlet } };
  } else if (!ladder) {
    const chosen = digest.lead ? shortlist[digest.lead.candidate - 1] : null;
    if (chosen?.feedName && chosen.feedId !== "search") {
      digest = { ...digest, source: { name: chosen.feedName } };
    }
  }
  // A data edition is written from the app's own match data and gets NO source
  // — naming an outlet would be a straight falsehood. See the note in the PR:
  // the app's fallback line still reads "written from published team news",
  // which is wrong for this rung and wants a one-line app-side fix.
  if (ladder) digest = { ...digest, rung: ladder.rung };

  const lead = digest.lead ? `, led with #${digest.lead.candidate}` : ", NO lead recorded";
  const rungNote = ladder
    ? `, LADDER=${ladder.rung}${ladder.rung === "storyline" ? ` (recheck: ${ladder.freshCount} hits)` : ` (${ladder.angle})`}`
    : "";
  return {
    digest,
    pack,
    shortlist,
    quiet,
    ladder,
    repeatLead: repeat ? { date: repeat.entry.date ?? null, heading: repeat.entry.heading, reason: repeat.reason } : null,
    noveltyRevised,
    note: `${shortlist.length} candidates (${poolCount} pooled, ${widenedCount} searched), ${articleCount} articles${lead}${quiet ? ", QUIET" : ""}${rungNote}, fact-checked${revisions ? ` after ${revisions} revision(s)` : ""}${leadNote}, ${novelty}${noveltyNote}${sheetNote}`,
  };
}

// ---- post-run editorial review -------------------------------------------------
//
// After the day's editions are written, one review call grades the batch on
// facts, quality and sourcing, and may propose up to 2 standing notes for the
// writer prompt. Notes accumulate in editorial/editor-notes.md (newest first,
// capped) so the prompt tunes itself gradually and every change is in git.

const NOTES_FILE = join(ROOT, "editorial", "editor-notes.md");
const REVIEWS_DIR = join(ROOT, "editorial", "reviews");
const MAX_NOTES = 8;

export function buildReviewPrompt(editions, dateISO, world = [], worldDropped = [], { feeds = [], candidates = [] } = {}) {
  const hasWorld = world.length > 0 || worldDropped.length > 0;
  const sourcesBlock = feeds.length ? renderCandidatesForReview(feeds, candidates) : "";
  const blocks = editions.map(({ team, digest, shortlist = [], quiet = false, ladder = null }) => {
    const candidates = shortlist.length
      ? shortlist.map((s, n) => {
        // The writer saw the NEW / BACKGROUND tag (news-sources.mjs
        // renderShortlist); without it here the review reads the fresh-first
        // order as "not sorted by score" and files that every day (11 Oct 2026).
        const tag = typeof s.fresh === "boolean" ? `${s.fresh ? "NEW" : "BACKGROUND"} · ` : "";
        return `  ${n + 1}. [${tag}score ${s.score}${s.corroboration > 1 ? `, ${s.corroboration} outlets` : ""}] ${s.title}`;
      }).join("\n")
      : "  (none — the press carried nothing about this team today)";
    const led = digest.lead ? `led with #${digest.lead.candidate}: "${digest.lead.why}"` : "did not record a pick";

    // A ladder edition was written under DIFFERENT instructions — the writer was
    // told explicitly not to lead from the shortlist. Reviewing it against the
    // shortlist would mark it down for obeying its brief, which is the same
    // "critic cannot see the input" failure this whole review block exists to
    // fix (docs/adr/0002).
    if (ladder) {
      const brief = ladder.rung === "storyline"
        ? `STORYLINE EDITION. The press had nothing today, so this returned to an open thread from the backlog:
    subject   : ${ladder.storyline.subject}
    stays open: ${ladder.storyline.resolution}
    a fresh search on that subject returned ${ladder.freshCount} result(s), and the
    writer was told to lead with whatever that search showed — including the
    thread having resolved, which is a BETTER edition, not a failure.`
        : `DATA EDITION. The press had nothing and the backlog was dry, so this was
    written from the app's own match data on the "${ladder.angle}" angle. It is
    meant to read as a plain stat-desk note, NOT as a news story.`;
      return `### ${team} — LADDER: ${ladder.rung.toUpperCase()}
What retrieval offered:
${candidates}
  (nothing here cleared the salience bar, so the writer was instructed NOT to lead from it)
The writer's actual brief: ${brief}
Published edition:
${JSON.stringify({ ...digest, lead: undefined }, null, 1)}`;
    }

    return `### ${team}${quiet ? " — QUIET DAY" : ""}
What retrieval offered:
${candidates}
The writer ${led}.
Published edition:
${JSON.stringify({ ...digest, lead: undefined }, null, 1)}`;
  });

  return `You are the reviewing editor for a suite of daily rugby team briefings
(men's international rugby, all competitions). Below are today's editions (${dateISO}).

For each team you are shown THREE things: the ranked shortlist retrieval offered
the writer, which candidate the writer chose and why, and what it published.
Candidates marked NEW broke since the previous edition and are listed above
BACKGROUND ones whatever their score; within each group the list is ranked by
score. Do not report that ordering as a defect.

${blocks.join("\n\n")}

## Classify before you prescribe

Every weak edition is one of three things, and they need OPPOSITE fixes:

- **RETRIEVAL-STARVED** — the shortlist was empty, thin, or all match reports.
  The writer had nothing and did the best available. Nothing the writer could
  have done differently would have helped.
- **BADLY-CHOSEN** — the shortlist held a genuinely interesting story and the
  writer led with a duller one, or buried the interesting one in the body.
- **LADDER EDITION** — the block above says "LADDER: STORYLINE" or
  "LADDER: DATA". These were written to a DIFFERENT brief: the writer was told
  not to lead from the shortlist at all. Judge them ONLY on their own terms —
  a data edition should read as a plain, correctly-bounded stat note, and a
  storyline edition should reflect what its re-check search actually found.
  **Never criticise a ladder edition for being less exciting than a news
  edition, and never fault it for not leading with a shortlist candidate** —
  it was explicitly forbidden from doing so. If a data edition reads thin, that
  is the format working as designed, not a defect. Judge the FACTS and the
  PROSE; a note about it being "low-impact" is noise the writer cannot act on.

You MUST classify each weak edition before commenting on it. **A note for the
WRITER may only address a BADLY-CHOSEN defect or a craft defect (heading, prose,
structure).** Never write a writer note about a retrieval famine: telling a
writer to stop saying "no fresh injury news" when the pack genuinely contained
none does not conjure news, it licenses invention. That exact note ran for three
days in July 2026 and produced fabricated "recovery protocols" copy.

Retrieval problems go in \`source_notes\` instead, which humans read — they are
not injected into any prompt.
${sourcesBlock ? `
${sourcesBlock}
` : ""}
## Review criteria
1. **Facts**: internal contradictions between editions (two teams describing
   the same match differently), impossible claims, hedges masquerading as facts.
2. **Choice**: did the writer lead with the best story on offer? Is the kicker
   about the right team? A story that merely MENTIONS this team is not a story
   about it.
3. **Quality**: flat or repetitive headings, filler, manufactured hype, name
   echoes. A heading must name someone and say what happened.
4. **Sources**: invented colour presented as reported fact, missing attribution.
5. **Labelling**: the app is MEN'S 15s rugby. An edition about women's rugby
   or sevens is a choice defect whatever its labelling (the code gate should
   have stopped it; say so if one got through). Any edition about an
   age-grade team or a club must say so in its heading and first sentence.

${hasWorld ? `## Around the world — the roundup closing every edition

Every edition also ends with this roundup (each reader sees it minus their own
nation). Its brief: at most four back-page headlines of ≤12 words, each cut
from that nation's briefing above and adding nothing to it; only stories a
fan of ANOTHER team would text a mate about (results, trophies, selection
bombshells, key injuries, coaches hired/sacked/banned); opinion pieces never;
the same men's-by-default labelling rule as the editions.

Published:
${world.length ? world.map((h) => `- ${h.team}: ${h.text}`).join("\n") : "- (nothing — every line was removed or the writer offered none)"}
${worldDropped.length ? `
Removed before publication by the code gate or the roundup fact-checker, with
the reason (these did NOT reach readers — judge the writer's selection and
labelling on them, not the published roundup's facts):
${worldDropped.map((d) => `- ${d.team}: "${d.text}" — ${d.problem}`).join("\n")}` : ""}

Judge it on facts (does each line say only what its briefing says?),
selection (did the right stories make the cut, is an opinion piece in it, is
a big result missing?) and register (headline, not sentence; ≤12 words; no
hype). Labelling is checked in code before publication: a women's/U20 line
always carries its label, and a MEN'S line carries none by design — never
fault a men's line for not saying "men's". Notes for the roundup go in
\`world_notes\`, never in \`prompt_notes\`.

` : ""}## Output — strict JSON, nothing else
{
  "report": "<markdown, max 300 words: today's grade (A-F), the 2-3 most important observations with one example each. Say how many editions were retrieval-starved vs badly-chosen.${hasWorld ? " End with one short paragraph headed 'Around the world' grading the roundup." : ""}>",
  "prompt_notes": ["<up to 2 short imperative notes for the WRITER prompt, addressing CHOICE or CRAFT defects seen in MULTIPLE editions. Empty array if today's weakness was retrieval.>"],
  "source_notes": ["<up to 2 notes about RETRIEVAL for human readers — which teams the press ignored, which outlets are missing, whether the ranking mis-ordered. Empty array if retrieval was fine.>"]${sourcesBlock ? `,
  "source_candidates": [{ "outlet": "<publication name>", "homepage": "<https://… its front page>", "teams": ["<tracked team it covers>"], "why": "<one sentence: the gap it fills, from today's editions>" }]` : ""}${hasWorld ? `,
  "world_notes": ["<up to 2 short imperative notes for the ROUNDUP prompt — selection, labelling or register defects in today's roundup. Empty array if it was fine.>"]` : ""}
}
Only propose a prompt note for a defect visible in MULTIPLE editions; one-off
slips don't earn a standing rule. The writer's brief ALREADY carries these as
permanent rules, so never propose a note that restates them (report a breach in
\`report\` instead): lead with a NEW reported event about the team over
BACKGROUND, opinion or a story that only mentions it (a BACKGROUND lead with
NEW items on offer, and a lead marked ANOTHER TEAM'S STORY while the team has
its own, are also re-drafted in code); attribute opinion to its
pundit or outlet; the heading claims only what the body supports; don't
restate the heading; end on a sourced fact, no generic closer; never describe
what the coverage lacks. Notes must work WITHIN the format contract —
every edition is a single section: a short topical kicker, one heading of 10-12
words, one 55-90 word paragraph — so never propose adding sections or consulting
resources the writer doesn't have (its only inputs are the shortlist, the source
pack and the app data).`;
}

// Standing notes expire. Without this the file only ever grows: it reached eight
// entries in nine days in July 2026, several of them restating the same fix in
// slightly different words, and a note for a defect that was long since fixed
// kept steering the writer anyway. A rule that still matters gets re-proposed
// and its date refreshed; one that doesn't, ages out.
export const NOTE_TTL_DAYS = 14;

export function expireNotes(lines, dateISO, ttlDays = NOTE_TTL_DAYS) {
  const today = Date.parse(`${dateISO}T00:00:00Z`);
  return lines.filter((line) => {
    const stamp = line.match(/_\(added (\d{4}-\d{2}-\d{2})\)_/)?.[1];
    if (!stamp) return true; // hand-written note, never auto-expired
    const age = (today - Date.parse(`${stamp}T00:00:00Z`)) / 86_400_000;
    return Number.isNaN(age) ? true : age < ttlDays;
  });
}

// A re-proposed note replaces its older twin rather than sitting beside it —
// that duplication is how "stop saying no fresh injury news" ended up in the
// file three times in three days.
export function dedupeNotes(lines) {
  // Word-set overlap, not a prefix: the review rewords the TAIL of a repeated
  // note ("…filler sentences" vs "…filler sentences entirely"), so a fixed-length
  // prefix key treats twins as distinct. Newest wins — earlier entries in the
  // list are the fresher ones.
  const words = (line) =>
    new Set(
      line.replace(/_\(added \d{4}-\d{2}-\d{2}\)_/, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3),
    );
  const overlap = (a, b) => {
    if (!a.size || !b.size) return 0;
    let shared = 0;
    for (const w of a) if (b.has(w)) shared++;
    return shared / Math.min(a.size, b.size);
  };
  const kept = [];
  for (const line of lines) {
    const w = words(line);
    if (kept.some((k) => overlap(w, k.words) >= 0.75)) continue;
    kept.push({ line, words: w });
  }
  return kept.map((k) => k.line);
}

// Standing notes for the ROUNDUP prompt, kept by the same review. Separate
// file from the writer's notes because the two prompts have different jobs:
// a note about headline length is noise to the edition writer, and vice versa.
const WORLD_NOTES_FILE = join(ROOT, "editorial", "world-notes.md");
const MAX_WORLD_NOTES = 4;

async function loadWorldNotes() {
  try {
    return (await readFile(WORLD_NOTES_FILE, "utf8")).split("\n").filter((l) => l.startsWith("- ")).join("\n");
  } catch {
    return "";
  }
}

async function reviewRun(call, editions, dateISO, world = [], worldDropped = [], { sources = null } = {}) {
  const hasWorld = world.length > 0 || worldDropped.length > 0;
  const raw = extractJson(await call(buildReviewPrompt(editions, dateISO, world, worldDropped, sources ?? {})));
  if (!raw || typeof raw.report !== "string") throw new Error("review returned no usable JSON");
  const clean = (list) => (Array.isArray(list) ? list : []).filter((n) => typeof n === "string" && n.trim()).slice(0, 2);
  const notes = clean(raw.prompt_notes);
  // Retrieval findings are for humans, never for the writer prompt — the writer
  // cannot fix a famine, it can only paper over one.
  const sourceNotes = clean(raw.source_notes);
  const worldNotes = hasWorld ? clean(raw.world_notes) : [];
  // Outlets the review thinks the spine is missing. Recorded as candidates,
  // probed daily, never added to the spine by code (source-candidates.mjs).
  const proposed = (Array.isArray(raw.source_candidates) ? raw.source_candidates : [])
    .filter((c) => c && typeof c === "object" && typeof c.outlet === "string" && typeof c.homepage === "string")
    .slice(0, 3);

  const { mkdir } = await import("node:fs/promises");
  await mkdir(REVIEWS_DIR, { recursive: true });
  const sourceBlock = sourceNotes.length ? `\n\n## Retrieval notes (not injected into any prompt)\n${sourceNotes.map((n) => `- ${n.trim()}`).join("\n")}\n` : "";
  await writeFile(join(REVIEWS_DIR, `${dateISO}.md`), `# Digest review — ${dateISO}\n\n${raw.report}\n${sourceBlock}`);

  let existing = [];
  try {
    existing = (await readFile(NOTES_FILE, "utf8")).split("\n").filter((l) => l.startsWith("- "));
  } catch {
    // first run: no notes file yet
  }
  const merged = dedupeNotes([
    ...notes.map((n) => `- ${n.trim()} _(added ${dateISO})_`),
    ...expireNotes(existing, dateISO),
  ]).slice(0, MAX_NOTES);
  const expired = existing.length - expireNotes(existing, dateISO).length;
  await writeFile(
    NOTES_FILE,
    `# Standing editor notes\n\nInjected into the writer prompt daily; curated by the post-run review.\nNotes age out after ${NOTE_TTL_DAYS} days unless re-earned. Prune freely.\n\n${merged.join("\n")}\n`,
  );

  // Roundup notes: same expiry and dedupe, own file, own cap. Only touched
  // when a roundup was actually reviewed — a day without one must not age
  // the notes out early.
  if (hasWorld) {
    let prior = [];
    try {
      prior = (await readFile(WORLD_NOTES_FILE, "utf8")).split("\n").filter((l) => l.startsWith("- "));
    } catch {
      // first run
    }
    const mergedWorld = dedupeNotes([
      ...worldNotes.map((n) => `- ${n.trim()} _(added ${dateISO})_`),
      ...expireNotes(prior, dateISO),
    ]).slice(0, MAX_WORLD_NOTES);
    await writeFile(
      WORLD_NOTES_FILE,
      `# Standing roundup notes\n\nInjected into the "Around the world" prompt daily; curated by the post-run review.\nNotes age out after ${NOTE_TTL_DAYS} days unless re-earned. Prune freely.\n\n${mergedWorld.join("\n")}\n`,
    );
  }
  return { notes, sourceNotes, worldNotes, expired, proposed };
}

const CHECKER_NOTES_FILE = join(ROOT, "editorial", "checker-notes.md");
const MAX_CHECKER_NOTES = 4;

// A calibration note may narrow WHAT the checker flags; it may never tell the
// checker to pass a draft because of how many times it has been submitted,
// or "regardless" of anything. By 2026-09-25 the file held six variants of
// "always pass the draft on the third submission" — the tuner had, in
// effect, switched the checker off for every third draft, and a checker
// that passes whatever comes third cannot catch a repeated or wrong story.
export const FORBIDDEN_CHECKER_NOTE =
  /\b(first|second|third|final|last|any|every|mandatory)\s+(submission|attempt|draft|revision|pass)\b|\balways pass\b|\bpass (the|a|any) draft\b|\bregardless\b|\bwhatever\b/i;

export function isForbiddenCheckerNote(line) {
  return FORBIDDEN_CHECKER_NOTE.test(String(line || ""));
}

// The notes that are allowed to reach the checker: not forbidden, not
// expired (same 14-day TTL as the writer's notes — a calibration for a
// defect long since fixed keeps steering the checker otherwise), not a
// re-worded twin of another. Applied at READ time as well as at write time,
// so a hand-edit is never needed to get a bad note out of the prompt.
export function curateCheckerNotes(lines, dateISO) {
  return dedupeNotes(expireNotes(lines.filter((l) => !isForbiddenCheckerNote(l)), dateISO)).slice(0, MAX_CHECKER_NOTES);
}

async function loadCheckerNotes(dateISO) {
  try {
    const lines = (await readFile(CHECKER_NOTES_FILE, "utf8")).split("\n").filter((l) => l.startsWith("- "));
    return curateCheckerNotes(lines, dateISO).join("\n");
  } catch {
    return "";
  }
}

// Post-run CHECKER tuner (mirrors the writer's editor-notes loop): when
// editions failed fact-check, one call reviews the failure reasons against the
// calibration contract — accuracy is non-negotiable, but a checker that blocks
// good editions is also a defect. It may propose up to 2 standing notes for
// the CHECKER prompt; notes live in editorial/checker-notes.md (newest first,
// capped) so every calibration change is in git.
export function buildCheckerTunePrompt(failures, publishedCount, existingNotes) {
  const lines = failures.map((f) => `- ${f.team}: ${f.reason}`).join("\n");
  return `You calibrate the FACT-CHECKER of a suite of 12 daily rugby team
briefings. The writer drafts each edition from a pack of same-day news; the
fact-checker passes or fails it. A failed edition means the app shows
YESTERDAY'S briefing — so a wrong pass misinforms readers, and a wrong fail
hides fresh, accurate news. Target: publish 10+/12 daily while never passing
an invented fact, wrong number/name, or fake quote.

Today the checker passed ${publishedCount}/12. The failures and the checker's
stated reasons:
${lines}

${existingNotes ? `Current standing calibration notes:\n${existingNotes}` : "No standing calibration notes yet."}

## Your job
Judge each failure reason: was it a LEGITIMATE block (draft asserted something
no source supports, wrong name/number, fake verbatim quote) or an OVER-STRICT
block (claim came from trusted app data; sources conflicting with each other;
incompleteness; phrasing preference; demanding corroboration the contract does
not require)? For recurring over-strict patterns, propose up to 2 short
imperative notes for the CHECKER prompt that would prevent them, e.g.
"A log-points claim matching the trusted app data is never an issue, even if
no pack article mentions points." Never propose weakening the invented-fact,
wrong-number or fake-quote rules.

A note must name the specific claim TYPE the checker is over-flagging. It
must NEVER tell the checker to pass a draft because of how many times it has
been submitted (no "on the third submission", no "final attempt"), nor to
pass "regardless" of anything — such a note switches the checker off, and
it will be discarded unread.

## Output — strict JSON, nothing else
{"assessment": "<max 120 words: which failures were legitimate vs over-strict>",
 "checker_notes": ["<up to 2 notes, or empty array>"]}`;
}

async function checkerTuneRun(call, failures, publishedCount, dateISO) {
  const existing = await loadCheckerNotes();
  const raw = extractJson(await call(buildCheckerTunePrompt(failures, publishedCount, existing)));
  if (!raw || typeof raw.assessment !== "string") throw new Error("checker tuner returned no usable JSON");
  const proposed = (Array.isArray(raw.checker_notes) ? raw.checker_notes : [])
    .filter((n) => typeof n === "string" && n.trim())
    .slice(0, 2);
  const rejected = proposed.filter((n) => isForbiddenCheckerNote(n));
  const notes = proposed.filter((n) => !isForbiddenCheckerNote(n));
  if (rejected.length) console.warn(`checker tuner: discarded ${rejected.length} forbidden note(s): ${rejected.join(" | ")}`);
  const { appendFile, mkdir } = await import("node:fs/promises");
  await mkdir(REVIEWS_DIR, { recursive: true });
  await appendFile(join(REVIEWS_DIR, `${dateISO}.md`), `\n## Checker calibration — ${dateISO}\n\n${raw.assessment}\n`);
  if (notes.length) {
    const prior = existing ? existing.split("\n") : [];
    const merged = curateCheckerNotes([...notes.map((n) => `- ${n.trim()} _(added ${dateISO})_`), ...prior], dateISO);
    await writeFile(
      CHECKER_NOTES_FILE,
      `# Standing checker calibration notes\n\nInjected into the fact-check prompt daily; curated by the post-run tuner.\nNotes age out after ${NOTE_TTL_DAYS} days unless re-earned, and a note that passes a draft by submission count or "regardless" is discarded. Prune freely.\n\n${merged.join("\n")}\n`,
    );
  }
  return { notes, assessment: raw.assessment, rejected };
}

async function loadEditorNotes() {
  try {
    return (await readFile(NOTES_FILE, "utf8")).split("\n").filter((l) => l.startsWith("- ")).join("\n");
  } catch {
    return "";
  }
}

// ---- entrypoint --------------------------------------------------------------

export async function main({ dryRun = false } = {}) {
  const data = JSON.parse(await readFile(OUT, "utf8"));
  const now = new Date();

  if (dryRun) {
    // Plumbing check without an API call: print one filled prompt, with the
    // "already reported" block the live run would carry.
    const params = buildParams(data, 467, now);
    const reported = renderAlreadyReported(previousLeadsFor(data, await readRecentRunReports(), 467, params.TEAM_NAME));
    console.log(`${fillTemplate(TEMPLATE, params)}${reported ? `\n\n${reported}` : ""}`);
    return { dryRun: true };
  }

  // Models: model-router.mjs decides which model answers each role from the
  // keys at hand and the DIGEST_*_MODEL repository variables. With both keys
  // set, Haiku 5.5 writes and fact-checks, Sonnet 5.5 reviews, and Gemini's
  // free ladder is the fallback for every Anthropic call and the home of the
  // two housekeeping calls. With one key, everything runs on that provider.
  // Skip cleanly when neither key is set.
  const geminiKey = process.env.GEMINI_API_KEY;
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (!geminiKey && !anthropicKey) {
    console.log("GEMINI_API_KEY / ANTHROPIC_API_KEY not set — skipping digest generation");
    return { skipped: "no-key" };
  }
  const { plan, warnings: planWarnings } = modelPlan(process.env, { gemini: !!geminiKey, anthropic: !!anthropicKey });
  for (const w of planWarnings) console.warn(`::warning::${w}`);
  let client = null;
  if (ROLES.some((r) => plan[r] && plan[r] !== "gemini")) {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    client = new Anthropic({ timeout: REQUEST_TIMEOUT_MS });
  }
  const { calls, tally } = await buildCallers({
    plan,
    geminiCall: geminiKey ? (prompt) => geminiCall(geminiKey, prompt) : null,
    client,
  });
  console.log(`models: ${describePlan(plan)}${geminiKey ? ` (gemini ladder from ${GEMINI_MODEL}${client ? ", as fallback" : ""})` : ""}`);

  // Writer inputs for the news shadow test, filled only when DIGEST_PROMPTS_DIR
  // names a directory outside the repo (writerInputsDir). Recording only.
  const promptsDir = writerInputsDir(process.env.DIGEST_PROMPTS_DIR);
  if (process.env.DIGEST_PROMPTS_DIR && !promptsDir.dir) console.warn(`writer inputs off: ${promptsDir.reason}`);
  let writerTraces = null;
  // What was already reported (novelty.mjs). Read once; the published
  // editions in `data` are the other half of it.
  const recentRuns = await readRecentRunReports();
  console.log(`recent run reports: ${recentRuns.map((r) => r.date).join(", ") || "none"}`);
  const editorNotes = await loadEditorNotes();
  if (editorNotes) console.log(`standing editor notes:\n${editorNotes}`);
  const checkerNotes = await loadCheckerNotes(sydneyDateParts(now).DATE_ISO);
  if (checkerNotes) console.log(`standing checker notes:\n${checkerNotes}`);
  // The spine pool, harvested hourly (harvest-news.yml). Read ONCE and shared
  // across all 12 teams — it is one file covering every team, which is the
  // whole reason the publisher spine replaced 36 per-team queries.
  const pool = await readNewsPool();
  console.log(`news pool: ${pool.length} items`);
  // Quiet-day ladder context, read once and shared. `used` collects the
  // storylines that actually carried an edition, so their use counts are
  // incremented AFTER the run — incrementing at pick time would burn a
  // storyline on a team whose edition later failed fact-check.
  const ladderCtx = {
    backlog: await readBacklog(),
    archive: await readJsonOrNull(join(ROOT, "team-events-archive.json")),
    // The full-time pulse archive: how each side's fans in the app took a
    // result. Null when the file isn't there yet; nothing depends on it.
    pulse: await readJsonOrNull(join(ROOT, "editorial", "pulse.json")),
    rankingStats: await readJsonOrNull(join(ROOT, "ranking-stats.json")),
    // Today's rankings: a trusted line for writer and checker, and the code
    // gate's yardstick (trusted-form.mjs).
    rankings: await readJsonOrNull(join(ROOT, "rankings.json")),
    // Carried here rather than closed over: the backlog refresh at the end of
    // main() reads it from here.
    pool,
    used: [],
  };
  console.log(`storyline backlog: ${ladderCtx.backlog.length} open`);
  if (promptsDir.dir) writerTraces = {};
  const generateFor = (teamId) => generateEdition(
    calls, data, teamId, now, editorNotes, checkerNotes, pool, ladderCtx, recentRuns,
    writerTraces ? (writerTraces[teamId] = {}) : null,
  );
  // Plain prompt → text for the roundup (write and check on one model).
  const callModel = calls.world;

  const generated = {};
  const retrieval = {}; // shortlist + quiet flag per team, for the review
  const failed = [];
  for (const teamId of Object.keys(TEAMS).map(Number)) {
    try {
      const { digest, note, shortlist = [], quiet = false, ladder = null, repeatLead = null, noveltyRevised = false } = await generateFor(teamId);
      generated[teamId] = digest;
      retrieval[teamId] = { shortlist, quiet, ladder, repeatLead, noveltyRevised };
      console.log(`${TEAMS[teamId].name}: ok (${digest.edition}${note ? `, ${note}` : ""})`);
    } catch (e) {
      failed.push({ team: TEAMS[teamId].name, reason: e.message.slice(0, 300) });
      console.warn(`${TEAMS[teamId].name}: FAILED — ${e.message}`);
    }
  }

  if (Object.keys(generated).length === 0) {
    console.error("every edition failed — leaving nations.json untouched");
    process.exitCode = 1;
    return { failed };
  }
  {
    const repeated = Object.keys(retrieval).filter((id) => retrieval[id].repeatLead);
    const revised = Object.keys(retrieval).filter((id) => retrieval[id].noveltyRevised && !retrieval[id].repeatLead);
    console.log(
      `novelty gate: ${repeated.length} REPEAT_LEAD` +
        (repeated.length ? ` (${repeated.map((id) => TEAMS[id]?.name ?? id).join(", ")})` : "") +
        `, ${revised.length} revised to a new lead` +
        (revised.length ? ` (${revised.map((id) => TEAMS[id]?.name ?? id).join(", ")})` : ""),
    );
  }

  // "Around the world": one call over today's fact-checked editions, appended
  // to each of them as a second section (world-roundup.mjs). A failure here
  // never costs an edition — the story still ships, only the roundup is
  // missing, and the run log says so.
  let world = [];
  let worldDropped = [];
  try {
    // An edition that repeats a recent lead was already offered to the
    // roundup the day it was new; it is not a candidate again.
    const repeats = new Set(Object.keys(retrieval).filter((id) => retrieval[id].repeatLead).map(Number));
    const candidates = roundupCandidates(TEAMS, generated, { skip: repeats });
    const roundup = await worldRoundup(callModel, extractJson, candidates, sydneyDateParts(now).DATE_ISO, {
      notes: await loadWorldNotes(),
      previous: previousWorldLines(recentRuns),
    });
    world = roundup.highlights;
    worldDropped = roundup.dropped;
    const repeated = world.filter((h) => h.repeat);
    console.log(
      `around the world: ${world.length} of ${candidates.length} nations cleared the bar` +
        (world.length ? ` (${world.map((h) => h.team).join(", ")})` : "") +
        (repeats.size ? `; ${repeats.size} repeat-lead edition(s) not offered (${[...repeats].map((id) => TEAMS[id]?.name ?? id).join(", ")})` : "") +
        (repeated.length ? `; REPEAT_LINE: ${repeated.map((h) => `${h.team} (as on ${h.repeat.date})`).join(", ")}` : "") +
        (roundup.checked ? ", fact-checked" : ", UNCHECKED") +
        (roundup.revised ? " after 1 revision" : "") +
        (roundup.unused?.length ? `; ${roundup.unused.length} more passed but sat below the cut` : "") +
        (worldDropped.length ? `; dropped: ${worldDropped.map((d) => `${d.team} "${d.text}" — ${d.problem}`).join(" | ")}` : ""),
    );
  } catch (e) {
    console.warn(`around the world roundup failed (editions unaffected): ${e.message.slice(0, 200)}`);
  }

  // Re-read before writing: the refresh cron may have republished nations.json
  // during the ~minutes this run spent on 12 API calls.
  const fresh = JSON.parse(await readFile(OUT, "utf8"));
  fresh.digests = mergeDigests(fresh.digests, attachWorldSections(generated, world, TEAMS));
  if (!PUBLISH_TEAMSHEETS) fresh.digests = stripTeamsheets(fresh.digests);
  fresh.digests = stripLeads(fresh.digests);
  fresh.counts = { ...(fresh.counts || {}), digests: Object.keys(fresh.digests).length };
  const payload = JSON.stringify(fresh, null, 2);
  await writeFile(OUT, payload);
  // The CDN serves the site-ROOT nations.json; the workflow used to be the only
  // thing mirroring it, so a local run published squads nobody could see
  // (2026-07-11, the RSA teamsheet). Write both copies here, unconditionally.
  await writeFile(join(ROOT, "nations.json"), payload);
  console.log(`wrote ${Object.keys(generated).length}/12 editions${failed.length ? ` (failed: ${failed.map((f) => f.team).join(", ")})` : ""}`);

  // Persist what retrieval offered each team. In-memory it dies with the run,
  // and it is the only record of WHY an edition reads the way it does — the
  // daily email reports from it, and it is the first thing to look at when a
  // team goes bland.
  // What the run actually cost in model calls, per model (map #198). Printed
  // every run so the answer is never a guess again — and so a shift in which
  // rung carries the load is visible the day it happens rather than after an
  // outage. The run report carries the same so the watchdog can alert on it.
  // Written now so a crash later still leaves a report, and rewritten once
  // the review and tuner have run so their calls are counted too (the 11 Oct
  // report had no Sonnet row because this ran before the review).
  const usage = geminiUsage();
  const paid = tally.summary();
  const servedBy = plan.writer !== "gemini" ? plan.writer : usage.servedBy;
  await writeRunReport(now, generated, retrieval, failed, world, worldDropped, {
    model: buildModelBlock({ plan, usage, paid }),
  });
  logSpend(plan, usage, paid, "after publication");
  // After publication, like the run report: a failure here never costs an
  // edition, and nothing written here reaches nations.json.
  if (writerTraces) {
    try {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(promptsDir.dir, { recursive: true });
      const inputs = buildWriterInputs({
        dateISO: sydneyDateParts(now).DATE_ISO,
        generatedAt: now.toISOString(),
        provider: plan.writer === "gemini" ? "gemini" : "anthropic",
        servedBy,
        traces: writerTraces,
        generated,
        failed,
      });
      await writeFile(join(promptsDir.dir, WRITER_INPUTS_FILE), JSON.stringify(inputs));
      console.log(`writer inputs for the news shadow test: ${inputs.teams.length} team(s) in ${promptsDir.dir} (not committed)`);
    } catch (e) {
      console.warn(`writer inputs not written (editions unaffected): ${e.message}`);
    }
  }
  if (plan.writer === "gemini" && usage.onLastRung) {
    console.log(
      "::warning::The digest completed on the LAST rung of the model ladder. " +
        "Every rung above it was exhausted, so there is no spare left: if this model sheds " +
        "traffic too, the run fails. Free-tier calls stay $0 — the constraint is availability, " +
        "not cost.",
    );
  }

  // Refresh the Storyline backlog for TOMORROW's quiet teams.
  //
  // Runs after publishing, and never fails the run: the editions are already
  // written by this point, and a backlog that misses a day costs one quiet-day
  // rung, not an edition. Same reasoning as the email step being
  // continue-on-error — nothing after publication may cost what was published.
  if (calls.extract) {
    try {
      // Only storylines that actually carried a published edition are charged a
      // use — a team that failed fact-check keeps its thread for tomorrow.
      const today = sydneyDateParts(now).DATE_ISO;
      let backlog = ladderCtx.backlog;
      for (const { teamId, storylineId } of ladderCtx.used) {
        if (generated[teamId]) backlog = markUsed(backlog, storylineId, today);
      }
      const before = backlog.length;
      backlog = await extractBacklog(calls.extract, ladderCtx.pool, backlog, now, today);
      await writeBacklog(backlog, now);
      console.log(`storyline backlog: ${before} → ${backlog.length} open`);
    } catch (e) {
      console.warn(`storyline backlog refresh failed (editions unaffected): ${e.message.slice(0, 200)}`);
    }
  }

  // Teamsheet coverage audit across the whole match week (unions name teams from
  // early in the week — SA's 2026-07-14 XV was out 4 days pre-kickoff, but the
  // old 48h window stayed silent). Loud on purpose; the daily watchdog turns the
  // same evaluator into an email so a gap can't hide in the Actions log.
  // Skip the coverage audit while teamsheets are paused — otherwise every named
  // XV reads as a "gap" and the daily watchdog would alert on the feature we
  // deliberately turned off (see PUBLISH_TEAMSHEETS).
  const gaps = PUBLISH_TEAMSHEETS ? teamsheetGaps(fresh.fixtures, fresh.digests, now) : [];
  for (const g of gaps) {
    console.warn(`⚠️ TEAMSHEET GAP: ${TEAMS[g.teamId]?.name ?? g.teamId} play ${g.kickoff} but no squad is published`);
  }

  // Post-run editorial review: grade the batch, persist the report, let it add
  // standing notes to tomorrow's writer prompt, and collect the news outlets
  // it proposes (source-candidates.mjs; probed daily, adopted by hand). A
  // review failure never fails the run — the editions are already published.
  if (calls.review && Object.keys(generated).length) {
    try {
      const dateISO = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
      const editions = Object.entries(generated).map(([id, digest]) => ({
        team: TEAMS[id].name,
        digest,
        ...(retrieval[id] ?? {}),
      }));
      const candidates = await readCandidates();
      const { notes, sourceNotes, worldNotes, expired, proposed } = await reviewRun(calls.review, editions, dateISO, world, worldDropped, {
        sources: { feeds: FEEDS, candidates },
      });
      console.log(
        `review written (editorial/reviews/${dateISO}.md)` +
          `${notes.length ? `; new prompt notes: ${notes.join(" | ")}` : "; no new prompt notes"}` +
          `${sourceNotes.length ? `; retrieval notes: ${sourceNotes.join(" | ")}` : ""}` +
          `${worldNotes.length ? `; roundup notes: ${worldNotes.join(" | ")}` : ""}` +
          `${expired ? `; ${expired} note(s) aged out` : ""}` +
          (() => {
            const row = tally.summary().rows.find((r) => r.model === plan.review);
            return row ? `; review cost US$${row.costUSD.toFixed(4)} (in ${row.input}, out ${row.output})` : "";
          })(),
      );
      if (proposed.length) {
        const { added, ignored } = await addCandidates(candidates, proposed, dateISO, FEEDS);
        console.log(
          `source candidates: ${added.length} new (${added.map((c) => c.outlet).join(", ") || "none"})` +
            `${ignored.length ? `; ${ignored.length} ignored (${ignored.join("; ")})` : ""}`,
        );
      }
    } catch (e) {
      console.warn(`review step failed (editions unaffected): ${e.message}`);
    }
    // Checker tuner: only fact-check failures teach it anything (rss/network
    // failures are not calibration signals).
    const checkFails = failed.filter((f) => /fact-check failed/i.test(f.reason));
    if (checkFails.length && calls.tune) {
      try {
        const dateISO = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
        const { notes } = await checkerTuneRun(calls.tune, checkFails, Object.keys(generated).length, dateISO);
        console.log(notes.length ? `checker calibration notes added: ${notes.join(" | ")}` : "checker calibration reviewed; no new notes");
      } catch (e) {
        console.warn(`checker tuner failed (editions unaffected): ${e.message}`);
      }
    }
  }

  // The final model block: the review and the checker tuner spent after the
  // first report was written. Same report, same path; a failure here changes
  // nothing that was published.
  try {
    const finalUsage = geminiUsage();
    const finalPaid = tally.summary();
    if (finalPaid.calls !== paid.calls || finalUsage.totalCalls !== usage.totalCalls) {
      await writeRunReport(now, generated, retrieval, failed, world, worldDropped, {
        model: buildModelBlock({ plan, usage: finalUsage, paid: finalPaid }),
      });
      logSpend(plan, finalUsage, finalPaid, "final, incl. review");
    }
  } catch (e) {
    console.warn(`final model block not written (editions unaffected): ${e.message}`);
  }

  return { generated: Object.keys(generated).length, failed };
}

// The run report's `model` block: who served the run and what it cost, per
// model. `servedBy` names the writer when it is a paid model; `onLastRung` is
// only ever true when Gemini carried the run (the watchdog alerts on it, and
// a paid writer with Gemini as its spare has not lost its spare). Pure.
export function buildModelBlock({ plan, usage, paid }) {
  return {
    servedBy: plan.writer !== "gemini" ? plan.writer : usage.servedBy,
    onLastRung: plan.writer === "gemini" && usage.onLastRung,
    calls: usage.totalCalls + paid.calls,
    rejections: usage.totalRejections + paid.failed,
    plan,
    anthropic: paid.rows.length ? { calls: paid.calls, failed: paid.failed, fellBack: paid.fellBack, costUSD: paid.costUSD, rows: paid.rows } : null,
    gemini: usage.rows.length ? { calls: usage.totalCalls, rejections: usage.totalRejections, servedBy: usage.servedBy, onLastRung: usage.onLastRung } : null,
  };
}

function logSpend(plan, usage, paid, label) {
  if (paid.rows.length) {
    console.log(
      `anthropic (${label}): ${paid.calls} calls, ${paid.failed} failed (${paid.fellBack} fell back to gemini), US$${paid.costUSD.toFixed(4)} — ` +
        paid.rows.map((r) => `${r.model} calls=${r.calls} in=${r.input} out=${r.output} US$${r.costUSD.toFixed(4)}`).join(" | "),
    );
  }
  if (usage.rows.length || plan.writer === "gemini") {
    console.log(
      `gemini (${label}): ${usage.totalCalls} calls served, ${usage.totalRejections} rejections — ` +
        (usage.rows.map((r) => `${r.model} ok=${r.ok} 429=${r[429]} 503=${r[503]}`).join(" | ") || "no calls"),
    );
  }
}

// pathToFileURL, not `file://${argv[1]}` — paths with spaces percent-encode in
// import.meta.url and the naive comparison never matches.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main({ dryRun: process.argv.includes("--dry-run") }).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
