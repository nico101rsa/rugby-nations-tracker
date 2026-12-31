// Where a team stands and how it has done lately, in the app's own figures.
//
// WHY. On Fri 1 Jan 2027 the Fiji edition was written from a preview six months
// old: "ninth in the world on 81.14 points, two spots above Wales, two wins in
// the last three meetings". rankings.json had Fiji tenth on 77.24, below Wales,
// who won the last meeting 39-24. The fact-checker passed it, because neither it
// nor the writer was shown the rankings or any result but the last one, and the
// roundup then carried the claim to every team's page.
//
// Two lines for both prompts (generate-digests.mjs, buildParams), and one check
// in code for the claim a model can't be trusted to compare: a world ranking.

const day = (iso) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));

// "1 France 90.58, 2 Ireland 90.43, …"; `teams` is generate-digests' TEAMS.
export function rankingsLine(file, teams) {
  const names = Object.fromEntries(Object.values(teams).map((t) => [t.code, t.name]));
  const rows = Object.entries(file?.rankings ?? {}).filter(([c, r]) => names[c] && Number.isFinite(r?.rank));
  if (!rows.length) return "not available today: state no world ranking";
  return `${rows.sort((a, b) => a[1].rank - b[1].rank).map(([c, r]) => `${r.rank} ${names[c]} ${r.points}`).join(", ")} (as of ${file.asOf})`;
}

const YEAR_MS = 366 * 86_400_000;
export function recentResultsLine(games, now, max = 12) {
  const at = (now instanceof Date ? now : new Date()).getTime();
  const rows = Object.values(games ?? {})
    .filter((g) => g?.opponent && Number.isFinite(g.us) && Number.isFinite(g.them) && at - Date.parse(g.date) < YEAR_MS && Date.parse(g.date) <= at)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, max);
  return rows.map((g) => `${day(g.date)} ${g.us > g.them ? "beat" : g.us < g.them ? "lost to" : "drew with"} ${g.opponent} ${g.us}-${g.them}`).join("; ") || "none in the app's record";
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth"];
const PLACE = new RegExp(`\\b(?:(${ORDINALS.join("|")})|(\\d{1,2})(?:st|nd|rd|th)|(?:No\\.?|number) ?(\\d{1,2}))\\b`, "gi");
const RANKING = /\bworld (?:rugby )?(?:rankings?|ranked)\b|\branking points\b|\branked\b[^.]*\bworld\b|\b(?:in|of) the world\b/i;
// A sentence about another time is history, not a claim about today.
const HISTORY = /\b(?:19|20)\d\d\b|\b(?:was|were|had|saw|once|from|could|would|might|if|peak|highest|best|histor\w+|ever|previously)\b/i;
const sentences = (text) => String(text ?? "").replace(/\bNo\. (?=\d)/g, "No ").split(/(?<=[.!?])\s+/);

// Material issues for a world ranking that is not the one in rankings.json: a
// rating nobody has, or a place that isn't the team's. It judges a place only
// in a sentence that names one tracked team and one place, so it stays silent
// where it can't tell whose place is meant.
export function rankingIssues(digest, file, teams) {
  const table = file?.rankings;
  if (!table) return [];
  const sides = Object.values(teams).filter((t) => table[t.code]);
  const points = new Set(sides.map((t) => Number(table[t.code].points).toFixed(2)));
  const issue = (s, claim, problem) => ({
    kicker: s.kicker, claim, severity: "material", problem,
    fix: `use the app's rankings or cut the claim: ${rankingsLine(file, teams)}`,
  });
  return (digest?.sections ?? []).flatMap((s) => [s.heading, ...sentences(s.body)].flatMap((line) => {
    if (!RANKING.test(line ?? "") || HISTORY.test(line)) return [];
    const wrong = [...line.matchAll(/(?<![\d.$£€])([4-9]\d\.\d\d)(?![\d%])/g)].map((m) => m[1]).filter((n) => !points.has(n));
    if (wrong.length) return [issue(s, line, `${wrong.join(", ")} is no team's current rating`)];
    const named = sides.filter((t) => new RegExp(`\\b${t.name}\\b`).test(line));
    const places = [...line.matchAll(PLACE)].map((m) => (m[1] ? ORDINALS.indexOf(m[1].toLowerCase()) + 1 : Number(m[2] ?? m[3])));
    if (named.length !== 1 || places.length !== 1) return [];
    const rank = table[named[0].code].rank;
    return places[0] === rank ? [] : [issue(s, line, `${named[0].name} are ranked ${rank}, not ${places[0]}`)];
  }));
}
