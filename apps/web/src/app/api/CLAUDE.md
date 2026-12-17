# app/api/ — route handlers

**Conventions (use `lib/apiUtils.ts`, don't hand-roll):** `parseLeagueParam(params.id)` → supported league or `apiError('League not found', 404)`; `parseIdParam(raw)` for player/team/match ids (strict positive int, `null` otherwise → `apiError(..)` 400); `findLeague(id)` when the id comes from query/body. Wrong ids never reach FotMob/Mongo (prevents cache pollution with arbitrary league ids). Read request bodies defensively (malformed JSON → 400, not 500).

Route handlers are thin: parse id → call a `*Cached` function (`lib/fotmobCache.ts`, `fixturesCache.ts`, `mantraFootballCache.ts`, `injuries.ts`) → `NextResponse.json`. Support `?refresh=1` → `forceRefresh` where data is cached.

| Route | Method | Purpose |
|---|---|---|
| `/api/leagues/[id]/teams` | GET | League teams |
| `/api/leagues/[id]/analytics` | GET | Season stats for saved squad (team stats + rating + 19 CDN categories via `getLeagueAllPlayerStatsCached`); exports `PlayerAnalytics` type |
| `/api/leagues/[id]/fixtures` | GET | Upcoming fixture per squad team (`fixturesCache`), with `strength` (own Elo + xG model, `teamRatings.ts`) once the league's ratings exist; also `cachedAt` and `source` (`fotmob`/`espn`) of the stored schedule |
| `/api/leagues/[id]/sofascore` | GET, POST | Sofascore import status / store what the browser sync collected: `{ matches }` (parsed matches with cards) or `{ availability: { teams } }` (injuries / suspensions ahead of each team's next match; replaces the league's snapshot, `fetchedAt` stamped server-side). Leagues with `sofascoreTournamentId` only; payloads re-validated |
| `/api/leagues/[id]/form` | GET | Last 5 team matches per squad player (`lib/leagueForm.ts`); Sofascore leagues add minutes/ratings/starts. Also `sofascore: { matches, latestMatchAt } \| null` — how far that data reaches (freshness banner) |
| `/api/leagues/[id]/injuries` | GET | Active injuries of the saved squad `{ injuries: Record<playerId, PlayerInjuryInfo> }` (override → live FotMob flag; healthy players omitted; "healed" overrides are included with `cleared: true`, so clients must filter with `isInjuryActive`). Used by the tour page via `applyLiveInjuries`. Also `updatedAt` = when the FotMob team data behind the flags was last refreshed (oldest team; freshness banner) |
| `/api/leagues/[id]/suspensions` | GET | Suspension / yellow-card info via `getSquadSuspensionInfo` (FotMob card events → Sofascore cards + `nextMatchBan` → `officialBan` overlay when the league has `suspensionSource`) + `yellowCardBanThreshold` |
| `/api/leagues/[id]/mantra-positions` | GET | Official Mantra positions for the tournament |
| `/api/leagues/[id]/mantra-import` | POST | Import mantrafootball team by id → matched `SquadPlayer[]` preview (not saved) + unmatched; needs `mantra_session` cookie; 409 if roster is from a past season |
| `/api/mantra-auth/login` | GET / POST / DELETE | auth status / log in (sets httpOnly `mantra_session`, 12 h) / log out |
| `/api/teams/[id]/players` | GET | Team squad (`?teamName=` required). With `&leagueId=` the squad is the game's current one (`getTeamPlayersCurrent`: mantrafootball.org decides clubs, FotMob lends id/portrait/stats; unknown players get negative ids) — the squad editor always passes it |
| `/api/squad/clubs` | POST | `{ leagueId, dryRun? }` — re-syncs the saved squad's `teamId/teamName` with the current clubs (`findClubMoves`), saves them, answers `{ moved }`. Behind the "Refresh team info" button |
| `/api/matches/[id]/odds` | GET | 1×2 odds (cached). `?leagueId=` — an ESPN event id of an ESPN-sourced schedule is answered from ESPN (`getEspnOddsCached`), a FotMob id from FotMob |
| `/api/leagues/[id]/tour-log` | GET / POST | stored tour recommendations (`?round=`) / upsert the engine's recommendation for (league, round) — written by the tour page after the first auto-select with final odds (`tour_logs`) |
| `/api/squad` | GET / POST / PATCH | read (`?leagueId=`) / replace / update one player's `mantraPositions`, `lineupStatus`, `availabilityPct` |
| `/api/players/[id]/injury` | GET / PUT / DELETE | injury info (DB override → FotMob) / manual override (`{cleared:true}` = healed) / delete override |
| `/api/players/[id]/stats` | GET | Rich stats w/ percentiles (needs `FOTMOB_COOKIE`) |
| `/api/players/[id]/form` | GET | Recent matches for one player |
| `/api/players/[id]/team` | GET | Player's current club (`?refresh=1`) |

Never call FotMob/mantrafootball URLs directly here — go through `lib/`.
