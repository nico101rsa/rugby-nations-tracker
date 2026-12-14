# Claude weekly review — 2026-W51 (Tue 15 Dec 2026, 07:17 Sydney time)

**Verdict: all green in the off-season. Nothing needs Nico. No escalation opened.**

## Fixed this week
- Editor notes: three near-duplicate "senior news over age-grade or club" notes (added 13 and 14 Dec) merged into one. Data only.
- News-source probe: every outlet proposed since 17 Nov (18 of 18) ended "no feed found" with the reason thrown away. The probe now prints why each address failed in the "Generate team digests" log.
- By the Mon 14 Dec check: Six Nations kickoff times switched on; England v Ireland warm-up moved to 28 Aug 2027 (data #246).

## Checks
- **A ✅** No men's Tests for the twelve in the next 8 weeks until the Six Nations: Ireland v England Sat 6 Feb 07:10 Sydney time, Scotland v Italy Sun 7 Feb 01:10, France v Wales Sun 7 Feb 03:40. All match the published times (Sky Sports, Irish Rugby, Scottish Rugby). No game next week, so no calendar to compare.
- **B ✅** nations.json: 42 of 42 FT. fixtures.json: no past row without a score.
- **C ✅** `check-competitions`: integrity OK. `current` moved to 6n-2027 on Sun 13 Dec as planned.
- **D ✅** No games in the last 7 days.
- **E ✅** Live snapshot refreshed; 783 tests pass, 0 fail, 12 skipped; reminder coverage against the repo's feeds: no gaps. The six northern nations' next reminder is now their Six Nations opener.
- **F ✅** Data repo: three Pages deploys failed (Sat 12 Dec 05:50, Mon 14 Dec 07:24 and 07:30 Sydney time, GitHub's side), each followed by a good one within 15 minutes. No rebase conflicts. App: no app-code commit since #556 (1.3.22, live); no TestFlight run due.
- **G 🟡** rankings.json as of 7 Dec, France No. 1; no Tests since. Wikipedia's timeline still has South Africa's spell open (#236 to #238). No wrong number reaches a fan.
- **H ✅** ops-status OK, nothing paging. Repeat leads and two days of the Gemini ladder on its last rung all cleared by Sun 13 Dec.
- **I ✅** Vendor probe healthy every night. api-sports: no live days.
- **J 🟡** North star (usage, avg daily active devices) W49: 81.4, down 86% on finals week, up 238% on the last quiet week (W44, 24.1); 4-week average 420.6, trend down as the season ends. Stats job: one run failed Mon 15:26 Sydney time; its own restart passed two minutes later. No dated action falls this week.
- **J2 ✅** Aptabase ok through Sun 13 Dec; cookie 55 days old (warn from 15 Sep 2027); 4,807 events this month, pace 11,300 of 200,000.
- **K ✅** Gemini only, as decided 1 Dec: US$0 Anthropic. Daily grades B to B+ (C range in November). No outlet Ready; six being probed, twelve rejected.

## Watching
- **Source probe:** read next Tuesday's log for why the feeds fail. Olé is back in the queue and has Nico's standing yes if it reaches Ready.
- **Old escalations #167 and #212** are still open and assigned to Nico; both look settled. His to close.
- Wikipedia-dated leads due Mon 18 Jan 2027. Xcode 27 move by Mon 1 Mar 2027.
