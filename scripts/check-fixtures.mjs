// The watch on UPCOMING fixtures: is every game a fan should see listed, on
// the right day, the same on every surface?
//
// WHY THIS EXISTS. On Thu 3 Dec 2026 Nico found the app empty between the Six
// Nations (March 2027) and the World Cup (October): the unions had announced
// the Rugby Championship's first rounds and the September warm-ups months
// before, ESPN listed none, and every check in this repo was green. The
// review the next day found why: the watchdog asks whether jobs ran,
// check-competitions looks at registered competitions only, and nothing at
// all read a future fixture for sense. A feed with half the World Cup
// removed, or with every Test removed, passed.
//
// Five rules, all from committed files (no vendor, no key), each a pure
// function. None of them publishes anything: each raises a silent issue
// whose title starts "Fixtures:", and the daily machine check acts on it the
// same day (the app repo's CLAUDE.md, "Fixtures: every game a fan should
// see").
//
//   crossFeed    fixtures.json and each team's `next` in team-events.json
//                name the same games on the same day. (They disagreed on
//                4 Dec 2026: Ireland v England a day apart.)
//   seedHygiene  a hand-entered row is still standing three weeks before its
//                game; a WATCHED lead is due another look.
//   dropped      a future game that was in the last published fixtures.json
//                is gone from this build.
//   seasonShape  a nation has no game listed in a month it played two or
//                more in last year. This is the rule that would have fired
//                for South Africa's July to September 2027, months before a
//                user noticed. It knows no competition and no year.
//   horizon      the list simply stops: a nation with nothing listed at all,
//                or fewer future games in the whole feed than a floor.
//
// What these cannot see: a game nobody has listed in a month that was empty
// last year too (a one-off like the Anzac Day Test). Nothing in this repo
// reads a second source for those yet; the cover is WATCHED's re-check dates
// and the daily check looking ahead as a fan. A weekly read of a second
// source from Actions is the next step, recorded in the app repo's handoff.

import { readFile } from "node:fs/promises";
import { ANNOUNCED_FIXTURES, WATCHED, SAME_GAME_DAYS } from "./seed-announced.mjs";
import { CODE_NAMES } from "./fetch-espn-fixtures.mjs";
import { postIssue } from "./notify.mjs";

const DAY_MS = 24 * 3600 * 1000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const rowsOf = (file) => (Array.isArray(file) ? file : file?.fixtures ?? []);
const pairKey = (a, b) => [a, b].sort().join("-");
const fixturePair = (f) => pairKey(f.home?.code, f.away?.code);
const label = (f) => `${f.home?.code} v ${f.away?.code}, ${String(f.date).slice(0, 10)}`;
const name = (code) => CODE_NAMES[code] ?? code;
const hand = (f) => f.seeded === true || f.announced === true || String(f.id).startsWith("seed-");

// A vendor's hour and a placeholder hour can sit either side of midnight UTC
// for one game, so "another day" means well over half a day apart.
export const OTHER_DAY_MS = 18 * 3600 * 1000;
// team-events.json keeps at most this many upcoming games per team.
export const NEXT_CAP = 10;

// ---------------------------------------------------------------------------
// 1. The two feeds agree
// ---------------------------------------------------------------------------
// Only games between two tracked nations: each has a row on both teams' lists
// and in fixtures.json, so a missing or moved one is a contradiction a fan can
// see by tapping from Fixtures to the Team page.
export function crossFeed(fixturesFile, teamEvents, { now = Date.now() } = {}) {
  const teams = teamEvents?.teams ?? {};
  const tracked = new Set(Object.keys(teams));
  const future = rowsOf(fixturesFile).filter(
    (f) => Date.parse(f.date) > now && tracked.has(f.home?.code) && tracked.has(f.away?.code) && !f.final?.projected,
  );
  const findings = [];
  const seen = new Set();
  const once = (key, text) => { if (!seen.has(key)) { seen.add(key); findings.push(text); } };

  for (const [code, t] of Object.entries(teams)) {
    const next = (t.next ?? []).filter((e) => Date.parse(e.date) > now);
    const lastListed = next.length ? Math.max(...next.map((e) => Date.parse(e.date))) : -Infinity;

    // Every fixtures.json game of this team is on its list, on that day.
    for (const f of future) {
      if (f.home.code !== code && f.away.code !== code) continue;
      const opp = f.home.code === code ? f.away.code : f.home.code;
      const t0 = Date.parse(f.date);
      const hit = next
        .filter((e) => e.opponentCode === opp && Math.abs(Date.parse(e.date) - t0) <= SAME_GAME_DAYS * DAY_MS)
        .sort((a, b) => Math.abs(Date.parse(a.date) - t0) - Math.abs(Date.parse(b.date) - t0))[0];
      if (!hit) {
        // Beyond a full list's last row is the cap, not a fault.
        if (next.length >= NEXT_CAP && t0 > lastListed) continue;
        once(`missing ${fixturePair(f)} ${f.date.slice(0, 10)} ${code}`,
          `**${label(f)}** is in fixtures.json and not on ${name(code)}'s list in team-events.json (the Team page's next games).`);
      } else if (Math.abs(Date.parse(hit.date) - t0) > OTHER_DAY_MS) {
        once(`day ${fixturePair(f)} ${f.date.slice(0, 10)}`,
          `**${f.home.code} v ${f.away.code}**: fixtures.json says ${f.date} (\`${f.id}\`${f.timeTBC ? ", time TBC" : ""}), ` +
          `team-events.json says ${hit.date} (\`${hit.id}\`). A fan sees two different days.`);
      }
    }

    // Every tracked game on its list is in fixtures.json.
    for (const e of next) {
      if (!tracked.has(e.opponentCode)) continue;
      const t0 = Date.parse(e.date);
      const there = future.some((f) => fixturePair(f) === pairKey(code, e.opponentCode) && Math.abs(Date.parse(f.date) - t0) <= SAME_GAME_DAYS * DAY_MS);
      if (!there) {
        once(`only-next ${pairKey(code, e.opponentCode)} ${String(e.date).slice(0, 10)}`,
          `**${name(code)} v ${name(e.opponentCode)}, ${String(e.date).slice(0, 10)}** (${e.league ?? "no league"}, \`${e.id}\`) ` +
          `is on a team's list in team-events.json and not in fixtures.json, so Fixtures does not show it.`);
      }
    }

    // One game listed twice.
    const sorted = [...next].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    for (let i = 1; i < sorted.length; i++) {
      if (Date.parse(sorted[i].date) - Date.parse(sorted[i - 1].date) < DAY_MS) {
        once(`twice ${code} ${String(sorted[i].date).slice(0, 10)}`,
          `**${name(code)}** has two games within a day on its list: ${sorted[i - 1].opponent} (${sorted[i - 1].date}, \`${sorted[i - 1].id}\`) ` +
          `and ${sorted[i].opponent} (${sorted[i].date}, \`${sorted[i].id}\`). One game listed twice, most likely.`);
      }
    }
  }
  if (!findings.length) return [];
  return [{
    kind: "feeds-disagree",
    title: "Fixtures: the feeds disagree on upcoming games",
    detail:
      `fixtures.json (the Fixtures tab, the calendars) and team-events.json (the Team page) should name the same games on the same day.\n\n` +
      findings.map((f) => `- ${f}`).join("\n") +
      `\n\nConfirm each from the union or the competition's own site. A wrong day in fixtures.json is fixed in the seed ` +
      `(\`scripts/seed-competitions.mjs\`, \`scripts/seed-announced.mjs\`); a game missing from a team's list is usually healed by the next "Team events" run.`,
  }];
}

// ---------------------------------------------------------------------------
// 2. Hand-entered rows and leads
// ---------------------------------------------------------------------------
// A seeded row has no vendor event behind it: no live score, no result, and
// it leaves the feed a day after its placeholder hour. Three weeks out that
// stops being "ESPN is slow" and becomes a game the app will mishandle.
export const SEED_WARN_DAYS = 21;
export function seedHygiene(fixturesFile, { now = Date.now(), watched = WATCHED } = {}) {
  const problems = [];
  for (const f of rowsOf(fixturesFile)) {
    const t = Date.parse(f.date);
    if (!hand(f) || f.comp?.kind === "tour" || t < now || t - now > SEED_WARN_DAYS * DAY_MS) continue;
    if (f.homeScore != null) continue;
    problems.push({
      kind: "seed-near-kickoff",
      title: `Fixtures: ${f.home.code} v ${f.away.code} on ${f.date.slice(0, 10)} is still a hand-entered row`,
      detail:
        `\`${f.id}\` kicks off within ${SEED_WARN_DAYS} days and no vendor lists the game${f.timeTBC ? ", and its time is still TBC" : ""}.\n\n` +
        `A hand-entered row gets no live score and no result, sends no kickoff reminder while its time is TBC, and leaves fixtures.json a day after its placeholder hour. ` +
        `Confirm the kickoff time from the union; if ESPN still has no event for it, the game needs a score entered by hand on the day (\`scripts/score-overrides.mjs\`).`,
    });
  }
  const today = iso(now);
  const due = (watched ?? []).filter((w) => w.recheckBy <= today);
  if (due.length) {
    problems.push({
      kind: "watched-due",
      title: "Fixtures: games waiting on a union's date are due a re-check",
      detail:
        `These games are reported and not shown in the app, because no union has given the date (\`WATCHED\` in \`scripts/seed-announced.mjs\`):\n\n` +
        due.map((w) => `- ${w.what} (date from: ${w.from}; re-check was due ${w.recheckBy})`).join("\n") +
        `\n\nLook each up on the union's or the competition's own site. Dated by a union: move it to \`ANNOUNCED\`. Still not: push its \`recheckBy\` on two weeks. Then close this.`,
    });
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 3. A game that was listed and is gone
// ---------------------------------------------------------------------------
// `prev` is the last published fixtures.json, `next` this build. A vendor row
// more than two days out that has no row for the same two teams within three
// days in the new file was dropped: a cancellation, or the vendor losing it.
export function dropped(prevFile, nextFile, { now = Date.now() } = {}) {
  const next = rowsOf(nextFile);
  const ids = new Set(next.map((f) => f.id));
  const gone = rowsOf(prevFile).filter((f) => {
    const t = Date.parse(f.date);
    if (!(t - now > 2 * DAY_MS) || ids.has(f.id) || f.final?.projected) return false;
    return !next.some((n) => fixturePair(n) === fixturePair(f) && Math.abs(Date.parse(n.date) - t) <= SAME_GAME_DAYS * DAY_MS);
  });
  if (!gone.length) return [];
  return [{
    kind: "games-dropped",
    title: "Fixtures: upcoming games left fixtures.json",
    detail:
      `${gone.length} game${gone.length === 1 ? " was" : "s were"} in the last published fixtures.json and ${gone.length === 1 ? "is" : "are"} not in this build ` +
      `(${rowsOf(prevFile).length} rows before, ${next.length} now):\n\n` +
      gone.slice(0, 40).map((f) => `- ${label(f)} (${f.comp?.label ?? "?"}, \`${f.id}\`)`).join("\n") +
      (gone.length > 40 ? `\n- and ${gone.length - 40} more` : "") +
      `\n\nA real cancellation or reschedule is rare. More likely the vendor stopped listing them, or a walk came back empty and the job still passed. ` +
      `Confirm from the union; a game that is still on goes into \`scripts/seed-announced.mjs\` until the vendor lists it again.`,
  }];
}

// ---------------------------------------------------------------------------
// 4. The season has last year's shape
// ---------------------------------------------------------------------------
// Test rugby repeats: the same windows every year. So a month in which a
// nation played two or more games in the last twelve, with nothing listed for
// it in the coming `months`, is a hole until someone says why. An entry in
// scripts/fixture-acks.json ("2027-07" for everyone, "ENG 2027-07" for one)
// is how someone says why.
export const SHAPE_MONTHS = 9;
export const SHAPE_MIN_GAMES = 2;
export function seasonShape(archive, fixturesFile, { now = Date.now(), acks = {}, months = SHAPE_MONTHS } = {}) {
  const fixtures = rowsOf(fixturesFile);
  const start = new Date(now);
  const byMonth = new Map(); // "2027-08" -> [codes]
  for (const [code, games] of Object.entries(archive?.games ?? {})) {
    const lastYear = new Map(); // month number -> games played in the last 12 months
    for (const g of Object.values(games ?? {})) {
      const t = Date.parse(g.date);
      if (!(t <= now) || now - t > 365 * DAY_MS) continue;
      const m = new Date(t).getUTCMonth();
      lastYear.set(m, (lastYear.get(m) ?? 0) + 1);
    }
    for (let i = 1; i <= months; i++) {
      const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
      if ((lastYear.get(d.getUTCMonth()) ?? 0) < SHAPE_MIN_GAMES) continue;
      const ym = d.toISOString().slice(0, 7);
      if (acks[ym] || acks[`${code} ${ym}`]) continue;
      const listed = fixtures.some((f) => (f.home?.code === code || f.away?.code === code) && String(f.date).slice(0, 7) === ym);
      if (!listed) (byMonth.get(ym) ?? byMonth.set(ym, []).get(ym)).push(code);
    }
  }
  return [...byMonth.entries()].sort().map(([ym, codes]) => {
    const month = new Date(`${ym}-01T00:00:00Z`).toLocaleString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
    return {
      kind: "month-empty",
      title: `Fixtures: no games listed for ${month} for nations that played then last year`,
      detail:
        `${codes.sort().map(name).join(", ")} each played ${SHAPE_MIN_GAMES} or more games in the same month of the last twelve, and fixtures.json has nothing for them in ${month}.\n\n` +
        `Either the games are announced and no vendor lists them (look on the union's site and in \`WATCHED\` in \`scripts/seed-announced.mjs\`; ` +
        `a game a union has dated goes into \`ANNOUNCED\`), or there are none this year. If there are none, say why in \`scripts/fixture-acks.json\` ` +
        `("${ym}" for everyone, "${codes[0]} ${ym}" for one nation) and close this.`,
    };
  });
}

// ---------------------------------------------------------------------------
// 5. The list has not simply stopped
// ---------------------------------------------------------------------------
// The floor is low on purpose: the quietest week of the year (early December,
// nothing until February) still had 59 future rows in 2026.
export const MIN_FUTURE_ROWS = 15;
export function horizon(fixturesFile, { now = Date.now(), codes = Object.keys(CODE_NAMES) } = {}) {
  const future = rowsOf(fixturesFile).filter((f) => Date.parse(f.date) > now);
  const problems = [];
  if (future.length < MIN_FUTURE_ROWS) {
    problems.push({
      kind: "feed-thin",
      title: "Fixtures: fixtures.json has almost no upcoming games",
      detail: `${future.length} future rows; the floor is ${MIN_FUTURE_ROWS}. A walk that came back empty still exits 0. Read the newest "Team events" log before anything else.`,
    });
  }
  const none = codes.filter((c) => !future.some((f) => f.home?.code === c || f.away?.code === c));
  if (none.length) {
    problems.push({
      kind: "team-empty",
      title: "Fixtures: a nation has no upcoming game listed at all",
      detail: `${none.map(name).join(", ")}: nothing in fixtures.json after today. Its Team page says "no announced fixtures". No tracked nation is ever without a next Test for long.`,
    });
  }
  return problems;
}

// Every rule over the committed files. `prev` is the previously published
// fixtures.json, or null when there is none to compare with.
export function checkFixtures({ fixtures, teamEvents, archive, prev = null, acks = {}, now = Date.now(), watched = WATCHED } = {}) {
  return [
    ...horizon(fixtures, { now }),
    ...crossFeed(fixtures, teamEvents, { now }),
    ...seedHygiene(fixtures, { now, watched }),
    ...(prev ? dropped(prev, fixtures, { now }) : []),
    ...seasonShape(archive, fixtures, { now, acks }),
  ];
}

async function main() {
  const json = (path) => readFile(path, "utf8").then(JSON.parse).catch(() => null);
  const [fixtures, teamEvents, archive, acks] = await Promise.all([
    json("fixtures.json"), json("team-events.json"), json("team-events-archive.json"), json("scripts/fixture-acks.json"),
  ]);
  if (!fixtures) throw new Error("fixtures.json is missing or unreadable: nothing was checked");

  // The last PUBLISHED fixtures.json: this runs after the build and before
  // the commit, so HEAD still holds it.
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  const prev = await run("git", ["show", "HEAD:fixtures.json"], { maxBuffer: 64 * 1024 * 1024 })
    .then(({ stdout }) => JSON.parse(stdout))
    .catch((e) => { console.log(`::warning::no previous fixtures.json to compare with: ${e.message.split("\n")[0]}`); return null; });

  const problems = checkFixtures({ fixtures, teamEvents, archive, prev, acks: acks ?? {} });
  const future = rowsOf(fixtures).filter((f) => Date.parse(f.date) > Date.now());
  console.log(
    `fixtures watch: ${future.length} upcoming rows (${future.filter(hand).length} hand-entered, ${ANNOUNCED_FIXTURES.length} in the announced table), ` +
    `${WATCHED.length} leads watched, last listed game ${future.length ? future.map((f) => f.date).sort().at(-1).slice(0, 10) : "none"}; ` +
    `compared with ${prev ? `${rowsOf(prev).length} published rows` : "nothing"}`,
  );
  if (!problems.length) {
    console.log("Fixtures watch OK: the feeds agree, no hand row is near kickoff, nothing was dropped, no month is unexplained.");
    return;
  }

  let open = new Set();
  try {
    const { stdout } = await run("gh", ["issue", "list", "--state", "open", "--limit", "200", "--json", "title"]);
    open = new Set(JSON.parse(stdout).map((i) => i.title));
  } catch { /* risk a duplicate rather than go silent */ }
  for (const p of problems) {
    console.log(`::warning::${p.kind} — ${p.title}`);
    if (open.has(p.title)) {
      console.log("  (an open issue already says this — not filing a duplicate)");
      continue;
    }
    await postIssue({
      title: p.title,
      body: `${p.detail}\n\n---\nRaised automatically by the fixtures watch (\`scripts/check-fixtures.mjs\`) on ${iso(Date.now())}.`,
    });
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
