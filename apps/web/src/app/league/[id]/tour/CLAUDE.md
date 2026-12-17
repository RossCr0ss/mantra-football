# Tour (matchday selection)

Page: `page.tsx` (UI + data loading only). Logic lives in `lib/`:
- `lib/tourScoring.ts` — `calcScore` (expected Mantra points × start probability; fitted weights in `SCORE_WEIGHTS`), `ScoreBreakdown`, `matchContext`, `estimateStartProb`, `recentFormRating`, `isBlocked` (algorithm: `docs/scoring.md`; how the weights were fitted: `docs/scoring-research.md`, re-fit with `scripts/weights-research`)
- `lib/tourModules.ts` — `MODULES` (formations — **source of truth**, slots per module), `POSITION_MALUS`, `getSlotPenalty`, `effectiveScore`, `enrichPlayers`, `assignModule`, and the formation choice: `pickTopModules` (top 3 formations, best first; `pickBestModule` = its first) — each formation's XI comes from the **exact** `solveModule` (DP over slot masks with a Pareto front of score × back-line rating), ranked by effective scores + team defence bonus via `defenceBonusPoints` / `assignmentScore`. `assignModule` / `improveAssignment` (greedy + hill-climb) are only the baseline the tests compare against
- Formation/position reference: `docs/mantra-rules.md`

## Rules
- Squad of 26 (exactly 3 GK) → **11 main** (1 GK + 10 outfield, slot 0 = GK) + **9 subs** (≥1 GK on bench).
- `lineupStatus` `injured|suspended` → excluded from auto-select. The page also overlays **live injuries** (`lib/liveInjuries.ts`: active, non-healed injury ⇒ virtual `injured`, source `auto`) — see `docs/player-availability.md`; `availabilityPct` multiplies the final score (0 → never selected).
- Out-of-position slots lose `malus × 15 × startProb` score units (`POSITION_MALUS`, −1.5 / −3; linear, like the real game).

## Auto-select timing and logging
- The first auto-select waits until `players` are enriched with the **final odds** (`playersReady`: odds loaded in the same batch as `oddsMap`). Before, it ran on the table-difficulty fallback, which the backtest shows is clearly worse.
- Auto-select shows the **top 3 tactics** (`components/tour/TacticOptions.tsx`): the best is applied, clicking another card puts its XI on the pitch (`applySuggestion`). A pinned formation chip → a single suggestion, the cards are hidden.
- Each auto-select without a pinned formation POSTs a snapshot (`buildTourLogEntry`, `lib/tourLog.ts`) to `/api/leagues/[id]/tour-log` (one document per league + round, the last one wins) — always the #1 suggestion.

## Data freshness banner
`components/tour/DataFreshnessBanner.tsx` ← `lib/dataFreshness.ts` (`assessTourFreshness`, pure): red when a team's "next match" is already in the past in our schedule (FotMob `www` could not be refreshed), when no team has an upcoming fixture (every score is 0), or the schedule is > 72 h old; amber for 24–72 h, or when ≥ half of the matches have no bookmaker odds. Also amber when the **form** is behind (league with a Sofascore source and no imported matches, or the newest imported match older than 10 days — `sofascore` of `/api/leagues/[id]/form`, built by `getSofascoreFreshness`), and when the **injury flags** are frozen (`updatedAt` of `/api/leagues/[id]/injuries` = the newer of the oldest `fotmob_players` document of the squad's teams and the Sofascore absences snapshot: amber > 48 h, red > 7 days; hand-marked injuries still apply). The schedule message names ESPN when `source` of the fixtures response is `espn`. Inputs: `cachedAt` + `source` of `/api/leagues/[id]/fixtures`, the loaded odds, `sofascore`, `updatedAt`. Card freshness is not checked (no cheap measure).

## Fixture difficulty (last-resort fallback)
Order of match context in `calcScore`: bookmaker odds → own model (`fix.strength`, Elo + xG form, `docs/scoring.md`) → the table difficulty below.

`buildTeamFixtures` (`lib/fixturesCache.ts`): `difficulty = clamp(ceil(opponentTablePos / totalTeams * 5), 1, 5)`. Top opponent → **1 = hardest (red)**, bottom → **5 = easiest (dark green)**. Styles in `lib/fixtureDifficulty.ts`. `calcScore` uses the 1X2 odds; difficulty only supplies the win/opponent-win probabilities when odds are missing.

## Editing tips
- Change scoring/formations in `lib/`, not in the page; update `docs/scoring.md` / `docs/mantra-rules.md`. Changing a weight = re-fit (`scripts/weights-research`), then update `SCORE_WEIGHTS`, the table in `docs/scoring.md` and `tourScoring.weights.test.ts` together.
- `page.tsx` (~470 lines) = data loading + state + layout only. UI pieces live in `components/tour/` (`PitchView`, `TourCards`, `tourUi`).
