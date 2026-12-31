# Working agreements

## Ship it — don't ask

This repo feeds a hobby app, not a mission-critical service, and every change is
one revert away from undone. Interrupting to ask for approval costs more than the
mistakes it prevents.

**Once Nico has asked for a change, carry it all the way through without checking
back**: make the change, open the PR, merge it. A merged PR is the expected end
state of a request, not a step that needs its own sign-off. The same goes for the
follow-on steps — a failing workflow, a second push to get a job green.

**Report after, not before.** Say what shipped and anything that surprised you.

**Give Nico every time in Sydney time.** Crons, run timestamps and check-ins
are UTC under the hood; convert before reporting (AEST is UTC+10, AEDT is
UTC+11 from the first Sunday in October to the first Sunday in April) and
label it "Sydney time". A bare UTC time in a report is a bug.

### Still worth stopping for

- Something genuinely destructive or irreversible — force-pushing over other
  people's commits, deleting branches or data, rewriting published history.
- A real fork in the design where the options look materially different and
  picking wrong means redoing the work. Ask with the options costed, then
  implement the answer end to end.
- Anything where Nico's answer would change *what* gets built, rather than
  merely confirming that it should be.

Everything else: proceed.

## Code gets better over time

Nico cares about the long-term shape of both repos. Use the `codebase-design`
vocabulary (vendored in `.claude/skills/`), leave a hot spot deeper than you
found it within the change's scope, and run `/improve-codebase-architecture`
about monthly. The backlog, glossary and ADRs for both repos live in the app
repo (`docs/ARCHITECTURE_IMPROVEMENTS.md`, `GLOSSARY.md`, `docs/adr/`); this
repo's candidates are D1–D5 there. The top one is D1: `generateEdition` has no
tests because it fetches its own news.

## The trust standard

Fans use a score app only while they trust it. So this comes before any new
feature, in every session. One question each, one number each, one check:

| | What a fan may count on | Measured by | Target |
|---|---|---|---|
| **Reliable** | every file arrives, whole, and is the newest one made | share of hourly looks where that is true | 99.5% a month |
| **Accurate** | who plays, when, and the score are right | hours a wrong fact was visible; finals confirmed outside our vendors within a day | 0 hours, all finals |
| **Timely** | a live score is minutes old, a result follows full time | per Test: longest minutes behind ESPN, minutes from full time to result; off match days, nothing past its age limit | 6 and 5 minutes |

**What keeps it:**

1. **`feed-contract.mjs`, before anything is published.** Every job that commits
   a file the app downloads runs `--hold` first. A broken file goes back to the
   published copy and phones keep the last good one. A new feed, or a field a
   screen starts to rely on, gets its line in `CONTRACTS` in the same change.
2. **"App trust check", every hour, all year** (`trust-check.mjs`; the Worker
   starts it on the half hour). It downloads what a phone downloads and holds it
   against our newest files, ESPN asked afresh, and Wikipedia, which shares
   nothing with our vendors: missing games, kickoffs, home sides, finals. It
   starts the keyless repairs itself, three tries at most, and leaves what is
   left in the "App trust check" issue, marked **For Claude**.
3. **"Live Test check", every five minutes while a Test is on** (below).

**Who acts:** whoever finds "For Claude" in that issue, the same day, and within
the hour in a Test week. Wikipedia and ESPN are leads: settle a difference from
the union's or the competition's page. App right: say why in
`scripts/trust-acks.json` under the id. App wrong: fix it, and ask what let it
through. A fault no check saw becomes a rule, a scenario or a test in the same
change; "it won't happen again" without one is not a fix.

**The record** is on the `trust-log` branch, so it starts no publish and races no
job: `trust.json` (newest look, a tally per day), `games.json` (one row per Test:
minutes behind, minutes with the wrong side winning, minutes to the result),
`faults.json` (each fault fans could see). Never merge or delete that branch.

**Tests run on every pull request** (`test.yml`). Merge on green: a score loop in
the middle of a game pulls merged changes to `scripts/` within minutes.

Prove a change to the rules on a `claude/live-*` branch: `trust-check.yml` runs
one look there and then plants six faults in what the phones get; each must be
seen. `--dry` and `--plant <name>` do the same by hand.

## What this repo is

The data pipeline behind the iOS app, whose source lives in the private sibling
repo `nico101rsa/rugby-nations-tracker-app`. GitHub Pages serves the JSON from
this repo's root, and the app fetches it at runtime.

**That means a data fix needs no app build.** Anything wrong in `nations.json`,
`team-events.json`, `fixtures.json`, `stats.json` or `rankings.json` reaches every
installed copy — TestFlight and App Store alike — as soon as a workflow commits
it. Only a rendering change needs a new build. Say which kind a fix is when
reporting it; the difference decides whether Nico has to wait for TestFlight.

## Scheduled jobs own the data

Nothing here is refreshed by hand. Each JSON file has a workflow that owns it,
on its own cron and its own concurrency group — `.github/workflows/` comments
carry the reasoning, including why the groups are deliberately not shared.

When data looks stale, find the workflow that writes that file and check its
cadence against when the event happened, in **UTC**. Crons are UTC while the
audience is AEST/SAST, and that gap is exactly how the 2026-08-15 form-chart bug
happened: the Saturday catch-up was timed for Northern-Hemisphere kickoffs and
an Asia-Pacific test finished twelve hours from any scheduled run.

Quota is the real constraint on fixes here: SportsAPI Pro is 100 calls/day
shared across jobs. Prefer a targeted refresh over a broader schedule, and make
the no-op path cost nothing —
`scripts/refresh-played-teams.mjs` is the worked example.

**`standings.json` is derived, never edited.** `scripts/build-standings.mjs`
computes a points table for every registered competition from results already
in the repo: nations.json for the Nations Championship (pool stage only —
finals weekend repeats pairings and is excluded), fixtures.json for every
ESPN-scored competition, and the two try caches (`scripts/match-tries.json` by
api-sports id; `scripts/match-tries-espn.json` by fixture id, filled by
`scripts/espn-tries.mjs`). Both scripts run in team-events (cron daily 12:00
Sydney time in AEDT, 11:00 in AEST, plus Sun 06:00 Sydney time in AEDT; through
October 2026 GitHub started the daily run 4–6 hours late, at about
16:00–18:00 Sydney time, and the Saturday run 2–3.5 hours late, at about Sun
08:00–09:30 Sydney time), on every refresh-data tick and on every
3-minute fixtures-burst pass, so a result moves its table on the pass that
lands the score. Zero api-sports or SportsAPI Pro
calls; ESPN only for a newly finished game's try counts, and the frequent
callers pass `--recent` so a game ESPN has no counts for is re-asked only
within six hours of kickoff (the daily run takes the backlog). The file is
written only when a table changes (`updatedAt` is the last change, not the last
run), and every job that rebuilds it commits it and the cache alongside
fixtures.json and `calendar` (`fixtures-burst.test.mjs` checks). A table a try
bonus short says so (`triesPending`); a tie the data can't split publishes as a
shared rank with what it `needs`. The app takes nations.json `log` for `rnc-*` and standings.json
for everything else. Fix an input, never the output — the
next run rewrites it; the one hand edit allowed is a confirmed try count added
to a cache when ESPN never supplies it (the integrity check asks for that a
week after a season ends). The Nations Championship tiebreak order is
computeLog's and **unverified** (`tiebreakVerified: false`): never print it as
a rule.

**Every table is compared with the one ESPN publishes, daily.**
`scripts/published-tables.mjs`, run by the integrity check
(`check-competitions.mjs`, in team-events): one keyless request per competition
with results, to ESPN's standings endpoint, always with `?season=`. Points,
wins, draws, losses, points for and against, both bonus columns and both tries
columns are compared team by team (matched on ESPN's team id); a difference
files a silent issue (`table-differs`) with both numbers and that team's games
and try counts. It decides nothing by itself. This is the check that would have
caught Scotland on 18 Jul 2026: run against that table on 13 Nov it named the
row and the game. A team on a different game count is a result in flight and
is raised only after two days. The score vendor's own table is not on the free
plan.

**A Nations Championship try count is checked against the box score.**
`scripts/match-tries.json` is the first read (ESPN's rows at full time) and was
short in five of the first 24 games of 2026; on 13 Nov 2026 a user reported
Scotland a point short, four months after the game. `stats.json` holds the same
games with events that sum exactly to the final score. `scripts/try-counts.mjs`
lays every reconciled count over the cache: inside `scrapeTries` whenever the
log is built, and as a step of every refresh-data tick before build-standings.
A correction that moves a try bonus point files a silent issue.

**Every other table's try count says whether it is checked.** The Six Nations,
the World Cup and any competition added later have no second vendor, so
`espn-tries.mjs` checks ESPN against the score: an entry in
`match-tries-espn.json` is `checked: true` when ESPN's scoring rows sum exactly
to the final score in fixtures.json (`summaryTries` in `try-counts.mjs`, the
same gate stats.json is published through, penalty tries the rows leave out
included). An unchecked count is still used, is asked about again for seven
days, and two days after kickoff the daily integrity check raises it
(`tries-unchecked`) with the count and the score. Settle one from a match
report: set the counts and `"checked": true, "source": "hand"`. The Nations
Championship's first read goes through the same reader, so a count ESPN's rows
prove is right on the night. Limit: the gate has only been run on recorded
rows, not on a live Six Nations weekend; the first is Sat 6 Feb 2027 (Sydney).

The World Cup entry adds, from its first game (Fri 1 Oct 2027, 20:45 Sydney
time), `q` on every pool row, the best third-placed teams and the 16-slot
knockout bracket — each filled only once the results prove it. Two things it
deliberately does not do: apply the World Rugby rankings (the last pool
tiebreak; the app repo's `docs/DATA_RIGHTS.md` rule 1), and place an E3 and an
F3 when both qualify (World Rugby's thirds table isn't encoded): those Round of
16 slots wait for ESPN to name the teams, and the entry says so
(`needs: "thirds-rule"`).

**ESPN can take a finished league out of its API** (Wed 23 Dec 2026, Sydney
time: the Nations Championship, league 17567, three weeks after its final).
Every request for it then answers HTTP 400, and the core API says "Invalid
sport/league combination". `scripts/espn-league.mjs` tells that answer from any
other refusal. A competition that is over keeps its last published
competitions.json entry and the builds carry on, with a `::warning::` in the
log; one the app still offers fails the run, because then fans are missing
games. Nothing needs doing when the league comes back.

**The Nations Championship finals weekend is projected from the data side**
(`scripts/projected-finals.mjs`, issue #165, since 21 Oct 2026). fixtures.json
carries six `rnc-2026-final-<rank>` rows (equal conference ranks meet, the
confirmed GMT kick-offs, Allianz Stadium) built from nations.json's log on
every fixtures build, `final.projected` until every side has played six
rounds, and dropped the moment ESPN lists a real finals-weekend row. The app
projected the same pairings itself but only while an rnc-* row was in the
file, and played pool games leave it, so from the first build after the last
pool game (Mon 23 Nov) until ESPN's listing the finals vanished. The rows
are not appointments: the calendars and the storylines skip `final.projected`,
and the live-score pass never asks ESPN about one. `check-competitions`
accepts a two-conference season at its table count or the table plus its
finals (36 or 42), so ESPN's listing no longer reads as a miscount.

**The finals rows follow the table, at full time** (since Sun 15 Nov 2026).
fixtures.json is rebuilt about once a day on a Nations Championship weekend,
so rows written only by that build named the morning's pairings all day: on
Sat 14 Nov the grand final read France v South Africa for hours after New
Zealand went top of the South, and Nico saw it. Every refresh that rebuilds
nations.json's `log` (each live-burst fetch and each sweep) now re-pairs the
rows in the same pass (`refreshWithFinals` in refresh.mjs, through
`syncProjectedFinals` and `repairedFinals`) and publishes fixtures.json with
it, only when a pairing moved. The app shows the feed's rows as they are, so
this is what makes Fixtures agree with the table.

## Live scores: api-sports is the record, ESPN keeps it fresh

nations.json is the Nations Championship's live feed, and its burst is paced by
quota: one api-sports fetch every 12 minutes (100 calls a day). On its own that
left phones 12 to 36 minutes behind in Round 4 (7-8 Nov 2026: France v Fiji
showed 26-3 from 63 to 99 minutes after kickoff, the first live score of two
games landed at +27, and a 1-star review said scores were "well behind").

`scripts/espn-live-overlay.mjs` fills the gaps. Inside a live burst it reads
ESPN's league scoreboard (keyless, one request) every 3 minutes and straight
after each api-sports fetch, and lifts any row ESPN is ahead on: score, phase
(in api-sports' own 1H / HT / 2H words) and the final whistle. A lifted row
carries `status.via: "espn"`. Rules, all tested:

- A score never goes backwards on ESPN's word: ESPN is taken only when level
  or ahead on both sides. The one exception is a score ESPN itself wrote.
- A row api-sports has called FT is never touched, and `log`, the try counts
  and `triesPending` stay api-sports' own. So after an ESPN full time the
  table follows at the next api-sports fetch, up to 12 minutes later.
- It can never fail a pass. ESPN down means the last good states are laid
  again and the api-sports feed publishes as before.

**A game api-sports has not listed stands in from ESPN's listing** (since Wed
25 Nov 2026; `scripts/espn-finals.mjs`). Finals weekend has no `SCHEDULE`
rows, and api-sports' free plan opens a date only the day before (the 11:00
Sydney time sweep of Wed 25 Nov was refused Fri 27 Nov), so nobody can tell
before the eve of a final whether api-sports will list it. The app takes a
Nations Championship score from nations.json alone, so a game missing there
has no result on any phone. Now every real `rnc-*` row in fixtures.json that
no api-sports game and no `SCHEDULE` row covers (same two sides, within a
day) is published in nations.json as a row with id `espn-<event>` and week
"Finals". The overlay above lifts its score in play like any other row; at
full time the score is kept in `scripts/espn-finals.json`, because
fixtures.json drops the row a day after kickoff; and a sweep asks ESPN once
for a stand-in past kickoff that still has no final. The moment api-sports
lists the game its own record replaces the stand-in, kept score included. A
stand-in is never in the pool table. To read whether api-sports listed a
final, grep a refresh log for `[espn-finals] standing in`: a game named
there is still ESPN's. Limit: not yet seen on a real game; the first is Sat
28 Nov 2026, 03:40 Sydney time. Don't hand-edit the store; a wrong kept score
is corrected by ESPN's next read within a day of kickoff, or by api-sports
listing the game.

**Whose points are they? ESPN's list of tries and kicks says so**
(`score-witness.mjs`, since 27 Dec 2026). Two finals reached phones with the wrong
side winning: Italy 23-21 Fiji (Fri 27 Nov 2026) and the grand final, France 40-34
South Africa (Sun 29 Nov). Both times api-sports had the two sides swapped and
ESPN was right; ESPN's score was taken only when it was "ahead" on both sides, and
a later rule for an exact mirror failed whenever one vendor ran a score behind.
(Italy v Fiji was first written down as "both vendors wrong". The recorded copies
say otherwise: `scripts/fixtures/finals-weekend-2026.json`.) Every scoring event
names its team, so the running score that a source shows can only be reached one
way round. `sidesOf()` returns "right", "swapped" or null (level, or the list is
short), and only ever turns a score on "swapped". It is asked of each source on
its own, in nations.json and fixtures.json alike, and the last clear answer is
kept in `scripts/score-sides.json`. Tried on 13 recorded games: all 29 swapped
scores called, none of 231 right ones. On 109 finals of past seasons: none turned
wrongly. A new vendor or a changed event list: run
`node scripts/score-witness.mjs --audit <league> <year>`.

**The hand tables still win.** `scripts/score-overrides.mjs` puts a wrong final
right: key as the kickoff table's, `vendor` and `score` by team code, never
home/away. A row is laid over nations.json `results` in `slimGames` and over
team-events `last` in `applyHostOverrides`, only while the vendor still says the
recorded wrong score. Confirm from a match report, not from the other vendor. At
full time a swap is also kept in `scripts/score-mirrors.json`, in the same shape,
so sweeps and team pages keep it after the burst. A digest already written from a
wrong score is not rewritten by the fix: correct its sentences in nations.json
`digests` (both copies) by hand.

**A live row also carries the game's running notes** (`play`, since Sun 15
Nov 2026; `scripts/live-events.mjs`). Nico asked for a live game card: tries,
the minute, yellow and red cards with their minutes. On each overlay pass one
more keyless request per game in play reads ESPN's event summary, and the row
gets `play: { minute, at, events: [{ min, team, type }] }`. Rules:

- **No player names, ever.** Nico chose that on 15 Nov when asked, because
  this is a live surface built on ESPN's data (app repo `docs/DATA_RIGHTS.md`).
  A test fails if a fourth field appears.
- **One switch.** `PUBLISH_LIVE_EVENTS = false` strips `play` from every row
  at the next pass, on every phone, with no app build.
- **The minute is an estimate, and the app prints it with a "~".** ESPN's
  clock is stuck at 1' for this league, so the minute comes from the wall
  clock: minutes since kickoff in the first half, 40 plus minutes since the
  second half was first seen in the second, never behind the last event
  (`estimateMinute`). Stoppages put it a few minutes ahead of the referee's.
- A pass republishes for a new event or a minute five or more ahead, so a
  quiet stretch costs one Pages build in six minutes, not one in three.
- The rows are not gated against a final score. They are notes for the card
  and never feed the table.
- Nations Championship only. A test, series or tour game (fixtures.json) has
  no notes yet.
- **Seen working on Scotland v Australia (Mon 16 Nov 2026, 02:10 Sydney
  time):** all seven events arrived within 3 minutes of happening and matched
  the game, including a try ESPN gave and took back. That game is also where
  the stuck clock showed: the minute read 44' for half an hour.

A top-up commits only when a row moved ("data: live refresh, ESPN (…)"), so a
quiet stretch costs no Pages build. To read how far ESPN led api-sports in a
round, grep the refresh-data run logs for `[espn-overlay]`: every lift prints
the row before and after. If no such line appears in a live round, ESPN is not
serving this league's scores in play and the feed is back to 12 minutes.

## While a Test is on: a look every five minutes

Nico, Sun 27 Dec 2026: "build in something that when a test is live, that a
check gets done every 5 minutes, checking the app and also emails from fans,
because if something goes wrong when it's live, then it's quite critical and we
need to fix it real time." The grand final had shown South Africa winning for
three and a half hours with every job green. Two halves:

**1. The machine half, `live-check.yml`** (free, on Actions). From 20 minutes
before a kickoff to 190 after, `scripts/live-check-run.mjs` downloads the feeds
from the app's own address every five minutes and compares them with ESPN, read
separately from the pipeline, and with api-sports, every ten minutes. The rules
are `evaluate()` in `scripts/live-check.mjs`:

| Rule | Raised when | It repairs by |
|---|---|---|
| `behind` | the app has shown an old score or phase for 5 minutes or more | starting a score refresh; stopping a hung one first; publishing Pages again when main has the score and the app's address doesn't; after 15 minutes, putting the score on phones itself, and at once from then on |
| `no-source` | 12 minutes in and ESPN has no score | publishing the second source's score, else the third's |
| `mirrored`, `vendors-mirrored` | the app, ESPN or api-sports has the sides swapped | ESPN's list of tries and kicks settles it, else the third source's casting vote; the right way round is published on the same look and kept in `score-sides.json` |
| `source-frozen` | ESPN answers but has stopped, and another source is ahead | publishing that source's score, until ESPN moves again |
| `vendors-differ`, `no-final` | full times disagree; no full time 150 minutes in | two of the three sources, else the scoring list, decide; their full time replaces the wrong one |
| `not-listed`, `table`, `refresh-idle` | the game has left the list; the table is a game short after 10 minutes; no refresh is running | starting a refresh; putting the game back in the list itself while a source still has it |
| `feed-unreadable`, `fans-down` | the app's files or the fans counter don't answer twice running | publishing Pages again; deploying the fans Worker again |

**Nobody has to be awake** (Nico, Mon 28 Dec 2026: "you would need to fix it while
the live games are on and i am sleeping. that is the whole point"). Most Six
Nations games are between 1 and 7 AM in Sydney, and a Claude session that a routine
wakes may not merge. So a new kind of fault gets a repair here, never a line that
says a person will settle it. The third source is SportsAPI Pro (`referee.mjs`): the
Team pages' key and free calls, asked only while a fault needs it, 40 calls a run
at most. A settled score goes in `second-scores.json` with `over`, the score it
replaces, so a source that corrects itself wins at once. Still open to a person: all
three sources silent or split, GitHub itself down, and a table that a refresh
doesn't mend. The Nations Championship (next 2028) has its own repairs, not these.

It writes every look into one issue, **"Live Test check"** (edited, never
commented, so it notifies nobody; the weekly review leaves it open). A fault
fans can see that is still there after 15 minutes opens **"🔴 Live Test fault"**,
assigned to Nico; it closes itself. The Worker starts it on the quarter hour
while a Test is on, GitHub's timer is the second starter, and a run finding
another on watch stops.

**2. The Claude half: on duty beside it.** A routine wakes a session just before
kickoff and every hour until the last whistle. Every five minutes it:

1. Reads the "Live Test check" issue. If its time is more than 12 minutes old
   the check has died: change the "Start requested" line in `live-check.yml`
   and merge.
2. Settles anything marked "Needs a person or Claude": since 28 Dec 2026 only what
   the check could not. A session woken by a routine can't merge: it prepares the
   fix and says so in its thread.
3. Reads new fan mail (Gmail label "App support" and mail to the support
   address). A report of a wrong live score is a lead, not a fact.
4. At half time and full time, compares the app's score with a live match
   report from neither vendor. This is the only cover for a mistake both share,
   which has not happened yet.

What to fix with, all merged the "Ship it" way and on phones in about five
minutes, because the burst now pulls merged changes to `scripts/` before every
pass (`pickUpFixes`):

- **Sides swapped at ESPN, in play:** a row in `SWAPPED_GAMES`
  (`score-overrides.mjs`) with the match report as `source`. If ESPN corrects
  itself the check raises `vendors-mirrored` at once: delete the row.
- **A wrong or missing full time:** `HAND_FINALS` in `build-fixtures.mjs`
  (Nations Championship: `SCORE_OVERRIDES`).
- **A Nations Championship game in play:** its own burst holds its code in
  memory, so a merged change waits for the next run (up to 2 hours). Next one
  is 2028; make `refresh.mjs` do what `fixtures-burst.mjs` does before then.
- **The pipeline itself:** the smallest change that works, tests, merge.

Fan replies are Gmail drafts only; Nico sends every email himself. Tell him
during a game only when a fault needs his hands or fans can still see it after
15 minutes. Everything else is one line for the morning brief.

**Try it without a match:** `node scripts/live-check-run.mjs --replay
<scenario>` (`live-check-replay.mjs`: the real grand final, a hung refresh,
ESPN silent, frozen or swapped with nobody else to ask, and more; a scenario with
`right` must end with the right score on the phone). A push to a `claude/live-*`
branch plays one through the real loop and a real issue on Actions (lines
`Rehearse:` and `Every:` in the commit message). `--at <time>` is one look with
the real feeds and vendors as if it were that minute; it repairs nothing. A
fault this misses becomes a scenario.

**Every game leaves a row** in `games.json` on the `trust-log` branch (`recordLook`):
the longest the app ran behind, minutes with the wrong side winning, minutes from
full time to the result. It is what the scorecard counts.

**The score loop runs to the end of the game** (since 27 Dec 2026). It used to stop
after two hours, the 66th minute of every game, and leave the rest to the run
waiting behind it. On Sat 17 Oct 2026 that run could not save over another job's
file and phones stood on 14-43 for 74 minutes (`git-push-retry.mjs`,
`moveToUpstream`; `fixtures-burst.mjs`, `BURST_MAX_MS`).

Limits: with all three sources silent there is no score to show. A game
with no confirmed kickoff time is not watched. api-sports' free plan gives 100
calls a day, so the check stops asking at the last 25. First live use: Ireland v
England, Sat 6 Feb 2027, 07:10 Sydney time.

## The pulse and fans online now: counted in a Worker, kept in a file

`fans-worker/` is a second Cloudflare Worker (`rugby-tracker-fans`), apart from
the cron Worker so that nothing a fan sends can touch live scores. After a
game the app asks a team's followers one thing (buzzing, meh or fuming) and
shows each side's split; the Worker counts the votes in one Durable Object.
`fans-worker/src/pulse.js` holds the rules and `fans-worker/README.md` the
rest.

Since 18 Nov 2026 the Worker does two more things (Nico: "showing users online
now" and "people can give their feeling mid game"):

- **The live pulse.** The same three faces during a game. A vote with
  `phase: "live"` goes in its own table and comes back under `live` in
  `GET /pulse`; `matches` is still the full-time pulse alone, so the archive,
  the news writer and the morning email read what they always did. The Worker
  does not know whether a game is in play: the app asks only while it is.
- **Fans online now** (`fans-worker/src/online.js`, `/online`). The app pings
  when it opens and every ten minutes; the Worker counts ids seen in the last
  hour, by followed team, and deletes a row after its hour. The id is made
  per run of the app and never written to the phone. Not archived.

Since 27 Dec 2026 it also keeps **our own usage counter** (`src/usage.js`,
`/usage`), in an object of its own: the same anonymous notes the app sends
Aptabase, so the figures go on when a busy month passes Aptabase's limit
(Nico's yes of 23 Oct 2026). Only the app repo's stats job can read it. It
spends from the same free daily allowance as the pulse; the README has the sum.

It deploys by itself when `fans-worker/` changes (`deploy-fans-worker.yml`),
then checks the live Worker.

- **A vote is four fields**: the game (`2026-11-21 ENG-NZL`, the kickoff
  overrides' key), the side, the mood and a per-game random number, plus
  `phase` on a mid-game one. No address, country, install number or time.
  A ping is two: the per-run number and the followed team. `privacy.html`
  says exactly this; change the two together.
- **The Worker returns six days of games.** `scripts/pulse-archive.mjs` copies
  its answer into `editorial/pulse.json` every two hours (`pulse-archive.yml`)
  and never drops a game, so that file is the full history. Don't hand-edit it.
- **Two readers.** The news writer: `buildParams` adds the fans' verdict to a
  team's "Last result" fact when at least 30 of that team's fans answered and
  the game is under four days old (`pulseLine`), so the writer and the checker
  both see it. It is **required, and told once**: the line orders one closing
  sentence with the words "fans in the app" and the number who answered, and
  it is dropped once a run report since the game shows one of the team's
  editions carried those words (`pulseTold`). As an offer ("If you mention
  it", 13 to 17 Nov 2026) three Springbok editions saw "43 answered: 63%
  fuming" and none used it. And Nico's morning email in the app repo, which
  reads the same file from its checkout of this repo.
- **Silent tier.** A Worker that can't be reached is a log line. Nothing pages.
- **If the numbers are gamed**, stop showing them in the app. Don't add sign-in.

## Calendars follow fixtures.json

`calendar/<CODE>.ics` (the 12 tracked nations) and `calendar/all.ics` are
subscribable calendars served from Pages
(`webcal://nico101rsa.github.io/rugby-nations-tracker/calendar/NZL.ics`; the
support page links all 13 at `index.html#calendars`).
`scripts/build-calendars.mjs` builds them from fixtures.json — after the
kickoff corrections (the command-line run applies them too), never from
nations.json, which carries only the Nations Championship — and
`build-fixtures.mjs` calls it right after every fixtures.json write. So they
follow every rebuild at zero vendor calls: the daily team-events run (cron
12:00 Sydney time in AEDT, 11:00 in AEST; in practice about 16:00–18:00 Sydney
time through October 2026), its Saturday run (cron Sun 06:00 Sydney time in
AEDT; in practice about 08:00–09:30 Sydney time), every refresh-data tick that
`fixtures-refresh-due` calls due, each 3-min
burst pass, and the push-triggered rebuild (below). There is deliberately no
calendar workflow of its own: the bots commit with GITHUB_TOKEN, and those
commits never trigger `on: push`, so a workflow keyed on fixtures.json changing
would never fire. Every committer of fixtures.json puts `calendar` in the same
`git add`; `fixtures-burst.test.mjs` fails if one doesn't.

The files are byte-stable. No scores (GROWTH_STRATEGY rules out score-carrying
pushes; a played game says "Full time — result in the app."), no generation
timestamp, and `calendar/state.json` (committed) carries each event's SEQUENCE
and LAST-MODIFIED, so an unchanged event is reproduced byte for byte and a
quiet burst pass commits nothing. A moved kickoff or a TBC→confirmed flip bumps
SEQUENCE; any other change bumps only LAST-MODIFIED; a game that leaves
fixtures.json leaves the calendars and the state. Don't hand-edit either: the
next build rewrites any file whose bytes differ from what it would produce,
which is also what heals a messy merge. `.gitattributes` keeps the CRLF line
endings RFC 5545 requires. The team calendars carry a 30-minute alert on
confirmed, unplayed games; all.ics carries none.

Freshness, in Sydney time: the data is at most a day old (minutes, through the
rebuild workflow); the Pages CDN adds up to ~10 minutes; the subscriber is the
long pole and can't be forced — iOS refetches on the interval the device
chooses, Google Calendar roughly every 12–24 hours. Every event says times can
move and the app is the live source.

A calendar bug is log-only. `publishFixtures` catches it, prints
`calendars skipped: …` and fixtures.json is already written (a throw would
count toward the burst's failure limit and end it mid-match). That is the
silent tier: the weekly review sees it in the Actions log; nothing pages.

## Announced games the vendor hasn't listed

ESPN is the only source of fixtures.json, and it lists a season months after
the unions announce it. On Thu 3 Dec 2026 Nico found nothing between the Six
Nations (March 2027) and the World Cup (October): "South Africa plays, I
think, New Zealand and Australia before the World Cup." Two seed files fill
that gap, and a vendor row always replaces a seeded one:

- **A whole competition** (`scripts/seed-competitions.mjs`): the 2027 Six
  Nations. It carries a registry entry and a table, so it needs every fixture.
- **One game at a time** (`scripts/seed-announced.mjs`): a Test or a part of a
  competition a union has dated. Rows go into fixtures.json (`announced: true`)
  and into each team's `next` in team-events.json. A row stands down when the
  vendor lists the same two teams within three days, or its day has passed.
  Game by game and nothing wider: the first version also stood a whole
  competition's rows down once the vendor listed one game of it, which would
  have taken five announced games off the app with nothing to say so.

Rules for a row: a union announced the date, or the date follows from ones a
union announced, or (since Fri 4 Dec 2026, Nico's call) Wikipedia gives it;
always `timeTBC: true` (the app prints "TBC", the calendars make an all-day
event); a venue only if the source named it. A Wikipedia-dated row says so in
its `source` and also sits in the file's `WATCHED` list with a `recheckBy`
day, so it gets checked against the union. A game with no usable date is in
`WATCHED` only. An edit to either file republishes fixtures.json about
two minutes after the merge (`fixtures-rebuild.yml`), and the same run lays the
rows over the committed team-events.json (`scripts/lay-announced.mjs`, no
vendor call; a moved or deleted row takes too). It did not at first: the Team
page waited for "Team events", whose timer had already run that day, and still
read "3 Oct" the next morning.

A date entered by hand beats SportsAPI Pro's on a team's list while the seed
stands (`handDated` in `fetch-team-events.mjs`): on 4 Dec 2026 Ireland's page
gave Ireland v England as Sat 6 Feb 2027 and Fixtures gave Fri 5 Feb, the
date the Six Nations announced.

**A whole season entered by hand gives way game by game too**
(`seed-competitions.mjs`, since 27 Dec 2026). ESPN lists none of the 2027 Six
Nations yet. The seed used to stand down as soon as it listed one game, which
would have taken the other fourteen off the app, and its played games left
fixtures.json a day after kickoff, results and table with them. Now each game
stands until the vendor has a row for that pair, and a played one stays with its
result while the competition is offered: from the live check's second vendor, else
from the Team pages when both teams' lists agree, else a row in `HAND_FINALS`
under the seed's own id. `six-nations-season.test.mjs` plays the season through
with ESPN listing none, one, five or all of it; do the same for the next seed.

## The fixtures watch

`scripts/check-fixtures.mjs`, a step of "Team events" (daily), reads the
committed feeds and asks whether a fan is being shown every game, on the right
day, the same everywhere. Before it, every check asked whether jobs ran; a
feed with half the World Cup removed passed. Each rule is a pure function and
files a silent issue whose title starts **"Fixtures:"**; it publishes nothing.

| Rule | Raises |
|---|---|
| `crossFeed` | fixtures.json and a team's `next` name different games or days, or one game twice |
| `seedHygiene` | a hand-entered row still standing 21 days before its game (no vendor row means no live score and no result); a `WATCHED` lead past its `recheckBy` |
| `dropped` | a future game in the last published fixtures.json is gone from this build |
| `seasonShape` | a nation has nothing listed in a month it played two or more games in last year (looks nine months ahead; knows no competition) |
| `horizon` | a nation with no upcoming game at all, or fewer than 15 future rows in the feed |

`seasonShape` is the one that would have fired for South Africa's July to
September 2027 months before a user noticed. Where a month really is empty
this year, say why in `scripts/fixture-acks.json` (`"2027-07": "reason"` for
everyone, `"ENG 2027-07": "reason"` for one nation); an unexplained close is
filed again the next day.

**The daily machine check owns these issues**, the same day (the app repo's
`CLAUDE.md`, "Fixtures: every game a fan should see"). Take neither feed as
right: confirm from the union or the competition's own site, then fix the
input (a row in `ANNOUNCED`, a `recheckBy`, a seed's date, an ack) and close
with one line of evidence.

What the watch cannot see: a game nobody lists in a month that was empty last
year too (a one-off like the Anzac Day Test). Nothing reads a second source
yet; `WATCHED` and its re-check days are the cover.

## Kickoff overrides

The vendors list some kickoffs late — Rugby Australia's run 10–15 minutes
behind the union's own time. Policy (Nico, 26 Sep 2026): when sources
disagree, publish the EARLIER time; ten minutes early costs nothing, ten
minutes late misses the anthems. The hand-confirmed corrections live in
`scripts/kickoff-overrides.mjs` — here, not in the app, so a row reaches every
installed copy with no build.

- **Key:** `"<UTC day of the vendor time> <HOME>-<AWAY>"`, codes as
  fixtures.json prints them. One game carries three different ids across the
  feeds; the match is the one thing they agree on.
- **Rules (kickoff-overrides.test.mjs enforces them):** earlier only, same UTC
  day, at most 60 minutes — anything bigger is a reschedule and belongs to the
  vendor. `vendor` records the feed's time when the row was written: the row
  applies only while the feed still says that, so a vendor reschedule beats a
  stale row and a vendor catching up makes it a no-op. Never key a row on a
  seed or static placeholder time. Delete a row once its game is played.
- **Three feed hooks.** `publishFixtures` in build-fixtures (before the
  final sort, so the moved game re-sorts), `slimGames` in fetch-nations (the
  published `results`/`fixtures` arrays only — never the raw games cache:
  `scrapeTries` matches ESPN by the vendor's kickoff minute, so a corrected
  time there would lose the try count), and `mergeUpcoming` in
  fetch-team-events (each team's `next`, after the ESPN merge; the catch-up job
  reuses it). The calendar command line (`node scripts/build-calendars.mjs`,
  `rebuildFromCommitted`) lays the same table over the committed fixtures.json
  before it writes, so a hand run never puts a vendor time back. Each logs
  `kickoff override applied: <key> <vendor>→<date>`.
- **Every "is it on yet?" decision reads the corrected kickoff** through
  `correctedKickoffMs` (the earlier of the row's time and its correction, same
  vendor guard, writes nothing): build-fixtures' live-score candidates
  (`liveCandidates`) and played filter, `fixtures-refresh-due` and the burst's
  `inBurstWindow`. Before 12 Oct the candidates were picked from the rows
  before `publishFixtures` corrected them, so the Bledisloe (Sat 17 Oct, 15:45
  Sydney time) would have burst from 15:30 but fetched no live score until
  16:00. A new decision about kickoff goes through the same function.
- **When a row lands:** at the next fixtures rebuild (cron daily 12:00 Sydney
  time and Sun 06:00 Sydney time, though through October 2026 GitHub started
  the daily run 4–6 hours late, at about 16:00–18:00 Sydney time, and the
  Saturday run 2–3.5 hours late, at about Sun 08:00–09:30 Sydney time; or any
  live-window tick), or about two minutes after the merge through
  **Actions → "Rebuild fixtures & calendars"** (`fixtures-rebuild.yml`), the
  route for anything urgent. That workflow fires on any push to main that
  touches the override table, the calendar builder or either seed file,
  and can be run by hand; it is keyless. Don't dispatch "Team events" to
  publish a row early: that is ~25 SportsAPI Pro calls. nations.json and
  team-events.json pick a row up on their own next runs.
- **Ship a row at least a day before the game.** Calendar subscribers refresh
  slowly, and nothing can force them.
- The app's old table (`src/kickoff-overrides.js`, shipped in 1.3.9) was
  deleted in the dec-jan build, and the app's `src/feed-kickoffs.test.mjs` keeps
  it deleted. New rows go here only.
- nations.json's November rows (Rounds 4–6) are no longer noon placeholders:
  since #144 (12 Oct 2026) `SCHEDULE` in static-fixtures.mjs carries ESPN's
  confirmed kickoffs (`timeTBC: false`), and nations.json takes them at its
  next write (a sweep at 00/06/12/18 UTC, i.e. 11:00, 17:00, 23:00 or 05:00
  Sydney time in AEDT, or a live window; the first after the merge was due at
  17:00 Sydney time on 12 Oct). All 18 key and time-match their fixtures.json
  rows, so a row written against ESPN's time corrects nations.json too, and all
  three feeds move together. Two limits: once a game is inside api-sports'
  fetch window its own record replaces the static row, and if api-sports lists
  a different minute from ESPN the vendor guard leaves nations.json on
  api-sports' time (harmless, the feed wins; the nations run's log shows
  whether `kickoff override applied` fired). Finals weekend isn't in
  `SCHEDULE`: nations.json carries the finals only once api-sports does.

## Models: who writes, who checks, who reviews

`scripts/model-router.mjs` decides, per role, from the keys and the
`DIGEST_*_MODEL` repository variables. Since 2026-10-11 (the news shadow test,
`editorial/shadow/`): **Haiku 5.5** writes and fact-checks every edition and the
roundup, **Sonnet 5.5** does the post-run review, and Gemini's free ladder is
the fallback for every paid call plus the home of the two housekeeping calls
(storyline extraction, checker tuning). The fixture storylines are the one
exception: **Opus 5.5** writes them (the storyline shadow run of 2026-10-21,
"Storylines" below), with the same Haiku checker. About US$0.16 a run (12 Oct: Haiku
US$0.05 over 28 calls, the one Sonnet review US$0.11), so about US$7–8 a month
with the Saturday extra runs, against the US$12–24 budgeted; the run report's `model.anthropic` block and
the Actions log carry the real spend per model (the block is rewritten after
the review and the tuner have run, so their calls are in it too). A paid model that fails falls
back to Gemini on that call and the log says so (`fellBack`). To try another
model for a week, set the variable (any model priced in
`scripts/compare-digest-models.mjs`, or `gemini`); no code change.

**Since 17 Nov 2026 Opus 5.5 writes the news editions** (Nico: the grades had
sat at C to C+ for a month, and his Anthropic credits cover it for now). It is
the writer's default in `model-router.mjs` and stays until he says otherwise;
it does not switch itself off. About US$1.60 a run, about US$55 a month,
against the US$24 ceiling. The weekly news email's Spend block names the
writer and the month's cost at that week's rate (`costLine`), and that is
where the choice is looked at again. Checker and roundup stay on Haiku.

Don't put Opus on the daily review: it reads twelve 90-word editions and
leaves two notes, a Sonnet-shaped job. The weekly review is where the deeper
model earns its price, and it already runs there.

**The writer and the checker see our own rankings and the last year's results**
(`scripts/trusted-form.mjs`, 1 Jan 2027). A Fiji edition written from a
six-month-old preview had them ninth, above Wales; they were tenth, below, and
the checker passed it because nobody had shown it the table. A world ranking or
rating that is not in rankings.json now fails in code (`rankingIssues`), whatever
the checker says. It judges a place only in a sentence naming one tracked team,
and leaves history alone. Head-to-head counts rest on the model reading the list.

**New news sources are proposed, probed, and adopted by hand.** The review may
name up to three outlets a day for a retrieval-starved team; they land in
`editorial/source-candidates.json`, `scripts/probe-source-candidates.mjs`
finds each one's feed and counts its stories about the tracked teams for a
week, and `editorial/source-candidates.md` shows the result. Nothing adds an
outlet to `scripts/news-sources.mjs` except a person: this repo is public and
the spine carries publishers' text. The weekly review puts the ready ones to
Nico.

**Standing yes from Nico (3 Nov 2026) for France, Italy, Fiji and Argentina:**
six outlets were queued for the probe that day (L'Équipe, Rugbyrama, Midi
Olympique, OnRugby, Islands Business, Olé). Any of them that reaches "ready"
is adopted without asking again: add it to `FEEDS` with a topic filter if it is
a whole-site feed, as the 3 Nov four were. The French and Spanish ones match
through the aliases already there ("France" in "XV de France", "Pumas").

**Read a "ready" feed's dates and addresses before adopting it** (28 Dec 2026).
The probe counts items, not their age or subject: Rugby.com.ar came out "ready"
on ten stories from May 2025, and The Independent (Ireland) on politics and
court news that said "Ireland", while its rugby feed sat at another address.

**Whose story is it** (`ownership()` in `scripts/news-sources.mjs`, 3 Nov
2026). A headline that names two tracked teams belongs to the one it is about:
the team with the clearly higher subject weight. A team's shortlist still
carries another team's story, but ranks it below its own, prints it as
ANOTHER TEAM'S STORY, never lets it lift the day out of quiet, and re-drafts
an edition that leads with it while the team has a story of its own
(`findOtherTeamLead`). Results ("Scotland beat Fiji") and joint headlines
belong to both sides. A league or union name in another language belongs in
`TEAM_ALIASES` (the Italian ones are for the Italian union's feed).

## Storylines (fixture previews)

`storylines.json` at the root holds a pre-match story for every unplayed
fixtures.json game with a tracked side kicking off in the next 14 days: a
headline (≤60 characters) and 4–6 beats (history, last meeting and form,
what's at stake, team and coaching news, one spice angle), keyed by the
fixtures.json id, with the `sources` (title + url) it used. Not to be confused
with `editorial/storylines.json`, the digests' quiet-day backlog.
`scripts/build-storylines.mjs` builds it as a step of `generate-digests.yml`,
after the editions (cron 07:00 Sydney time in AEDT, 06:00 in AEST, plus the
Saturday extras at 19:00 and 23:00 Sat and 04:00 and 09:00 Sun Sydney time in
AEDT), on the same keys. The writer is **Opus 5.5 on the "dry2" brief**
(both since the shadow runs of 21 Oct 2026, below; the repository variables
`STORYLINE_WRITER_MODEL` and `STORYLINE_VOICE=preview` override them for
this step alone); the checker is the digests' (`DIGEST_CHECKER_MODEL`,
Haiku 5.5).

- **Pack only.** The writer sees a fact pack from repo data (fixtures.json,
  team-events.json + archive, rankings.json, nations.json's log for `rnc-*`)
  plus news-pool.json items whose title names a team and two searches per
  fixture (`widenFixture`: the week's news, and the previews, where the
  colour lives — without the second, Saturday's story could not say Eddie
  Jones was Jake White's adviser on the 2007 Springboks, because nothing in
  the pack did; the writer never knows what the pack doesn't). League, women's,
  age-grade and sevens items are dropped; an item over 10 days old is
  BACKGROUND and may only be told as dated history. The checker fails a
  BACKGROUND item told as current, an unsourced head-to-head total (the
  app's meetings list is not complete), a result the form list doesn't show
  (that item is another team's: the 3 Oct "Ireland beat Japan" was the
  women's game), an invented quote, and league (the digest checker's own
  `LEAGUE_CHECK_RULE`). One revision, then the old story stays.
- **The arithmetic is done for the writer.** `scripts/rankings-stakes.mjs`
  turns rankings.json into "Rankings at stake": what each result does to
  both sides' points and places (a win by 15 or fewer, by 16+, a draw), each
  side's rank history, and for an `rnc-*` game the whole table with the gaps
  to the neighbours. The exchange formula was fitted to rankings.json's own
  history (five clean weeks of 2026, residual ≤ 0.006) and **carries no home
  advantage**, whatever the explainers say; `rankings-stakes.test.mjs` pins
  those real weeks, so a formula change fails a test before it misleads a
  reader. A rank is stated only where the table settles it: a side falling
  below the twelve's lowest nation reads "12th at best", because nations the
  app doesn't track may sit in between. The writer and checker are told to
  use the lines as printed and never recompute. Rights: a projection from the
  published table under a public formula, in prose; the same exposure class
  as the table itself (app repo `docs/DATA_RIGHTS.md`, 2026-10-01 entry).
- **Neutral grounds, venues and finals.** `scripts/host-overrides.mjs` rows
  can mark a game `neutral` (the 2025 PNC final in Salt Lake City; the vendor
  listed Japan at home and the first published story said Fiji won "in
  Japan") and carry a `venue` and a `stage` ("final": the vendor's league
  name says only "Knockout Stage"). The pack then says "neutral venue,
  neither side at home", names the ground, and flags "the same ground as
  this game" when the venues match.
- **The shadow run (21 Oct 2026) and the writer.** `scripts/storyline-
  shadow.mjs` wrote the seven upcoming fixtures on Gemini (free), Haiku 5.5,
  Sonnet 5.5, Opus 5.5 and Fable 5.1 from the same packs, with the Haiku
  checker on every draft: 35 stories, US$2.78, records and the method in
  `editorial/shadow-storylines/`. Opus 5.5 was the only writer with no
  material error on any first draft (7 of 7 published) and read best; Sonnet
  5.5 was accurate and plainer at half the price; Haiku read like the
  spreadsheet it came from and failed twice; Gemini invented a venue and an
  injury and failed twice; Fable 5.1 wrote the best single lines at four
  times Opus's price, failed twice and leaked "[2]" citation marks. The run
  also exposed four harness faults, fixed the same day: a 190-word cap every
  paid model overshot (17 of 35 first drafts revised on length alone; now
  150 asked, 200 allowed), a checker that called a winner-first scoreline
  ("a 40–21 defeat") reversed, a checker shown source URLs it could not see
  in the pack (it called them invented; it now sees the copy only), and copy
  about "the only meeting the app holds" (now a gate failure). Rerun it from
  Actions → "Storyline shadow (model comparison)" (inputs: models, days,
  fixture, cap, voice) or, from a cloud session that can't dispatch, by
  pushing a change to the harness on a `claude/*` branch with the inputs as
  commit trailers (`Shadow-Models:`, `Shadow-Days:`, `Shadow-Cap:`,
  `Shadow-Fixture:`, `Shadow-Voice:`, which takes a comma list to set briefs
  side by side on the same packs); the workflow runs once and commits the
  records to that branch, and a push that edits `build-storylines.mjs` runs
  it too. The dispatch is capped at US$8 by default; a
  push without trailers runs one writer (Opus 5.5) under US$1, a smoke run
  for the edit, because any push touching the harness runs it (the #173
  push did, on all five writers: US$2.23). The markdown record lists every
  news item a pack carried, dated, so a run doubles as a probe of what the
  search found. `node scripts/build-storylines.mjs --force [--days N]
  [--fixture JPN-FIJ]` rewrites by hand after a prompt change.
- **The brief (the "voice").** Nico read the morning's stories as accurate
  wire-service previews and asked for "the dry wit", so `build-storylines.mjs`
  carries two briefs for the same pack and rules: `preview` (the checklist
  he approved on 20 Oct: history, form, stakes, news, a spice angle, 4–6
  beats) and `dry` (find the one angle first; the friend who knows the game,
  dry, exact, a touch of wit, never a hype man; places in words, never
  rating points — the gate refuses "85.56"; the people in the pack; 3–5
  beats). Two blind judges scored the same seven games three ways
  (`editorial/shadow-storylines/README.md`, the blind round): the preview
  brief 3.9/10, Opus on the dry brief 6.3, Fable on it 6.1, agreeing on the
  winner in all seven games; the preview won none. The same evening
  `dry2`, the dry brief with the judges' three notes ruled out (the angle
  held from the headline to the last line; a first beat that adds a fact
  rather than restating the headline; one outcome in one sentence inside a
  rugby beat, never a beat of arithmetic; scores with the point they make;
  a name only with the thing that makes it matter; three to four beats; an
  ending that lands), beat dry 14 verdicts to 0 on the same seven packs,
  6.9 to 4.6 (`2026-10-21-blind2.json`). **dry2 is the default**; a story
  written under another brief is rewritten at the next run, and the same
  harness grades a new brief in fifteen minutes: write it as a fourth
  voice, push with `Shadow-Voice: dry2,<new>`, and judge blind.
- **Cost.** Cached by pack hash: nothing is called while a game's facts are
  unchanged and its story is under 18 hours old; then the search runs and
  the story is rewritten only if the news list moved. A new result, ranking
  or kickoff rewrites at once; at most 12 stories a run. On Opus 5.5 about
  US$0.06 a story including the Haiku check (US$0.10 with a revision), so
  roughly US$0.10–0.50 a day in a test window, nothing between windows,
  ceiling ~US$1 a run; a November-sized month is about US$10–15. The Actions
  log prints `storylines spend`. Sonnet 5.5 halves it, Haiku 5.5 is a tenth.
- **Silent tier.** The step is continue-on-error and the script exits 0
  (`storylines skipped: …` in the log). The file is written only when a story
  changes or a game leaves the window; never hand-edit it, fix the input.
- The app needs a build to show it (a rendering change); the data itself
  then needs none.

## Alerts: who gets pinged

Nico does not review ops output; the scheduled **Claude weekly review** does
(Tuesdays 07:17 Sydney time all year: the routine's cron is in Sydney time, so it is
Monday 20:17 UTC in AEDT and 21:17 UTC in AEST). So
automation has two tiers, and `scripts/notify.mjs` holds the switch: silent
unless a caller passes `page: true`.

- **Page — pings Nico.** Only the watchdog, and only when a user-facing job
  (`refresh-data.yml`, `team-events.yml`, `generate-digests.yml`) stays broken
  despite the automatic retry: *still* overdue on a watchdog run after an
  earlier run re-dispatched it, with no success since (about a day down), or
  overdue on three watchdog runs in a row (the re-run lands but its own
  schedule doesn't keep it current; refresh-data's 6h limit is far shorter
  than the watchdog's day). One "⚠️ Rugby Tracker ops alert" issue, assigned
  and @mentioning him. Its signature is the set of paged jobs and nothing
  else, so one outage is one ping; another job joining adds one comment;
  recovery closes it with no comment. If he closes it while the outage goes
  on, it stays closed: `ops-status.json` keeps the page he was sent (`page`),
  and only a job not in it opens a new one. The watchdog runs daily at 22:15
  UTC, plus 10:15 UTC (21:15 AEDT) **in November only**, for the match
  weekends. GitHub's start delays (the 10:15 cron's is unmeasured) put those
  two runs as little as ~8h20 apart, which is why the heal-to-page floor
  (`PAGE_AFTER_HEAL_HOURS`) is 6h and not 12. Keep it under the shortest gap
  between runs if the cadence changes. The second run doesn't double the
  quota spend: `team-events.yml` (SportsAPI Pro, ~25 calls) is re-run at most
  once every 20h (`reHealAfterHours`), though it is checked and paged on
  every run.
- **The cron Worker is watched too (13 Nov 2026).** It is not a workflow, so
  the watchdog reads it through what it does: the newest refresh run titled
  `cloudflare-worker`, whatever its result (`aliveBy` on its `WATCHERS` row).
  Three hours of silence and the watchdog redeploys it (`deploy-worker.yml`);
  still silent on a later run and it pages, because the usual cause by then is
  an expired dispatch token, which needs Nico's hands (`worker/README.md`).
  Before this only the weekly health check looked, over 7 days, while the
  Worker was starting 9 refresh runs in 10.
- **A fault during a Test (27 Dec 2026).** The live check's "🔴 Live Test
  fault" issue is assigned to Nico when fans can still see something wrong
  after 15 minutes of repairs ("While a Test is on").
- **"App trust check" (27 Dec 2026)** is silent and never assigned. It is open only
  while something is left for Claude; the trust routine and the daily check read it.
- **Silent — everything else.** The watchdog re-dispatches any overdue job
  first (self-heal) and records the state in `editorial/health/ops-status.json`
  and `ops-status.md`: current signals, heal attempts and streaks, a 35-day
  change log (the newest entry always kept), committed only when something
  changed. Day counts, the latest reworded headline and the ladder's report
  date are kept out of it, so a signal that just carries on commits nothing.
  A workflow whose run history can't be read is `unknown`: not re-run, not
  paged, and never the reason a page closes. Repeat leads, the model ladder on its
  last rung, squad gaps and the catch-up job never page. The weekly health
  check commits `editorial/health/<week>.md` and files no issue and sends no
  email (email is opt-in: repository variable `HEALTH_EMAIL=1`). The rankings,
  competitions, vendor-probe and box-score checks still file their
  deduplicated issues, with no @mention and no assignee.

The weekly review reads `editorial/health/ops-status.md`, the newest
`editorial/health/<week>.md` and `editorial/source-candidates.md`, triages
the open silent issues, and is the only
other thing that escalates to Nico (its own "🚨 Weekly review <week>: …"
issue, raised only when something needs him).

**No email is sent from this repo (Nico, 10 Nov 2026).** His morning email
comes from the private app repo (`owner-email.yml` there: a daily, and on
Sydney's Tuesday the weekly, which carries the news-quality week read from
this repo's `editorial/reviews` and `editorial/runs`). It lives there because
it carries private figures and this repo's logs are public.
`news-weekly-email.yml`, the Monday news-quality summary, ran once and was
disabled by Nico in Actions the same day; the file and its script stay, so
re-enabling the workflow brings it back. The daily briefings, alerts and
weekly health report were switched off on 9 Nov (#187).

Don't add an `@nico101rsa`, an `--assignee` or a default-on email anywhere
else. If a new check really is an outage, route it through the watchdog's
page tier and its "still down after a retry" rules. One caveat this can't fix
from code: if Nico watches the repo on "All activity", GitHub still notifies
him on every new issue, which is why the silent tier keeps issues for rare
data-correctness tickets and puts routine findings in files.

## News shadow test (6–12 Oct 2026) — closed

One week of production writer prompts replayed on paid models, recorded in
`editorial/shadow/` (`README.md` there has the method and the grading). It
decided the model split above on 11 Oct; its workflow steps were removed on
12 Oct. The records are public and were never fact-checked, which is why each
opens with a `notice`.

## A result is symmetric — never trust one team's record alone

`team-events.json` holds twelve **separately-fetched** per-team records, so a
single game exists twice and either copy can be missing. A tracked-vs-tracked
international is one game with two sides: a result present on one side and
absent from the other is a vendor gap, not a fact about the match.

`mirrorMissingResults` in `scripts/fetch-team-events.mjs` rebuilds the absent
side from the side that landed. Two rules it encodes, both easy to break:

- **Only the scoreline travels.** `tries` and `cards` are per-team counts
  belonging to whichever side reported them, so a mirrored row carries null.
  Copying them across would credit an opponent's tries to the wrong team.
- **The repair runs BEFORE the vendor call**, in both `fetch-team-events.mjs`
  and `refresh-played-teams.mjs`. This is load-bearing, not stylistic: the fetch
  throws when the vendor answers nothing, so a repair placed after it is never
  reached in the exact case it exists for. It also costs zero calls, which
  matters on a 100/day tier.

The vendor's home side isn't always the host either: SportsAPI Pro listed
Fiji at home for the 2026 PNC final in Tokyo, and the feed has no venue to
correct it from. `scripts/host-overrides.mjs` holds the hand-confirmed hosts
(key `"<UTC day> <VENDOR HOME>-<VENDOR AWAY>"`, applied only while the vendor
still says that), laid over both writers' output after the mirror.

Don't diagnose a missing game from one team's entry, and don't move the mirror
after the fetch. Both were the 2026-08-23 bug: New Zealand's 22 Aug loss charted
for South Africa and not for New Zealand.

## SportsAPI Pro: flaky in August, healthy since

The free tier has returned 503s for five days; the nightly `team-events` job
logged 36 of them and skipped all twelve teams on 23 Aug. It is **not**
team-specific — South Africa probed worse than New Zealand — and the results
(`last`) endpoint is sicker than fixtures (`next`).

It recovered: `vendor-probe-log.json` shows every one of the 30 nightly probes to
7 Nov 2026 healthy. `scripts/vendor-probe.mjs` records health nightly to
`vendor-probe-log.json`.
**Read that log before claiming anything about vendor health**, and don't assume
this vendor is up when planning work that depends on it. The likely answer is
moving the results call onto keyless ESPN, which already feeds `next` through
`scripts/fetch-espn-fixtures.mjs`.

## Handing unfinished tasks to Nico's PA

Unfinished tasks for Nico's PA go in `~/Documents/Life-os/journal/admin-tasks.md`
(append, date-stamp `YYYY-MM-DD`, heading `## From <project name>`); don't edit
other sections. That file is the one thing `/pa` reads every session, so anything
appended there gets picked up.

A remote session (Claude Code on the web) has no access to that path — hand the
list back in chat instead, formatted ready to paste, and say why. The PA's own
rules live at `~/Documents/Life-os/agents/administrator.md` if they are needed.
