# Scoring weights — research notes (October 2026)

How the weights of `calcScore()` (`docs/scoring.md`) were derived from historical matches, what the backtest showed, and how to repeat it when the rules or the data change. Code: `scripts/weights-research/` (README there). Numbers below are from the run of 2026-10-09.

## Question

The old score was a sum of hand-picked terms on arbitrary scales (`(rating−6)×15 + (difficulty−1)×4 + winProb×15 + position stats + minutes + team form`). Are those weights any good, and what is the best formula for choosing the XI?

## Data

| | |
|---|---|
| Matches | 3,138 finished league matches: Premier League, Serie A, LaLiga, Belgian Pro League × 2024/25, 2025/26, 2026/27 (to early Oct) |
| Per player and match | FotMob `matchDetails`: rating, minutes, events (goals, penalties, own goals, cards, subs), ~40 match stats — 135k appearances + 41k "absent" rows (in the team's last 10 squads but not in this one: injured / rotated) |
| Odds | FotMob `matchOdds` 1X2 for 91 % of matches (available for finished matches too) |
| Mantra positions | official `position_classic_arr` from mantrafootball.org, matched by name for 2,257 of 4,333 players (rest: most common Mantra position of their FotMob starting slot) |
| **Ground truth** | Mantra points per appearance from the official rules: FotMob rating (6.0 if played without one) + goal bonus by native position (penalty +2) + assist + earned/saved/conceded/missed penalties + own goal + cards + GK saves and conceded goals + clean sheet (≥ 60 min, none conceded while on the pitch). Mean 7.11 per appearance = 6.78 rating + 0.33 bonuses |

Ukraine is excluded: Mantra uses SofaScore ratings there (6.5 default), FotMob's are not the base score. The app still applies the same weights to the Ukrainian league — treat them as unvalidated there.

All features are **point-in-time** (only matches before the one predicted) and built exactly like the app builds them (season-to-date totals blended with last season, same fallbacks).

## Method

* Split by time: weights fitted on matches before 2026-02-15, evaluated after (23k appearances, 1,944 simulated squads). The final weights are re-fitted on everything; the numbers below are from the hold-out fit.
* **V** = expected Mantra points of a player who starts: per position group, ridge regression (α = 1000) with sign constraints (win prob ≥ 0, opponent win prob ≤ 0, stats ≥ 0). **P** = probability of starting: logistic regression. Score = `15 × P × (V − 5)`.
* Evaluation that matters: a **squad simulation** with the real code (`calcScore` + `pickBestModule` incl. formation choice, malus and defence bonus). For every league-round, random 26-man squads (3 GK + 23 outfield by position quota, 78 % regulars / 22 % rotation players) pick their XI with the old and the new engine; the realised Mantra points of the XI (+ the real defence bonus) are compared, paired per squad. A starter who does not play scores 0 (no bench modelled).

## Findings

1. **A single match is mostly noise.** The fitted linear model explains 3–10 % of the variance of a starter's points (GK 3 %, DEF 8 %, MID 10 %, FWD 7 %), and a gradient-boosting model on all features is no better (correlation with a starter's points 0.25 vs 0.26). Expect modest gains from any formula; the old one is not "wrong", it is mis-weighted.
2. **Match context beats player quality.** Points of a starter ≈ +1.0 per unit of own win probability, −0.6…−1.3 per unit of opponent win probability, positively for draws for GK/DEF (clean sheets) and negatively for attackers. The old formula had an own-win term only (15 units ≈ 1 point per unit — correct) but no opponent term, plus a redundant `difficulty` term (a worse proxy of the same thing; the odds-based version is 0.18 correlated with points, difficulty 0.10).
3. **The season rating is over-weighted.** One point of season rating predicts only 0.55 points of the next match's rating (regression to the mean) and, once context and attacking stats are in, 0.03–0.17 points of the total. The old weight was 15 units = 1 point per rating point. (Setting it to 0.5 or 1.0 for every group instead of the fitted value changes the simulated result by +0.17 ± 0.18 / −0.09 ± 0.21 — i.e. the XI is not sensitive to it, but there is no case for the large weight.)
4. **Defensive stats (tackles, interceptions, clearances, blocks, fouls…), team form and difficulty add nothing** beyond the terms above (incremental held-out R² ≈ 0). Attacking output does: xG × goal bonus, key passes, big chances created (assists a little). The old position-specific formulas were largely noise.
5. **Playing time is the biggest lever.** Average minutes per appearance (old "minutes" term, AUC 0.75) ignores rotation; the share of the team's minutes played (AUC 0.81) works much better; with the last 5 matches' starts/minutes it is 0.84–0.85 (in the app where Sofascore form exists, see `docs/player-availability.md`). The new model without start probability is *worse* than the old formula (−2.2 points); with it, it is better by +3.4.
6. **Calibration is good.** Held-out starters: mean predicted 7.41 vs realised 7.43; by decile of prediction 6.64→6.63 … 8.28→8.45. Start probability is slightly conservative for regulars (0.88 predicted vs 0.93 realised in the top decile).
7. The **malus** was applied only to the rating component, floored at 0 — a weakly rated out-of-position player lost almost nothing. The real game subtracts it linearly; `effectiveScore` now does too.

## Backtest: realised Mantra points of the chosen XI (+ defence bonus)

1,944 simulated squads, hold-out period (Feb–May 2026 + the first rounds of 2026/27). Δ = new − old, ± 95 % CI of the paired difference.

| Availability information | old | new | Δ |
|---|---|---|---|
| none (`availabilityPct` unset) | 72.0 | 75.4 | **+3.4 ± 0.35** |
| `availabilityPct` = "suggested" from the last 5 matches (what the Team page stores) | 75.7 | 76.8 | **+1.1 ± 0.26** |
| lineup known (oracle availability) | 82.0 | 82.7 | **+0.7 ± 0.18** |

For scale: random XI 64.3, perfect hindsight 89.9. 7 points = 1 team goal in Mantra, so +3.4 ≈ +0.5 goals per tour without availability input, +1.1 ≈ +0.16 goals with it. The gain is positive in every league and period (no availability: Belgium +2.3, Premier League +4.0, Serie A +3.0, LaLiga +4.6, each ± 0.7; with suggestions Belgium +0.3 ± 0.5, others +0.8…+2.1).

Ablations (with suggested availability, vs the full new model): without attacking terms −0.1 ± 0.13, without odds context −0.3 ± 0.2, without rating −0.3 ± 0.15. Blending the suggested availability with the minutes model: 0 → +0.94, 0.3 → +1.13, 0.5 → +1.10, 0.7 → +0.77 (0.4 used). Replacement level 0…5 equal, 6.5 worse.

Takeaway: **who plays** decides the XI; the individual weights matter at the margin. Make sure every player has an availability (Team page suggestions), and keep the minutes model for those who have none.

## Follow-up (2026-10-19): where the remaining gap is, and is an own match-strength model worth it?

Scripts: `sim/run_regret.sh` + `sim/report_regret.py` (regret decomposition), `match_model.py`, `incremental_value.py` (own match model). Same 1,944 simulated squads / 3,138 matches, weights fitted before 2026-02-15.

### 1. Regret: players or formation?

Realised points of the XI (+ defence bonus), average of 1,944 squads. "Hindsight" = rank by the real points.

| Availability | engine | engine XI, hindsight-best formation | hindsight XI, engine's formation | hindsight XI + formation |
|---|---|---|---|---|
| none | 75.4 | 79.2 | 88.6 | 90.3 |
| suggested (Team page) | 76.8 | 80.3 | 88.7 | 90.3 |
| lineup known (oracle) | 82.7 | 84.8 | 89.0 | 90.3 |

* **Formation choice is a small lever and the engine does it right**: with the same scores, the formation the engine picks realises **+1.3 ± 0.16** over an average formation (+1.4 with suggestions, +2.2 with known lineups) — real skill, not noise. The "+3.5 for the perfect formation" is mostly the maximum of 12 noisy numbers, not attainable.
* **Who plays is the gap**: knowing the lineup is worth +6 points (76.8 → 82.7). The remaining ~7.5 to hindsight is performance noise (a single match explains 3–10 % of the variance of a starter's points) and cannot be bought with a better formula.
* Practical consequence: improve the **start-probability input** (recent starts/minutes per player, injuries, suspensions, press-conference lineups) before touching match-difficulty terms.

### 2. Match difficulty: odds vs own model vs table

Own model (`match_model.py`, strictly point-in-time): Elo (goal-difference aware, home advantage, shrink between seasons) and an xG-form model (exponentially weighted team xG for/against, half-life 8 matches → Poisson λ). Walk-forward 1X2 evaluation on 1,373 matches with odds (Oct 2025 →):

| 1X2 model | log loss | vs odds |
|---|---|---|
| bookmaker odds (de-vigged, recalibrated) | 0.971 | – |
| own: Elo + xG form | 1.003 | +0.033 ± 0.014 |
| Elo only / xG form only | 1.012 / 1.009 | +0.04 |
| Elo from the current season only (all the app has today) | 1.030 | +0.059 |
| league table: position + points per game | 1.026 | +0.055 ± 0.021 |
| odds + own model | 0.972 | **+0.002 ± 0.004** |

* **The odds already contain everything the own model knows** (form, strength, injuries, home advantage): adding it changes nothing. Same for the player-points model: own λ for / against and clean-sheet probability as extra regressors on top of the odds change held-out MSE by 0.000–0.005 ± 0.006–0.009 per position group (GK +0.026 ± 0.026) — nothing. **Do not add a hand-made difficulty on top of the odds** and do not add a separate "team form" term (consistent with finding 4 above).
* Where the own model is useful: **when there are no odds** (≈ 9 % of historical matches; far-ahead fixtures; the app's 22Bet feed may miss more). Fed into the points model instead of odds, it loses 0.02–0.03 MSE per starter (DEF 2.140 vs 2.117 with odds) while the app's table fallback (5 steps) loses 0.09–0.11 (DEF 2.223): own vs table ΔMSE +0.07…+0.12, significant for DEF/MID/FWD.
* **But** that model needs previous-season results (Elo carry-over) and team xG from `matchDetails`. A season-only Elo (what `fixtures_league` holds) is no better than the table (1.030 vs 1.026). So the fallback upgrade requires persisting team ratings across seasons (or fetching last season's results) — not built.
* Own λ_total (xG form) correlates with the total goals of a match at 0.136 (odds' |log ratio| 0.077), i.e. goals/clean-sheet information that 1X2 odds lack, yet it did not improve the points model above (the signal is too weak against the noise of a single match).

### 3. Start probability (`start_prob.py`)
Hold-out AUC / log loss of "does he start": minutes share (current model) 0.807 / 0.534; suggested % alone 0.829; **current blend with the suggestion 0.842 / 0.493**; a logistic model on the minutes share + last-5 starts and minutes 0.852 / 0.480; plus squad membership / absences and last-10 starts 0.860 / 0.465. Refitting the 60/40 blend does not help (the blend is already optimal, linear w = 0.5…0.6 equal). Weighting the last-5 *minutes* above *starts* in the suggestion (0 % starts) gains only +0.004 AUC. The remaining gain (0.860) needs "was he even in the matchday squad" — which the production form feed (`playerData.recentMatches`) does not tell. Start probability is near saturation with the inputs available.

### Decisions
* `calcScore` stays as is: no evidence that any extra match-difficulty term helps.
* **Done (2026-10-19): Elo + xG form replaces the table fallback when odds are missing** (`lib/teamStrength.ts`, `lib/teamRatings.ts`; ratings persisted in `team_ratings`, last season replayed on the first run; the python reference and a golden test keep both in sync). The refit weights are unchanged — the model only substitutes the odds-derived probabilities. Checked live on the Premier League: Elo top = Manchester City, Arsenal; Arsenal–Everton at home 71 / 20 / 9.
* Start probability is near saturation with the available inputs (§3); what is left is better lineup information (injuries/suspensions/press conferences), then a smooth defence-bonus term.
* Backtesting the user's **real** tours: since 2026-10-19 the tour page stores each recommendation (`tour_logs`, `/api/leagues/[id]/tour-log`); after a few rounds join them with the realised points.
* Found while doing this: the first auto-select on the tour page ran before the odds had loaded (i.e. on the table fallback) — fixed (`playersReady`).

## Caveats

* **The old baseline is flattering to the old formula.** The backtest feeds it correct stats, but the production data are partly broken: the CDN `shots` field is the shot *accuracy %* (Haaland 2025/26: 46.8 vs 59 shots on target of 126), `foulsCommitted` / `bigChancesMissed` / `possessionWonFinal3rd` are not totals either, and `successfulDribbles`, `aerialsWon`, `dribbledPast`, `highClaims` are never fetched. The new model avoids all of these (`docs/refactor-backlog.md` §10).
* CDN stat lists are top-N lists: a missing player reads as 0. Backtest features are complete, production ones are not — the new terms use fields present in the lists for most players (of the 537 PL players: xG 83 %, key passes 82 %, big chances 61 %); the rest are mostly low-minute players with a low start probability anyway.
* Squads are random, not auction squads; the starter who does not play scores 0 (a bench would soften it); Mantra positions are proxies for ~30 % of the appearances (players who left the league); the backtest used the goal bonus rule in force since 01.06.2026 for all seasons (ratings are unaffected, bonuses are small).
* Odds are Bet365 (GB) pre-match prices resolved by FotMob; the app fetches 22Bet (UKR). Same market, slightly different overround — the fit uses raw `1/odds` like the app.
* GK scores are hardly predictable (R² 3 %); the GK pick is essentially "the one most likely to play".

## Ideas not done

* Per-player recent matches (starts, minutes, ratings of the last 5): FotMob's `matchDetails` was the research source, but the app can no longer read FotMob's `www` API (401/403, Dec 2026); the app's form comes from the Sofascore snapshot (`docs/sofascore.md`), start-probability AUC 0.81 → 0.84 where it exists. Checked and **not worth doing**:
  * *Form rating in the score* (`seasonRating × 0.6 + last-5 rating × 0.4`, 78 % of hold-out starters have ≥ 3 rated matches): hold-out MSE of the points model changes by +0.0003 [−0.0003, +0.0008] (blend 0.2 / 0.4 / 0.6 and "last 3" all within ±0.0015, every position group within its CI). The rating weight is only 0.03–0.17 points per rating point, so a different rating barely moves the prediction. Form ratings therefore stay unused.
  * *Squad membership / absence* (logistic on minutes share + last-5 starts/minutes + times in the matchday squad + times absent + last-10 starts): AUC 0.8604 vs 0.8518 without it and 0.8417 for the current 60/40 blend (log loss 0.465 / 0.480 / 0.493). That would mean replacing the blend by a logistic model with its own coefficients for about +0.01 AUC — inside the noise of the realised-points simulation (±0.26 per tour, suggestions are worth +1.1 in total). Not shipped. The Sofascore form entries could carry it later (Sofascore leaves unused substitutes out of its files, so "absent" and "unused sub" are not distinguishable there today).
* Replace the defence bonus step function by its expected value (a smooth function of the defenders' predicted ratings) — the oracle gets 1.4 bonus points per tour, the engine 0.55.
* Fix the CDN extraction (`shots`, fouls, …) and use xA / shots on target (xA is in match stats but not in the CDN lists).
* Position-specific replacement level / a real bench model.

## Reproduce

See `scripts/weights-research/README.md`: `fetch_data.py` → `build_table.py` → `features.py` → `fit_weights.py holdout|all` → `export_sim.py` → `sim/run_sim.sh` + `sim/report.py`. Fetching takes ~10 minutes, everything else under a minute. Re-run when the Mantra rules change (`build_table.py` encodes them) or at the start of a season, then update `SCORE_WEIGHTS`, `docs/scoring.md` and `tourScoring.weights.test.ts`.
