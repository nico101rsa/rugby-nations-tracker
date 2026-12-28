# Claude weekly review — 2026-W53 (Tue 29 Dec 2026, 07:17 Sydney time)

**Verdict: healthy off-season, no wrong facts found in the app. Two things need Nico: the Six Nations nomination and events, and three news outlets.**

## Fixed this week
- **News harvest log (#262):** several outlets log "no items" on every run. The log now says whether the feed is dead or had no rugby. No briefing changes.
- **Six Nations nomination text (app repo):** it said nothing about a person leaves the phone; our privacy label lists Device ID as linked. Reworded.

## Checks
- **A ✅** No men's Test for the twelve before Ireland v England, Sat 6 Feb 07:10 Sydney time. Round 1 matches the published times. Searches found no missing 2027 Test. No games next week.
- **B ✅** nations.json 42 of 42 FT; no past fixtures.json row without a score.
- **C ✅** Competition integrity and fixtures watch both OK; `current` is 6n-2027.
- **D ✅** No games in the last 7 days.
- **E ✅** Snapshot refreshed; app 878 pass, 0 fail, 12 skipped. Data repo: 0 fail. Reminders: 0 gaps (repo feeds; the live CDN is blocked here).
- **F ✅** Data repo: one failure in 1,939 runs, on a test branch. Two Team events pushes lost a race and landed on retry. App repo: two failures, both code, both fixed the same day. Newest TestFlight build succeeded and matches the newest app code (27 Dec).
- **G ✅** France No. 1, as of 21 Dec; table and timeline agree.
- **H ✅** Nothing paging, no signals up. No unassigned issue to triage. App trust check: 48 looks since 27 Dec, all clean.
- **I ✅** Vendor probe healthy every night. api-sports: no live days.
- **J 🟡** North star (usage, average daily active devices) W51: 18.3, down 37% on W50, also a quiet week. Four-week average 179.1, trend down. Nomination and the two In-App Events aren't recorded as sent; the January version is planned for about Wed 20 Jan.
- **J2 ✅** Aptabase ok through Sat 26 Dec; cookie 68 days old; 6,489 events this month, pace 7,500 of 200,000. The free plan's 20,000 applies after Wed 6 Jan.
- **K 🟡** Gemini only, as decided 1 Dec: US$0. Grades B to A-. The Guardian and Green and Gold Rugby refused our harvester (403) in every run sampled since 23 Nov; the Guardian still worked on 2 Nov. Three outlets Ready, with Nico. A few editor notes overlap; left, as the news run was writing that file.

## Watching
- The Guardian and Green and Gold: a refusal is their call, so no workaround. And what the new log says about FBC News, Japan Times, Japan Today, Buenos Aires Times and Stuff.
- Wikipedia-dated games: re-check Mon 18 Jan 2027. ESPN still lists none of the 2027 Six Nations. Xcode 27 by Mon 1 Mar 2027.
