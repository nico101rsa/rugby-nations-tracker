# Claude weekly review — 2026-W50 (Tue 8 Dec 2026, 07:30 Sydney time)

**Verdict: all green in the off-season. Nothing needs Nico. No escalation opened.**

## Fixed this week
- Editor notes: three near-duplicate "new over background" notes (all added Sun 6 Dec) merged into one. Data only.
- Earlier in the week, by the daily checks: Fixtures review fixes (app #556, 1.3.22 live), Wikipedia-dated 2027 games (data #242), NZ's 2027 home Tests (data #244).

## Checks
- **A ✅** No men's Tests for the twelve between now and Mon 1 Feb; next is Ireland v England, Sat 6 Feb 07:10 Sydney time (Fri 5 Feb 20:10 GMT), in fixtures.json and both teams' `next`. No game in the next week, so no calendar/kickoff to compare. Six Nations rows still TBC on purpose; the times are published (Irish Times, Sky, BBC: 20:10 GMT opener) — see Watching.
- **B ✅** nations.json: all 42 games FT, finals scores right (France 40-34, Italy 23-21). fixtures.json: the six `rnc-2026-final-*` rows (locked, not projected) sit past kickoff with no score; the app takes Nations Championship scores from nations.json, so nothing shows wrong. Watching.
- **C ✅** `check-competitions`: integrity OK. `current` rnc-2026 until its `defaultUntil` Sun 13 Dec, then 6n-2027. ESPN table compare couldn't run from here (fetch blocked).
- **D ✅** No games in the last 7 days. Finals weekend W/L agrees on both sides of all six games in team-events.json.
- **E ✅** Live snapshot refreshed; `npm test` 783 pass, 0 fail, 12 skipped; reminder coverage (run against the data repo's feeds, the CDN is blocked here): no gaps. Next reminders are World Cup games because every Feb–Sep row is TBC.
- **F ✅** Data repo: no failed runs since Tue 1 Dec. Two `startup_failure`s (a Pages deployment Fri 4 Dec 11:33, one Worker dispatch Tue 8 Dec 06:15 Sydney time), both isolated; Pages cancels are supersedes. No rebase conflicts. App: newest app-code commit (#556) built and is live as 1.3.22 (110); the cancelled TestFlight run on #557 was the submit commit.
- **G 🟡** rankings.json as of 30 Nov, France No. 1 (no Tests since, not stale). Wikipedia's timeline still has South Africa's spell open and best-years credits France "2026–27" (#236–#238). The app runs the "#1 for N wks" clock only for the live No. 1 and hides "last #1" for it, so no wrong number reaches a fan. Left open until Wikipedia catches up.
- **H ✅** ops-status OK, nothing paging; last week: one team-events overdue (healed), Argentina/Australia repeat leads (cleared). Open silent issues: only #236–#238 above.
- **I ✅** Vendor probe healthy every night (one missing night, 1 Dec). api-sports: no live days this week.
- **J 🟡** North star (usage, avg daily active devices) W48: 587.9, +12% WoW, +12% vs W47; 4-wk avg 471.8, trend up. W49 (quiet week) not scored yet; 32 installs in 6 days — the off-season drop as expected. Stats job green daily.
- **J2 ✅** Aptabase ok through Sat 5 Dec; cookie 47 days old (warn from 15 Sep 2027); 3,132 events this month, pace 16.5k of 200k.
- **K ✅** Gemini-only off-season as decided Tue 1 Dec: US$0 Anthropic. Three single-team fact-check fails in 7 runs (old edition kept). No outlet Ready.

## Watching
- **Six Nations kickoffs (by Fri 18 Dec, daily check):** flip `timeTBC` off once confirmed on the championship's site; until then reminders skip all fifteen games.
- **Finals rows** in fixtures.json never leave; harmless today, but they will sit in "past" lists. Backlog candidate, not fixed here.
- Wikipedia-dated leads due Fri 18 Dec. Xcode 27 move by Mon 1 Mar 2027.
