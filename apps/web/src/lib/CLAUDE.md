# lib/ — data layer

## Client-safe modules (no server imports — safe in `'use client'` files)
| Module | Exports |
|---|---|
| `leagues.ts` | `LEAGUES`, `FotMobLeague` (**not** in `fotmob.ts` any more) |
| `positionGroups.ts` | `POSITION_ORDER`, `POSITION_SECTIONS`, `POSITION_RING`, `effectivePositionGroup(player)` |
| `mantraPositions.ts` | `MANTRA_POSITIONS`, `MANTRA_POSITION_COLOR`, `guessMantraPositions` |
| `clientCache.ts` | `fetchJsonCached(key, url, {refresh})` + `CACHE_KEY.{analytics,fixtures,form}(leagueId)` — sessionStorage (15 min) in front of an API GET; `refresh` bypasses it and sends `?refresh=1`. Also `cacheGet/cacheSet` |
| `injuryDate.ts` | `isReturningToday(info)`, `isInjuryActive`, `isInjuryListed`, `isShownHealed` |
| `fixtureDifficulty.ts` | `DIFFICULTY_STYLE` (1 = hardest/red … 5 = easiest/green) |
| `teamStrength.ts` (+ `teamStrengthCoef.json`) | pure Elo + xG-form match model: `applyMatch`, `predictOutcome`, `emptyRatingState` |
| `tourScoring.ts`, `tourModules.ts` | tour scoring + formation assignment (pure; see tour/CLAUDE.md) |
| `nameMatch.ts` | `matchMantraPlayer()` fuzzy FotMob↔mantrafootball matching |
| `suspensionRules.ts` | `YELLOW_CARD_BAN_THRESHOLD` (default 5), `yellowCardBanThreshold(leagueId)` / `yellowCardWarningThreshold(leagueId)` (per-league override from `leagues.ts`; Ukraine = 4) |
| `testUtils.ts` | test factories (`makePlayer`, `makeMatch`, `makeForm`) — tests only |

## Server-only modules
`fotmob.ts` + `fotmob/*`, `fotmobCache.ts`, `espn.ts` (ESPN public API — the schedule fallback when FotMob `www` is blocked; the only module that talks to ESPN, `docs/espn.md`), `upl.ts` + `uplCache.ts` (upl.ua official suspension list, league 441), `sofascore.ts` (pure parsers + `mergeSofascoreMatches`, also run by `scripts/sofascore/{import,export}.ts` — keep it import-free) + `sofascoreStats.ts` (pure linking/season rating/form) + `sofascoreStore.ts` (reads/writes `sofascore_matches`, merged with the repo snapshot `sofascoreSnapshot.ts` ← `src/data/sofascore-<league>.json`, written by `scripts/sofascore/export.ts`), `sofascoreSync.ts` (CLIENT-side sync run by the "Sync Sofascore" button — the browser reads Sofascore, posts to our API), `leagueForm.ts` (league form from fixtures, Sofascore-enriched for Ukraine), `mongoCache.ts`, `fixturesCache.ts`, `mantraFootball.ts`, `mantraFootballCache.ts`, `injuries.ts`, `suspensionCheck.ts`, `squadStats.ts`, `availabilitySuggestion.ts`, `teamRatings.ts` (builds/reads `team_ratings`, `attachStrength`), `mongodb.ts`.

## Caching (details: `docs/cache.md`)
- `mongoCache.ts` `withCache(collection, filter, CACHE_TTL.X, fetcher, {forceRefresh})` is **stale-while-revalidate** (`freshMs` / `staleMs`, deduped background refresh). TTL values live in `CACHE_TTL` in code — trust the code over docs.
- **Fetcher contract (details: `docs/cache.md`):** a fetcher passed to `withCache` throws when the upstream cannot be read; `[]` / `null` mean a real "nothing". A swallowed failure gets stored as an answer (cards for 7 days, odds, form). Wrappers degrade without storing (`getMatchOddsCached` → null).
- `mongodb.ts` connects **lazily** on the first `getDb()` (and checks `MONGODB_URI` there). Never connect or throw at module top level — `next build` imports every route module without env vars (Vercel build failed on this).
- New cached FotMob call = add fetcher to the matching `lib/fotmob/*.ts` file (use `fotmobFetch`, never raw `fetch` — MongoDB is the only cache layer), wrapper to `fotmobCache.ts`.
- Fixtures: `fixturesCache.ts` (`withCache` wrapper, collection `fixtures_league`; converts the table-position Map to/from a record; FotMob first, ESPN fallback). Mantra positions: `mantraFootballCache.ts`.
- Authenticated mantrafootball calls (login, roster) are never cached/persisted. All mantrafootball.org HTTP goes through `mantraFetch` (`no-store` + 15 s timeout) — don't use raw `fetch` there.

## FotMob wrapper (`lib/fotmob/*`, barrel `lib/fotmob.ts`) — main functions
Import from `@/lib/fotmob` in server code (barrel re-exports everything). Files: `types.ts` (all interfaces), `http.ts` (**`fotmobFetch(url, 'default'|'player'|'cdn')`** — the only way to hit FotMob: headers, `no-store`, 15 s timeout; plus `FOTMOB_HEADERS`, `playerDataHeaders`), `cdnStats.ts`, `league.ts` (season ids + `fetchLeagueData`), `teams.ts`, `players.ts` (injury/rich stats/recent matches/search), `matches.ts` (odds, card events). Client code: `import type` from the barrel; runtime import only `@/lib/fotmob/matches` (`fetchMatchOddsClient`).

| Function | Purpose |
|---|---|
| `fetchLeagueTeams(leagueId)` | Teams from league table (www — returns `[]` when blocked) |
| `fetchLeagueTeamsFromCdn(leagueId, seasonId)` | Fallback: clubs read from the CDN `goals` + `goal_assist` lists (id + name, no short name); `getLeagueTeamsCached` uses it when the table gives nothing |
| `fetchTeamPlayers(teamId, teamName)` | Squad + season stats; falls back to `fetchTeamPlayersFromLineup` when `squad.squad` is null (Ukrainian clubs) |
| `getTeamPlayersCurrent(leagueId, teamId, teamName)` (`leagueSquads.ts`) | Squad as the game sees it: `buildCurrentSquads` (`currentSquads.ts`, pure) takes WHO is where from mantrafootball.org (`mantra_positions`: every game player with his current club), and the FotMob record (id, portrait, stats) from `fotmob_players` where the name matches. Players FotMob doesn't know get a NEGATIVE id (`-mantraId`), a placeholder portrait and zero stats — `/api/players/[id]/*` answers 400 for them, callers already tolerate it. FotMob players not in the pool are dropped. Mantra club → team is a one-to-one assignment (`assignClubs`). Used by `/api/teams/[id]/players?leagueId=` (squad editor); memoised 2 min per league |
| `fetchTeamPlayerStats` | Map playerId → stats |
| `fetchLeagueRatingStats` / `fetchLeagueStatsList` / `fetchLeagueAllPlayerStats` | CDN stats (`data.fotmob.com`); exact keys in `CDN_STAT_CONFIG` — wrong key = 403 |
| `fetchLeagueSeasonId` / `fetchLeaguePreviousSeasonId` | Season ids |
| `fetchLeagueData(leagueId)` | One call → `{ tablePositions, matches, currentRound }` (all fixtures) |
| `fetchMatchOdds` (server) / `fetchMatchOddsClient(id, leagueId)` (→ `/api/matches/[id]/odds`) | 1×2 odds; needs `FOTMOB_CCODE3` + `FOTMOB_BETTING_PROVIDER`. FotMob ids only; ESPN-schedule ids use `espn.ts` `fetchEspnOdds` via `getEspnOddsCached` |
| `fetchLeagueSeasonData(leagueId, season?)`, `fetchMatchXg(matchId)` | Season matches + season labels (any season) / team xG of a finished match — feed `teamRatings.ts` |
| `fetchPlayerRecentMatches`, `fetchMatchCardEvents` | Form + card events (used by form route, suspension check) |
| `fetchPlayerCurrentTeam`, `searchFotMobPlayer`, `fetchPlayerPrimaryPosition` | Player lookup helpers |
| `fetchPlayerRichStats` | `playerData` endpoint — **Turnstile-blocked** server-side; needs `FOTMOB_COOKIE`. Injuries: use `getPlayerInjury()` in `injuries.ts` (DB override → FotMob). Removed as dead: `fetchPlayerInjuryInfo`, `fetchPlayerSeasonStats` (see git history) |

Endpoints: `www.fotmob.com/api/data/{leagues,teams,playerData,matchOdds}`, `data.fotmob.com/stats/{leagueId}/season/{seasonId}/{statKey}.json`.

### FotMob quirks (full list: `docs/fotmob-api.md`)
- Matches at `data.fixtures.allMatches` (not `data.matches`); `home.id`/`away.id` are **strings** → `Number()`.
- Score is `status.scoreStr` (`"2 - 1"`).
- Belgium has split table (`data.tables[].table.all`).
- `data.fotmob.com/stats/441/...rating.json` → 403 (only goals.json works for Ukraine).
- LaLiga playoffs reset roundName to 1,2… → `buildTeamFixtures` filters `!m.finished`.
- Odds: Ukrainian users use `ccode3=UKR&bettingProvider=22Bet_Ukraine`.

## MantraFootball.org (`mantraFootball.ts`; docs: `docs/mantrafootball-api.md`)
`resolveMantraLeagueId`, `fetchMantraTournamentPlayers` (official positions — source of truth for `mantraPositions`), `mantraLogin`, `fetchMantraTeamRoster` (cheerio HTML parse). Cached wrapper: `getMantraTournamentPlayersCached`.

## Injuries / suspensions
`injuries.ts`: `getPlayerInjury`/`getPlayerInjuriesBatch` — Mongo `player_injuries` overrides beat live FotMob. `suspensionCheck.ts` (server): `getLeagueSuspensionInfo` (cards from match events) + `addOfficialBans` (overlay of the league's official list, `suspensionSource` in `leagues.ts`; only `'upl'` exists). Thresholds come from client-safe `suspensionRules.ts` (default 5 yellows, per-league override via `yellowCardBanThreshold` in `leagues.ts`).

**Sofascore (all leagues, `docs/sofascore.md`):** Sofascore 403s servers, so minutes/starts/results (and ratings only for `sofascoreRatings` leagues = Ukraine) come from a snapshot the user's browser collects (button) into Mongo; `getLeagueForm` (used by Analytics **and** My Team) and `getSquadSeasonStats` overlay it on FotMob and fall back silently. The same snapshot carries **cards** (`cards` on each match) and the **absences** (`sofascore_availability`: injuries / suspensions ahead of each team's next match) that replace FotMob's unreachable card events and `injured` flags: `addSofascoreSuspensions` / `getSquadSuspensionInfo` (`suspensionCheck.ts`) and `getPlayerInjuriesBatch(players, { leagueId })` (`injuries.ts`).

`upl.ts`: `uplFetch` (the only upl.ua HTTP call), `parseUplSuspensions` (players table of `/en/people/suspensions` — the page has 4 tables, only the first is players), `matchUplBans` (name-token coverage + same club; UPL prints "Surname Given", cup/UPL-2/U-19 bans ignored, ambiguous matches skipped). Cached by `uplCache.ts` (`upl_suspensions`, `CACHE_TTL.UPL_SUSPENSIONS`).
