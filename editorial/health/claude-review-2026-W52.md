# Claude weekly review — 2026-W52 (Tue 22 Dec 2026, 07:17 Sydney time)

**Verdict: healthy off-season; one wrong line on France's page fixed. Two things need Nico (escalation opened).**

## Fixed this week
- **France's page, wrong since Mon 30 Nov:** under a #1 badge it read "1 wks streak #1 (2022–2022)", because Wikipedia's timeline still had South Africa on top. Last week's review called this harmless; it was not. The timeline now follows our own weekly tables when Wikipedia lags. France reads "#1 for 3 wks", South Africa "last #1 in 2026". Data fix, live 07:21 (#248). #236 to #238 closed.
- **News-source probe:** last week's logging shows most dead outlets answer 404 on every feed path, or refuse us. One more path added, used by papers on the Arc system; the next probe shows whether it helps.

## Checks
- **A ✅** No men's Test for the twelve before Ireland v England, Sat 6 Feb 07:10 Sydney time. Round 1 matches the published times. No newly announced 2027 Test found. No game next week, so no calendar to compare.
- **B ✅** nations.json 42 of 42 FT; no past fixtures.json row without a score.
- **C ✅** Competition integrity and fixtures watch both OK; `current` is 6n-2027.
- **D ✅** No games in the last 7 days.
- **E ✅** Live snapshot refreshed; 783 pass, 0 fail, 12 skipped. Reminder coverage: 0 gaps, run on the repo's feeds because the live CDN is blocked here.
- **F ✅** Data repo: 7 failures in about 1,790 runs. Six Pages deploys (five on Sat 19 Dec, 02:00 to 02:30, a stuck deployment that cleared by 02:40; one Mon 21 Dec 10:00) and one refresh that could not reach GitHub (Sat 07:00). No failed run in the app repo. Two Team events pushes lost a race and landed on retry. No TestFlight run due: no app code since 1.3.22.
- **G ✅** France No. 1, as of 14 Dec; table and timeline agree after the fix.
- **H 🟡** Nothing paging. Repeat leads: Japan since 19 Dec, New Zealand since 20 Dec. Little news, not a fault.
- **I ✅** Vendor probe healthy every night. api-sports: no live days.
- **J 🟡** North star (usage, avg daily active devices) W50: 28.9, down 64% on W49 (also the last quiet week); 4-week average 305.3, trend down as the season ends. The December Six Nations featuring nomination has no record of being sent.
- **J2 ✅** Aptabase ok through Sat 19 Dec; cookie 61 days old; 5,701 events this month, pace 8,900 of 200,000.
- **K 🟡** Gemini only, as decided 1 Dec: US$0. Grades B to A. Three outlets Ready, with Nico. Two editor notes overlap; left, as the news run was writing that file.

## Watching
- Does the Arc path find La Nación and the Irish Times?
- Old escalations #167 and #212 look settled; Nico's to close.
- Wikipedia-dated games: re-check Mon 18 Jan 2027. Xcode 27 by Mon 1 Mar 2027.
