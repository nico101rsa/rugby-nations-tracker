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
// Australia v Argentina on both of the first two Saturdays).
//
// A date only Wikipedia gives goes in too, since Fri 4 Dec 2026. Until then
// such a game stayed out until a union said it, which is why South Africa v
// Australia in August 2027 was still missing a day after the gap was found.
// Nico, asked whether a date that only Wikipedia gives should be shown, marked
// TBC: "Yes." A missing game costs more than a provisional day. Those rows say
// "Wikipedia" in their source, and each also stays in WATCHED below with a day
// to check it against the union. A game with no date at all, or one Wikipedia
// lists inconsistently, stays in WATCHED only.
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
  ARG: "Argentina", AUS: "Australia", ENG: "England", FIJ: "Fiji", FRA: "France",
  IRE: "Ireland", ITA: "Italy", NZL: "New Zealand", RSA: "South Africa", SCO: "Scotland",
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
  // New Zealand's four home Tests. New Zealand Rugby, 7 Dec 2026 ("All
  // Blacks host South Africa, Australia and Scotland in 2027"): every one at
  // 19:10 NZST (07:10 UTC). Still timeTBC, as every seed row is.
  ["2027-07-10T07:10:00Z", "NZL", "RSA", TRC_2027, "Eden Park, Auckland",
    "New Zealand Rugby, 7 Dec 2026"],
  ["2027-07-17T07:10:00Z", "NZL", "RSA", TRC_2027, "One New Zealand Stadium, Christchurch",
    "New Zealand Rugby, 7 Dec 2026"],
  ["2027-08-07T07:10:00Z", "NZL", "AUS", TRC_2027, "Eden Park, Auckland",
    "New Zealand Rugby, 7 Dec 2026"],
  ["2027-09-17T07:10:00Z", "NZL", "SCO", TEST, "Forsyth Barr Stadium, Dunedin",
    "New Zealand Rugby, 7 Dec 2026 (Friday)"],

  // World Cup warm-ups, both on Sat 18 Sep 2027.
  ["2027-09-18T08:00:00Z", "FIJ", "RSA", TEST, "Central Coast Stadium, Gosford",
    "SA Rugby + Fiji Rugby"],
  ["2027-09-18T09:45:00Z", "AUS", "IRE", TEST, "GIO Stadium, Canberra",
    "Rugby Australia, 29 Sep 2026"],

  // ── Dated by Wikipedia only (see WHAT MAY GO IN; read 4 Dec 2026) ──
  // The Rugby Championship, the rest of it. Rugby Australia says its away
  // dates are "to be confirmed"; Americas Rugby News (29 Sep 2026) confirms
  // the shape: Australia twice in South Africa, New Zealand twice in
  // Argentina. No venue is given for any of these.
  ["2027-07-31T15:00:00Z", "RSA", "ARG", TRC_2027, null, "Wikipedia, 2027 Rugby Championship"],
  ["2027-08-07T19:00:00Z", "ARG", "RSA", TRC_2027, null, "Wikipedia, 2027 Rugby Championship"],
  ["2027-08-21T15:00:00Z", "RSA", "AUS", TRC_2027, null, "Wikipedia, 2027 Rugby Championship"],
  ["2027-08-21T19:00:00Z", "ARG", "NZL", TRC_2027, null, "Wikipedia, 2027 Rugby Championship"],
  ["2027-08-28T15:00:00Z", "RSA", "AUS", TRC_2027, null, "Wikipedia, 2027 Rugby Championship"],
  ["2027-08-28T19:00:00Z", "ARG", "NZL", TRC_2027, null, "Wikipedia, 2027 Rugby Championship"],
  // World Cup warm-ups in Europe.
  ["2027-08-29T14:00:00Z", "SCO", "FRA", TEST, "Scottish Gas Murrayfield, Edinburgh", "Wikipedia, 2027 Rugby World Cup warm-up matches"],
  ["2027-09-04T19:00:00Z", "FRA", "SCO", TEST, "Stade de France, Saint-Denis", "Wikipedia, 2027 Rugby World Cup warm-up matches"],
  // England v Ireland moved from Wikipedia's Sat 4 Sep to Sat 28 Aug on 14 Dec
  // 2026: Richmond council's Twickenham event-day table (the stadium's own
  // schedule, for match-day parking) lists it on 28 Aug at 16:40 with a crowd
  // of 80,000, and gives France and Italy on Wikipedia's days. Not yet an RFU
  // announcement, so it stays in WATCHED.
  ["2027-08-28T15:40:00Z", "ENG", "IRE", TEST, "Twickenham Stadium, London", "Richmond council's Twickenham event table (Wikipedia says 4 Sep); opponents reported by The Times"],
  ["2027-09-11T14:00:00Z", "ENG", "FRA", TEST, "Twickenham Stadium, London", "Wikipedia; opponents reported by The Times"],
  ["2027-09-18T14:00:00Z", "ENG", "ITA", TEST, "Twickenham Stadium, London", "Wikipedia; opponents reported by The Times"],
];

// WATCHED: what still needs a union's word. Two kinds: games shown above on
// Wikipedia's date (check the day, add the venue and time when a union gives
// them), and games not shown because there is no usable date at all. Each has
// a day to look again (`recheckBy`); on that day check-fixtures.mjs raises
// "Fixtures: games waiting on a union's date are due a re-check" and the
// daily check looks them up, then corrects the row above or pushes the day on.
// [what, where the date came from, recheckBy]
export const WATCHED = [
  ["SHOWN on Wikipedia's date: Rugby Championship rounds 3 to 6 (South Africa v Argentina 31 Jul; Argentina v South Africa 7 Aug; South Africa v Australia and Argentina v New Zealand 21 and 28 Aug 2027). Confirm days and hosts with SANZAAR", "Wikipedia; Rugby Australia says its away dates are to be confirmed. Searched 14 Dec 2026: SANZAAR has still published no full list", "2027-01-18"],
  ["SHOWN, not yet announced by the RFU: England v Ireland (28 Aug, Richmond council's event table; Wikipedia says 4 Sep), v France (11 Sep), v Italy (18 Sep 2027) at Twickenham. Confirm with the RFU, the Ireland day first", "opponents reported by The Times; days from Richmond council's Twickenham event table and Wikipedia. Searched 14 Dec 2026: no RFU announcement", "2027-01-18"],
  ["SHOWN on Wikipedia's date: Scotland v France (29 Aug, Murrayfield) and France v Scotland (4 Sep 2027, Stade de France). Confirm with Scottish Rugby or the FFR", "Wikipedia. Searched 14 Dec 2026: still reported as under discussion, neither union has announced", "2027-01-18"],
  ["NOT SHOWN: Japan v Georgia, listed for both 11 and 18 Sep 2027 with no venue (one entry looks like a duplicate)", "Wikipedia", "2027-01-18"],
  ["NOT SHOWN: Japan's and Fiji's games before the World Cup (July to September 2027). Both played the Pacific Nations Cup in those months in 2026; no 2027 edition or warm-up has been dated. Check World Rugby, the JRFU and Fiji Rugby; the empty months are acknowledged in fixture-acks.json until then", "nothing announced as of 14 Dec 2026", "2027-01-18"],
  ["NOT SHOWN: Italy v Spain, a World Cup warm-up in summer 2027 in an Adriatic town. One betting site dates it 12 Sep; Parisse said August. Check the FIR", "FIR president Andrea Duodo in ALLRUGBY, 17 Nov 2026; Sergio Parisse in OnRugby, 21 Sep 2026", "2027-01-18"],
  ["NOT SHOWN: Wales v Spain, a World Cup warm-up in the U.K. in the weeks before the tournament, no date. Check the WRU", "Spanish union president Juan Carlos Martin in RugbyPass, 25 Apr 2026", "2027-01-18"],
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
