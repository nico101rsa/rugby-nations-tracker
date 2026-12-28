// Games to run the live Test check against, off a match day: one recorded
// (the grand final of 29 Nov 2026, read off this repo's own history) and the
// rest made up, one per way a match day has gone or could go wrong.
//
// A scenario is what each side said and when, in minutes from kickoff:
//   phone / espn / second   [[minute, state], ...], a state being "7-3" (in
//                           play), "FT 40-34", "-" (nothing), "pre" (listed,
//                           not started) or "gone" (not in the feed at all)
//   third                   the third source, asked only when a fault needs it
//   clock                   the minute at which ESPN's match clock stops
//   heal                    what the world does when a repair is run, so a
//                           scenario can show the repair working
//   expect                  the rules that must fire, and no others
//
// Used by live-check.test.mjs, and by `live-check-run.mjs --replay <name>`,
// which plays one through the real loop, issue and all.

import { stateFor } from "./live-check.mjs";
import { API_SPORTS_TEAMS } from "./static-fixtures.mjs";

const SIX = { key: "6n-2027", label: "6N '27", kind: "competition" };
const NAMES = { FRA: "France", RSA: "South Africa", IRE: "Ireland", ENG: "England", NZL: "New Zealand" };
const KO = "2027-02-05T20:10:00.000Z";

// ESPN's side of the grand final, from the scoring rows it served (`play`)
// and the scores the overlay took from it.
const FINAL_TRUTH = [[-20, "pre"], [3, "0-0"], [25, "3-3"], [29, "6-3"], [34, "13-3"], [47, "20-3"], [74, "20-10"], [80, "23-10"], [89, "23-17"], [92, "23-24"], [97, "23-31"], [110, "26-31"], [113, "33-31"], [122, "33-34"], [129, "40-34"], [132, "FT 40-34"]];
const GOOD = [[-20, "pre"], [2, "0-0"], [11, "3-0"], [23, "10-0"], [38, "10-7"], [66, "17-7"], [81, "17-14"], [97, "20-14"], [103, "FT 20-14"]];
const later = (tl, by) => tl.map(([m, s]) => [m <= 0 ? m : m + by, s]);
const until = (tl, m) => tl.filter(([t]) => t < m);
const flip = (tl) => tl.map(([m, s]) => [m, s.replace(/(\d+)-(\d+)/, "$2-$1")]);

export const SCENARIOS = {
  "healthy": {
    title: "A normal game: the app is a few minutes behind ESPN all match, and nothing is raised",
    espn: GOOD, second: later(GOOD, 9), phone: later(GOOD, 4), expect: [],
  },
  "grand-final": {
    title: "France v South Africa, 29 Nov 2026, as phones really had it",
    home: "FRA", away: "RSA", comp: { key: "rnc-2026", label: "RNC '26", kind: "competition" }, date: "2026-11-29T16:40:00.000Z",
    espn: FINAL_TRUTH,
    phone: [[-20, "pre"], [5.8, "0-0"], [27, "3-3"], [30, "6-3"], [36, "13-3"], [39, "3-13"], [51, "3-20"], [75, "10-20"], [87.5, "10-23"], [93.5, "23-24"], [99.6, "31-23"], [111.8, "31-26"], [115, "33-31"], [124, "34-33"], [130, "40-34"], [133, "FT 40-34"], [136, "FT 34-40"]],
    expect: ["mirrored"], firstBy: { mirrored: 45 },
  },
  "stalled-refresh": {
    title: "The score refresh hangs at 12 minutes and holds the queue: it is stopped and a new one started",
    espn: GOOD, second: later(GOOD, 9), phone: [...until(later(GOOD, 4), 20)], refreshSince: -15,
    heal: { refresh: "follow" }, expect: ["behind"], firstBy: { behind: 35 }, clearedBy: 45,
  },
  "publish-stuck": {
    title: "The score is saved but the app's files are not published",
    espn: GOOD, second: later(GOOD, 9), phone: [...until(later(GOOD, 4), 20)], main: later(GOOD, 3), refreshSince: -15,
    heal: { pages: "follow" }, expect: ["behind"], firstBy: { behind: 35 }, clearedBy: 40,
  },
  "espn-silent": {
    title: "ESPN stops answering at 30 minutes: the second source's score is published",
    espn: [...until(GOOD, 30), [30, "-"]], second: later(GOOD, 5), phone: [...until(later(GOOD, 4), 33), [33, "-"]], refreshSince: -15,
    heal: { "second-score": "second" }, expect: ["no-source"], firstBy: { "no-source": 35 },
  },
  "both-mirrored": {
    title: "ESPN has the sides swapped, gives no list of tries and kicks, and the app follows it: only the second source differs",
    espn: flip(GOOD), second: later(GOOD, 5), phone: later(flip(GOOD), 4), expect: ["vendors-mirrored"], firstBy: { "vendors-mirrored": 20 },
  },
  "second-mirrored": {
    title: "The second source has the sides swapped (api-sports in both bad finals of Nov 2026): the scoring list settles it and nobody is called",
    espn: GOOD, second: later(flip(GOOD), 9), phone: later(GOOD, 4), scoring: GOOD, expect: [],
  },
  "second-mirrored-espn-silent": {
    title: "The same, and then ESPN stops answering: the second source's score is published the right way round",
    espn: [...until(GOOD, 30), [30, "-"]], second: later(flip(GOOD), 5), phone: [...until(later(GOOD, 4), 33), [33, "-"]], scoring: until(GOOD, 30), refreshSince: -15,
    heal: { "second-score": "turned" }, expect: ["no-source"], firstBy: { "no-source": 35 },
  },
  "espn-mirrored": {
    title: "ESPN's score and the app's have the sides swapped and nobody else is there to ask: ESPN's own scoring list gives it away",
    espn: flip(GOOD), phone: later(flip(GOOD), 4), scoring: GOOD, refreshSince: -15,
    heal: { refresh: "truth", "second-score": "truth" }, expect: ["mirrored"], firstBy: { mirrored: 20 }, clearedBy: 40,
  },
  // The rest of these are Nico's of 28 Dec 2026: "you would need to fix it while the
  // live games are on and i am sleeping". Each must end with the right score on the
  // phone (`right`), and nobody called.
  "both-mirrored-settled": {
    title: "ESPN has the sides swapped, with no list of tries and kicks, and the app follows it: the third source settles it on the same look",
    espn: flip(GOOD), second: later(GOOD, 5), third: later(GOOD, 2), phone: later(flip(GOOD), 4), heal: { "second-score": "laid" },
    expect: ["mirrored"], firstBy: { mirrored: 20 }, clearedBy: 25, right: GOOD,
  },
  "second-mirrored-no-list": {
    title: "The second source has the sides swapped and there is no list: the third source clears ESPN and nothing is touched",
    espn: GOOD, second: later(flip(GOOD), 9), third: later(GOOD, 2), phone: later(GOOD, 4), expect: [], right: GOOD,
  },
  "espn-frozen": {
    title: "ESPN answers all night but stopped at the 30th minute: the second source carries the score to full time",
    espn: until(GOOD, 30), clock: 30, second: later(GOOD, 5), phone: until(later(GOOD, 4), 33), refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["source-frozen", "no-final"], firstBy: { "source-frozen": 45 }, right: later(GOOD, 5),
  },
  "espn-frozen-alone": {
    title: "The same with the second source silent: the third one carries it",
    espn: until(GOOD, 30), clock: 30, third: later(GOOD, 3), phone: until(later(GOOD, 4), 33), refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["source-frozen", "no-final"], firstBy: { "source-frozen": 45 }, right: later(GOOD, 3),
  },
  "espn-crawling": {
    title: "ESPN's clock runs on but its score stopped at 10-0: the second source is ahead for ten minutes, the third agrees, and theirs is shown",
    espn: until(GOOD, 30), clock: 200, second: later(GOOD, 5), third: later(GOOD, 3), phone: until(later(GOOD, 4), 33), refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["source-frozen", "no-final"], firstBy: { "source-frozen": 60 }, right: later(GOOD, 5),
  },
  "two-silent": {
    title: "ESPN and the second source both stop answering at 30 minutes: the third source's score is published",
    espn: [...until(GOOD, 30), [30, "-"]], second: [...until(later(GOOD, 5), 30), [30, "-"]], third: later(GOOD, 3), phone: until(later(GOOD, 4), 33), refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["no-source"], firstBy: { "no-source": 40 }, right: later(GOOD, 3),
  },
  "two-silent-third-mirrored": {
    title: "The same, and the third source has the sides swapped: ESPN's own scores before it went quiet give that away",
    espn: [...until(GOOD, 30), [30, "-"]], second: [...until(later(GOOD, 5), 30), [30, "-"]], third: later(flip(GOOD), 3), phone: until(later(GOOD, 4), 33), refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["no-source"], firstBy: { "no-source": 40 }, right: later(GOOD, 3),
  },
  "wrong-full-time": {
    title: "ESPN ends the game a penalty short: the other two agree, and their full time replaces it",
    espn: [...until(GOOD, 97), [103, "FT 17-14"]], second: later(GOOD, 5), third: later(GOOD, 5), phone: [...until(later(GOOD, 4), 101), [107, "FT 17-14"]], refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["vendors-differ"], firstBy: { "vendors-differ": 110 }, right: GOOD,
  },
  "refresh-dead": {
    title: "The score job is broken and no restart helps: after a quarter of an hour the check puts ESPN's score on phones itself",
    espn: GOOD, second: later(GOOD, 9), phone: until(later(GOOD, 4), 20), refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["behind"], firstBy: { behind: 35 }, right: GOOD, within: 20,
  },
  "game-dropped": {
    title: "The game drops out of the list in the 40th minute and the refresh does not bring it back: the check puts it back",
    espn: GOOD, second: later(GOOD, 9), phone: [...until(later(GOOD, 4), 40), [40, "gone"]], refreshSince: -15,
    heal: { "second-score": "laid" }, expect: ["not-listed", "behind"], firstBy: { "not-listed": 40 }, right: GOOD, within: 25,
  },
  "late-kickoff": {
    title: "Kickoff is 25 minutes late: nothing is wrong",
    espn: [[-20, "pre"], ...later(GOOD.slice(1), 25)], phone: [[-20, "pre"], ...later(GOOD.slice(1), 29)], second: [[-20, "-"], ...later(GOOD.slice(1), 34)], expect: [],
  },
  "missing-game": {
    title: "The game has dropped out of the app's list",
    espn: GOOD, second: later(GOOD, 9), phone: [[-20, "gone"]], main: [[-20, "pre"]], scheduled: true, expect: ["not-listed"], firstBy: { "not-listed": -15 },
  },
  "table-stuck": {
    title: "Full time is in but the table never counts it",
    espn: GOOD, second: later(GOOD, 5), phone: later(GOOD, 4), table: "stuck", expect: ["table"], firstBy: { table: 120 },
  },
  "files-down": {
    title: "The app's address stops answering from 40 to 60 minutes, and the fans counter with it",
    espn: GOOD, second: later(GOOD, 9), phone: later(GOOD, 4), down: [40, 60], fansDown: [40, 60], expect: ["feed-unreadable", "fans-down"], firstBy: { "feed-unreadable": 50 }, clearedBy: 65,
  },
};

const at = (tl, minute) => (tl ?? []).filter(([m]) => m <= minute).at(-1)?.[1] ?? "-";
export function parse(s) {
  const m = /^(FT )?(\d+)-(\d+)$/.exec(s);
  return m ? { live: !m[1], final: !!m[1], h: Number(m[2]), a: Number(m[3]) } : null;
}

// The tries and kicks a score line is made of.
const KICKS = { 2: ["conversion"], 3: ["penalty"], 5: ["try"], 7: ["try", "conversion"], 8: ["try", "penalty"], 10: ["try", "conversion", "penalty"] };
export function scoringOf(tl, minute) {
  let was = { h: 0, a: 0 };
  return tl.filter(([m]) => m <= minute).flatMap(([m, s]) => {
    const now = parse(s) ?? was, rows = [["home", now.h - was.h], ["away", now.a - was.a]].flatMap(([team, pts]) => (KICKS[pts] ?? []).map((type) => ({ min: m, team, type })));
    was = now;
    return rows;
  });
}

// The simulated world of one scenario: look() and act() as live-check-run's
// loop calls them, with the repairs changing what later looks see.
export function simulate(name) {
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`no scenario "${name}" (${Object.keys(SCENARIOS).join(", ")})`);
  const home = sc.home ?? "IRE", away = sc.away ?? "ENG", date = sc.date ?? KO, comp = sc.comp ?? SIX;
  const ko = Date.parse(date);
  const side = (code) => ({ code, name: NAMES[code], tracked: true });
  const game = { id: "espn-1", date, timeTBC: false, home: side(home), away: side(away), comp };
  const rnc = comp.key.startsWith("rnc-");
  const run = { id: 100, startedAt: ko + (sc.refreshSince ?? -15) * 60000 };
  let source = null;                  // which side the phone follows once repaired
  const row = (state) => {
    const s = parse(state);
    return s ? { ...game, homeScore: s.h, awayScore: s.a, ...(s.live ? { status: { short: "LIVE", live: true } } : {}) } : game;
  };
  const nationsRow = (state) => {
    const s = parse(state);
    return { date, home: { id: API_SPORTS_TEAMS[home]?.id, score: s?.h ?? null }, away: { id: API_SPORTS_TEAMS[away]?.id, score: s?.a ?? null }, status: s ? (s.final ? { short: "FT", live: false } : { short: "2H", live: true }) : { short: "NS", live: false } };
  };
  const feed = (state) => ({
    fixtures: { fixtures: state === "gone" ? [] : [rnc ? game : row(state)] },
    nations: { results: rnc && state !== "gone" ? [nationsRow(state)] : [], fixtures: [] },
  });
  return {
    sc, ko, game,
    from: ko - 20 * 60000, to: ko + (sc.to ?? 150) * 60000,
    phoneAt: (minute) => (source ? source(minute) : at(sc.phone, minute)),
    look: async (now) => {
      const minute = (now - ko) / 60000;
      const phoneSays = source ? source(minute) : at(sc.phone, minute);
      const clock = sc.clock ? { clock: `${Math.max(1, Math.round(Math.min(minute, sc.clock)))}'` } : {};
      const list = (tl) => { const v = at(tl, minute); const s = parse(v); return s ? [{ date, home, away, ...s, ...(s.live && tl === sc.espn ? clock : {}) }] : v === "pre" ? [{ date, home, away, pre: true }] : []; };
      const down = sc.down && minute >= sc.down[0] && minute < sc.down[1];
      const done = !!parse(phoneSays)?.final && sc.table !== "stuck";
      const played = done ? 1 : 0;
      return {
        now, schedule: sc.scheduled || down ? [game] : null,
        phone: down ? { errors: ["fixtures", "nations", "standings"] } : {
          ...feed(phoneSays), errors: [],
          standings: { competitions: rnc ? [] : [{ key: comp.key, structure: "table", groups: [{ rows: [{ code: home, P: played }, { code: away, P: played }] }] }] },
        },
        main: feed(at(sc.main ?? sc.phone, minute)),
        espn: list(sc.espn), second: sc.second ? { at: now, states: list(sc.second).filter((s) => !s.pre) } : null,
        scoring: sc.scoring ? { [game.id]: scoringOf(sc.scoring, minute) } : null,
        fans: { ok: !(sc.fansDown && minute >= sc.fansDown[0] && minute < sc.fansDown[1]), detail: "HTTP 503" },
        refresh: { running: { ...run }, queued: false },
      };
    },
    act: async (actions, { world }) => actions.map((a) => {
      const minute = (world.now - ko) / 60000;
      const effect = sc.heal?.[a.kind];
      if (a.kind === "refresh" && a.cancel) { run.id++; run.startedAt = world.now; }
      if (effect === "follow") source = (m) => (m < minute + 3 ? at(sc.phone, m) : at(sc.espn, m - 3));
      if (effect === "truth") source = (m) => (m < minute + 3 ? at(sc.phone, m) : at(sc.scoring, m - 3));
      if (effect === "turned") source = (m) => (m < minute + 2 ? at(sc.phone, m) : flip([[0, at(sc.second, m - 2)]])[0][1]);
      // What the check itself wrote, minute by minute, on top of a phone that is stuck.
      if (effect === "laid") {
        const e = a.entries.find((x) => x.state), was = source ?? ((m) => at(sc.phone, m));
        // With the side written down, the score refresh turns the source round from here on.
        if (e?.side === "swapped") source = (m) => (m < minute + 2 ? was(m) : flip([[0, at(sc.espn, m - 2)]])[0][1]);
        else if (e) source = (m) => (m < minute + 2 ? was(m) : `${e.state.final ? "FT " : ""}${e.state.h}-${e.state.a}`);
      }
      if (effect === "second") source = (m) => (m < minute + 2 ? at(sc.phone, m) : at(sc.second, m - 2));
      return `(replay) ${a.kind}${a.cancel ? ", after stopping the running one" : ""}`;
    }),
    referee: sc.third ? async (now) => { const s = parse(at(sc.third, (now - ko) / 60000)); return { at: now, states: s ? [{ date, home, away, ...s }] : [] }; } : null,
    truth: (now) => stateFor(game, [{ date, home, away, ...parse(at(sc.espn, (now - ko) / 60000)) }]),
  };
}

// Plays a scenario through the real loop. everyMs 0 runs it flat out;
// 300000 is match speed.
export async function rehearse(name, { pass, report = async () => {}, everyMs = 0, stepMin = 5, log = console.log } = {}) {
  const sim = simulate(name);
  log(`Replay: ${sim.sc.title}`);
  let state = { mem: {}, open: [], log: [] };
  const seen = {}, repairs = [], wrong = [], needsEyes = new Set();
  let clearedAt = null;
  for (let now = sim.from; now <= sim.to; now += stepMin * 60000) {
    state = await pass({ now, look: sim.look, act: sim.act, report, state, referee: sim.referee, rehearsal: true, log });
    const minute = (now - sim.ko) / 60000;
    for (const f of state.faults) { seen[f.rule] ??= minute; if (f.needs === "eyes") needsEyes.add(f.rule); }
    // Is the phone, two minutes after this look, on a score the game had lately?
    if (sim.sc.right && minute >= 5) {
      const got = sim.phoneAt(minute + 2), ok = [...sim.sc.right.filter(([m]) => m <= minute + 2 && m > minute - 10).map(([, s]) => s), at(sim.sc.right, minute - 10)];
      if (!ok.includes(got)) wrong.push(minute);
    }
    repairs.push(...state.actions.map((a) => ({ minute, ...a })));
    clearedAt = state.open.length ? null : clearedAt ?? minute;
    if (everyMs) await new Promise((r) => setTimeout(r, everyMs));
  }
  log(`Raised: ${Object.entries(seen).map(([r, m]) => `${r} at ${m}'`).join(", ") || "nothing"}. Repairs: ${repairs.map((a) => `${a.kind} at ${a.minute}'`).join(", ") || "none"}.`);
  return { seen, repairs, open: state.open, clearedAt, log: state.log, record: state.record, faultsSeen: state.seen, wrong, needsEyes: [...needsEyes], phone: sim.phoneAt((sim.to - sim.ko) / 60000) };
}
