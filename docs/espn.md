# ESPN — schedule fallback

FotMob's `www.fotmob.com/api/data/*` is blocked for the app (401/403, Dec 2026), so the league schedule (next fixtures, results, table) can no
longer be read from it. `lib/espn.ts` reads the same data from ESPN's **public site API** (no key, no account) and is used by
`getLeagueFixturesCached` (`fixturesCache.ts`) whenever FotMob fails or answers empty. FotMob stays the first try, so nothing changes if it comes back.

Leagues: `espnSlug` in `leagues.ts` — 47 `eng.1`, 55 `ita.1`, 40 `bel.1`, 87 `esp.1`. **Ukraine (441) is not covered** (ESPN answers 404): its schedule
stays as stale as the cache; a calendar source for it (upl.ua?) is not built.

## Endpoints (`https://site.api.espn.com/apis/site/v2/sports/soccer/{slug}/…`)
| Path | Gives |
|---|---|
| `teams` | the league's teams (ESPN ids, names, logos) |
| `teams/{id}/schedule` | this season's **played** matches of one team (scores are `{ value }` objects) |
| `teams/{id}/schedule?fixture=true` | this season's **upcoming** matches of that team |
| `apis/v2/sports/soccer/{slug}/standings` (note `v2`, no `site`) | the table, `rank` per team |

A full league refresh is ~2 requests per team + 2 (≈ 40 for 20 teams, 1–3 s); it runs through the usual SWR cache, `fixtures_league` (`source: 'espn'`
in the stored document). `scoreboard?dates=a-b` answers 400 for ranges — that is why the per-team schedules are used. Postponed / cancelled matches
are skipped (they return with a new date).

## What has to be derived
- **Team ids.** ESPN ids ≠ FotMob ids; squads and the cached schedule use FotMob's. `buildTeamIdMap` matches clubs by name (`clubNameScore`: tolerant to
  "Royal … SC", "KV…", "St."/"Sint", prefixes; ≥ 0.8; each club once) against the clubs we already know (squad teams + the previous cached schedule).
  A club that matches nothing gets the **negative** of its ESPN id (and the ESPN logo) — its matches still show; squad teams always map because they
  come from the squad itself.
- **Round.** ESPN has none. A match gets *the larger number of earlier matches of its two teams + 1* (`deriveRounds`) — exactly "matches played so
  far + 1", which `estimateStartProb` needs. `currentRound` = round of the earliest unplayed match.
- **Match ids.** ESPN event ids (9+ digits; FotMob's are 7), which FotMob's odds endpoint answers with HTTP 500. Odds for them come from ESPN itself
  (below). Without odds the own match model (`fix.strength`) / table difficulty is used.

## Odds
`GET …/soccer/{slug}/summary?event={id}` → `pickcenter[]` (DraftKings): `homeTeamOdds.moneyLine`, `drawOdds.moneyLine`, `awayTeamOdds.moneyLine` as
**American** lines (`-105`, `+260`) → `americanToDecimal` (`+n` → 1+n/100, `-n` → 1+100/n) gives the `{home, draw, away}` the Tour page uses (verified against
real matches of all four leagues, Dec 2026). Lines open about a week before kick-off: before that `pickcenter` is missing → `null` ("no odds yet",
cached for the odds TTL, so it appears on its own). `/api/matches/[id]/odds?leagueId=` picks the source: `espnSlug` of the league + an ESPN-shaped id
(`isEspnEventId`) → `getEspnOddsCached` (collection `espn_odds`), anything else → FotMob. ESPN failing throws inside the fetcher, so nothing is stored.
Ukraine has no ESPN, so it keeps FotMob ids and FotMob odds.

## Caveats
Unofficial and undocumented: the format or access can change like FotMob's did. The Tour page's data-freshness banner (`lib/dataFreshness.ts`) shows
it when the schedule goes stale again. The shared `LeagueMatch` shape is unchanged; team ratings (`team_ratings`) are still keyed by FotMob ids and
are not refreshed from ESPN.
