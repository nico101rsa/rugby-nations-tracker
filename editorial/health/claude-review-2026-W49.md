# Claude weekly review — 2026-W49 (Tue 1 Dec 2026, Sydney time)

**Verdict: 🟡 finals weekend landed right, but since Sun 29 Nov 11:54 Anthropic has refused every news call over the account's usage limit, so Gemini has written every edition. Escalated to Nico.**

## Fixed this week
- **Box scores for the two mirrored finals** (#229 ITA v FIJ, #233 FRA v RSA): SportsAPI Pro's schedule never lists them, so `fetch-stats` threw and asked again on every run. A game the vendor doesn't list now goes to ESPN behind the same sum-to-score gate, so a mirrored box score stays held. Data fix.
- **Japan's team page had no next game**: SportsAPI Pro lists the 2027 World Cup for the other World Cup-only nations but not Japan, and the ESPN supplement never asked about that competition. It does now, and a test ties `ESPN_LEAGUES` to the registry. Data fix.
- App: `reminder-coverage` took a time-TBC Six Nations seed as the next kickoff off-season. Test-only, no build.

## Checks
- **A 🟢** No men's tests announced before the Six Nations (Fri 5 Feb 2027). No games this week, so no override or calendar row to check.
- **B 🟢** All six finals are FT in nations.json. Wales 40-10 Japan confirmed. `score-mirrors.json` is empty.
- **C 🟢** check-competitions OK. rnc-2026 is complete and current inside its window; 6n-2027 and rwc-2027 are offered.
- **D 🟢** All six finals are on both teams' pages with the same score.
- **E 🟢** Snapshot refreshed; `npm test` 775/775 after the fix. `check:reminders` can't reach the CDN from here.
- **F 🟢** 9 failures, all Mon 30 Nov 08:30–10:15 (#232, fixed). 91 runs cancelled while queued behind a burst. 12 finals bursts, 6 rebase conflicts, each published on the next pass. TestFlight matches the newest app code; 1.3.21 is live.
- **G 🟡** "As of 23 Nov" predates the finals; World Rugby's 30 Nov update lands at today's 08:00 run.
- **H 🟢** ops-status OK, nothing paging. #229 and #233 close themselves once the box scores publish.
- **I 🟢** Vendor probe healthy nightly. api-sports' lowest was 50 left. ESPN stood in for Friday's two finals until api-sports listed them.
- **J 🟢** North star W47: 523.1 average daily active devices (usage metric), +7% on W46, the previous tournament week. 4-week average 330.8, trend up. Stats job green.
- **J2 🔴 (known)** Status ok, cookie 40 days old, data through 19 Nov (#212 cap). Resets today 11:05; the 42-day re-read heals the gap.
- **K 🔴** HTTP 400, "reached your specified API usage limits": 12 calls on Sun 29 Nov, about 40 on Mon 30 Nov and 34 on Tue 1 Dec, all falling back to Gemini (down to Flash-Lite). Sonnet's daily review failed too. Notes: 8, no duplicates. No outlet Ready.

## Watching
- Tomorrow's 07:00 run: if the limit is monthly, it reset at 11:00 today.
- Nothing watches a paid model being refused; the fallback is silent. Candidate for the watchdog's editorial signals.
- Aptabase export after 11:05 today.
