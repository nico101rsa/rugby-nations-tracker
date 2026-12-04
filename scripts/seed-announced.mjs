// Announced internationals ESPN hasn't published yet, one game at a time.
//
// WHY THIS EXISTS. On Thu 3 Dec 2026 Nico opened Fixtures and found nothing
// between the Six Nations (March 2027) and the World Cup (October 2027):
// "South Africa plays, I think, New Zealand and Australia before the World
// Cup. So I think you're missing quite a few fixtures in between." He was
// right. The unions had announced the Anzac Day Bledisloe, the start of the
// Rugby Championship and the September warm-ups between June and October
// 2026; ESPN, the only source of fixtures.json, listed none of them.
//
// seed-competitions.mjs can't carry these. It stands in for a WHOLE
// competition (registry entry, structure, table), and here only part of the
// Rugby Championship has dates, and the rest are one-off tests that belong to
// no competition. So this is the per-game version of the same idea: a row is
// shown until the vendor lists that game, then the vendor's row replaces it.
//
// WHAT MAY GO IN. A game whose DATE a union has announced, or whose date
// follows from announced ones (the two New Zealand v South Africa Tests: the
// Rugby Championship has four teams, and Rugby Australia has announced
// Australia v Argentina on both of the first two Saturdays). A date that only
// Wikipedia or a fixtures-guide site gives stays out until a union says it;
// WATCHED below lists those, each with a day to look again.
//
// Every row is `timeTBC: true`: the app prints "TBC" and the calendars make
// an all-day event (build-calendars.mjs, for `announced` rows). The hour in each ISO string only orders the day and keeps
// the local date right in the host country and in Sydney; it is never shown.
// A venue is given only where a union named it.
//
// HOW A ROW STANDS DOWN (standing(), below):
//   - the vendor lists the same two teams within three days of it; or
//   - its day has passed (build-fixtures keeps future rows only).
// Game by game, and nothing wider. The first version also stood every row of
// a competition down once the vendor listed ONE game of it, on the guess that
// ESPN publishes a season whole. The review of 4 Dec 2026 showed what that
// costs: one Rugby Championship game on ESPN would have taken five announced
// games off the app with nothing to say so.
// So nothing here needs deleting on match day, but delete a row once its game
// is played, and correct a row the day a union moves the date.
// scripts/check-fixtures.mjs raises an issue when a row here is still
// standing three weeks before its game (no vendor row means no live score and
// no result), and when a WATCHED entry below is due another look.

const NAMES = {
  ARG: "Argentina", AUS: "Australia", FIJ: "Fiji", IRE: "Ireland",
  NZL: "New Zealand", RSA: "South Africa",
};

const TEST = { key: "test", label: "TEST", kind: "test" };
// Tagged as the competition the vendor will file them under (compFor in
// build-fixtures.mjs), so the label is right from the first day and does not
// change when ESPN takes over. The registry has no trc-2027 entry until ESPN
// publishes; check-competitions lets an `announced` row through for that.
const TRC_2027 = { key: "trc-2027", label: "TRC '27", kind: "competition" };

// [date, home, away, comp, venue, source]
const ANNOUNCED = [
  // Bledisloe Cup, game 1 of 3. Rugby Australia and New Zealand Rugby, 28 Jun
  // 2026 ("Wallabies, All Blacks lock in ANZAC Day Bledisloe Cup Test in
  // Brisbane"); early-afternoon kickoff, time not given.
  ["2027-04-25T04:00:00Z", "AUS", "NZL", TEST, "Suncorp Stadium, Brisbane",
    "Rugby Australia + NZR, 28 Jun 2026"],

  // The Rugby Championship, rounds 1 to 3. Rugby Australia, 28-29 Sep 2026
  // ("Wallabies lock in 2027 Bledisloe Cup, Rugby Championship fixtures") and
  // 25 Oct 2026 for the MCG.
  ["2027-07-10T09:45:00Z", "AUS", "ARG", TRC_2027, "Allianz Stadium, Sydney",
    "Rugby Australia, 29 Sep 2026"],
  ["2027-07-17T09:45:00Z", "AUS", "ARG", TRC_2027, "Queensland Country Bank Stadium, Townsville",
    "Rugby Australia, 29 Sep 2026"],
  ["2027-07-31T09:45:00Z", "AUS", "NZL", TRC_2027, "Melbourne Cricket Ground, Melbourne",
    "Rugby Australia, 25 Oct 2026"],
  // New Zealand v South Africa on the same two Saturdays (see WHAT MAY GO
  // IN). All Blacks coach Dave Rennie named Auckland and Christchurch on 1 Oct
  // 2026; New Zealand Rugby has announced neither, so no venue.
  ["2027-07-10T07:05:00Z", "NZL", "RSA", TRC_2027, null,
    "follows from Rugby Australia's rounds 1-2; Rennie, 1 Oct 2026"],
  ["2027-07-17T07:05:00Z", "NZL", "RSA", TRC_2027, null,
    "follows from Rugby Australia's rounds 1-2; Rennie, 1 Oct 2026"],

  // World Cup warm-ups, both on Sat 18 Sep 2027.
  ["2027-09-18T08:00:00Z", "FIJ", "RSA", TEST, "Central Coast Stadium, Gosford",
    "SA Rugby + Fiji Rugby"],
  ["2027-09-18T09:45:00Z", "AUS", "IRE", TEST, "GIO Stadium, Canberra",
    "Rugby Australia, 29 Sep 2026"],
];

// WATCHED: games reported for a date no union has given yet. They are NOT
// published. Each is a lead with a day to look again (`recheckBy`); on that
// day check-fixtures.mjs raises "Fixtures: games waiting on a union's date
// are due a re-check" and the daily check looks them up. When a union dates
// one, move it to ANNOUNCED above; otherwise push its `recheckBy` on.
// [what, where the date came from, recheckBy]
export const WATCHED = [
  ["Rugby Championship round 3: Argentina and South Africa, Sat 31 Jul 2027 (host not known)", "Wikipedia", "2026-12-18"],
  ["Rugby Championship round 4: New Zealand v Australia and Argentina v South Africa, Sat 7 Aug 2027", "Wikipedia; Rugby Australia says its away dates are to be confirmed by SANZAAR", "2026-12-18"],
  ["Rugby Championship rounds 5 and 6: South Africa v Australia and Argentina v New Zealand, Sat 21 and 28 Aug 2027", "Wikipedia", "2026-12-18"],
  ["England v Ireland (4 Sep), v France (11 Sep), v Italy (18 Sep) at Twickenham", "opponents reported by The Times; dates from Wikipedia", "2026-12-18"],
  ["Scotland v France (29 Aug, Murrayfield) and France v Scotland (4 Sep, Stade de France)", "Wikipedia", "2026-12-18"],
  ["New Zealand v Scotland, Dunedin, September 2027", "NZ press; no date", "2026-12-18"],
  ["Japan v Georgia, 11 and 18 Sep 2027", "Wikipedia", "2026-12-18"],
].map(([what, from, recheckBy]) => ({ what, from, recheckBy }));

export const ANNOUNCED_FIXTURES = ANNOUNCED.map(([date, home, away, comp, venue, source]) => ({
  id: `seed-${date.slice(0, 10)}-${home.toLowerCase()}-${away.toLowerCase()}`,
  date: new Date(date).toISOString(),
  timeTBC: true,
  home: { code: home, name: NAMES[home], tracked: true },
  away: { code: away, name: NAMES[away], tracked: true },
  comp: { ...comp },
  venue,
  seeded: true,
  announced: true,
  source,
}));

const DAY_MS = 24 * 3600 * 1000;
// A vendor moving a game from Saturday to Friday or Sunday is the same game;
// the two Tests of a pair are a week apart.
export const SAME_GAME_DAYS = 3;
const pair = (f) => [f.home?.code, f.away?.code].sort().join("-");

// The announced rows still standing against what the vendor has published:
// `rows` is the fixtures list built so far (vendor rows, and any other seed).
// `now` drops rows whose day has passed. Pure.
export function standing(rows, { now = 0, table = ANNOUNCED_FIXTURES } = {}) {
  const vendor = (rows ?? []).filter((r) => !r.announced);
  return table.filter((s) => {
    const t = Date.parse(s.date);
    if (t < now) return false;
    return !vendor.some((r) => pair(r) === pair(s) && Math.abs(Date.parse(r.date) - t) <= SAME_GAME_DAYS * DAY_MS);
  }).map(({ source, ...row }) => row);
}

// The same rows from one team's side, in team-events.json's `next` shape, for
// the Team page's "upcoming" columns: on 3 Dec 2026 South Africa's next game
// read "Oct 3", the World Cup opener. `next` is that team's list from the
// vendors; the same stand-down rule applies, read from it.
const LEAGUE = { test: "International Test Match", competition: "The Rugby Championship" };
export function announcedNext(code, next, { now = 0, table = ANNOUNCED_FIXTURES } = {}) {
  // A row laid on an earlier pass is not a vendor listing: reading it as one
  // froze the list against every later edit to the table (a moved date kept
  // the old one, a deleted row stayed).
  const listed = (next ?? []).filter((e) => !e.announced);
  return table.flatMap((s) => {
    const home = s.home.code === code;
    if (!home && s.away.code !== code) return [];
    const t = Date.parse(s.date);
    if (t < now) return [];
    const opp = home ? s.away : s.home;
    if (listed.some((e) => e.opponentCode === opp.code && Math.abs(Date.parse(e.date) - t) <= SAME_GAME_DAYS * DAY_MS)) return [];
    return [{
      id: s.id, date: s.date, timeTBC: true, announced: true, league: LEAGUE[s.comp.kind],
      opponent: opp.name, opponentCode: opp.code, tracked: true,
      homeAway: home ? "H" : "A", us: null, them: null, result: null,
      ...(s.venue ? { venue: s.venue } : {}),
    }];
  });
}
