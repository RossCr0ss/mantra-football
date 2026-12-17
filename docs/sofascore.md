# Sofascore (all leagues; ratings only for Ukraine)

FotMob's `www.fotmob.com/api/data/*` (leagues, teams, playerData) is blocked for the app (CloudFront 403/401, no CORS), and for
league 441 it never had player ratings. Every league has a `sofascoreTournamentId` in `leagues.ts` (47 → 17, 55 → 23, 40 → 38, 87 → 8,
441 → 218), and Sofascore supplies, per player and match: **minutes, starts, goals, assists, the result — the form** (My Team + Analytics + tour
start probability).

**Ratings** come from Sofascore only where `sofascoreRatings: true` (Ukraine, where FotMob has none). Everywhere else the season rating stays
FotMob's (`data.fotmob.com` CDN, still reachable) and Sofascore form entries carry `rating: null`: the tour weights were fitted to FotMob ratings and
Sofascore's scale differs, so the two are never mixed. Suspensions come from upl.ua (`docs/player-availability.md`).

## How data gets in: the "Sync Sofascore" button
Sofascore answers **server-side** requests with HTTP 403 (checked from Node and curl, www and api hosts) while the same API sends
`access-control-allow-origin: *`. So the **user's browser** reads it: the **Sync Sofascore** button (top-right of the league nav, only for leagues with
`sofascoreTournamentId`) runs `lib/sofascoreSync.ts` client-side:
1. `GET /api/leagues/441/sofascore` → ids of the matches already stored **complete** (with `cards`; a match imported before cards were read is read again);
2. Sofascore `unique-tournament/218/seasons` → newest season id (fallback `sofascoreSeasonId` in `leagues.ts` — update it every season);
3. `events/round/{1..}` until an empty round → every finished match; only the **new** ones get `event/{id}/lineups` **and `event/{id}/incidents`** (cards) (≈250 ms between requests);
4. each match is parsed in the browser (`parseSofascoreMatch`) and posted in batches of 8 to `POST /api/leagues/441/sofascore`, which re-validates
   (`sanitizeSofascoreMatch`) and upserts into Mongo. A match whose incidents cannot be read is stored without `cards`, so the next sync retries it;
5. **absences**: the lineups of every team's *next* match (`notstarted` events of the rounds already read; ≤ 24 requests) → `missingPlayers` → posted as one
   snapshot `{ availability: { teams } }`, which replaces the league's stored one. Always re-read, not only for new matches.
   Then the page refreshes.

The button syncs the league whose page you are on (first sync of a 380-match league ≈ 4 min at 250 ms per request — two requests per match; later syncs only fetch new matches. The first sync after cards were added reads every match again). Belgium's play-off rounds use a different URL scheme and are not covered. Click it after matchdays; a second click with nothing new says "Up to date". If Sofascore refuses the browser too (403/429) the button shows the reason.
We do not try to evade the block (no header tricks, no proxies, no headless browsers). **It is a snapshot** — ratings only change when someone syncs.

### Production without any database writes: the bundled snapshot
The button works from `localhost` but gets 403 from the deployed domain (observed Dec 2026; Sofascore decides — likely per-origin — and we do not work
around it). So production reads a **snapshot committed to the repo**: `apps/web/src/data/sofascore-<leagueId>.json` per league (`lib/sofascoreSnapshot.ts`; leagues nothing was synced for hold an empty file).
`getSofascoreMatches` merges it with `sofascore_matches` (the database wins per `eventId`; only the newest season is used), so production works with an
empty database and local dev picks up fresh syncs immediately.

Update loop after matchdays: **click Sync Sofascore on localhost (once per league) → `node scripts/sofascore/export.ts` (all leagues; `--league 47` for one) → commit the JSON → deploy.**
The export **never shrinks a snapshot**: it writes the union of the database and the file already on disk (database wins per `eventId`, newest season only — `mergeSofascoreMatches`), and a league with nothing in the database keeps its file untouched. This matters because the sync button skips every match the status endpoint lists, and that list includes the bundled snapshot — so a database that was only synced incrementally holds just the newest matches. (Before this rule an export from such a database overwrote the committed files with the incremental subset, or with empty ones.)
Unused substitutes are left out of the files. (~550 KB for 14 UPL rounds; a full 380-match league ≈ 2 MB. The bundled data is public match statistics; keep the repo private if Sofascore's terms matter to you.)
Alternative that writes to the production database instead — **no redeploy, so the better way to keep injuries and suspensions current** (they change every few days):
`TARGET_MONGODB_URI=<uri> node scripts/sofascore/copy.ts --all` (or `--league 47`; `--dry-run` counts and needs no target). It copies matches and the absences snapshot after a local sync; it
never deletes, never replaces a production match that has `cards` with a copy that lacks them, and replaces the absences only with a snapshot taken later. Production reads the database over the bundled files,
so the new data shows at once. The deployed "Sync on localhost" button stays disabled on purpose: Sofascore refuses browsers on other origins (403) and we do not work around it.

### Fallback without the button
`scripts/sofascore/collect.browser.js` (paste into the DevTools console on sofascore.com → downloads a JSON file) +
`node scripts/sofascore/import.ts <file.json> [--dry-run]` (Node ≥ 22.18, `MONGODB_URI` from `apps/web/.env.local`) do the same through a file.

## Cards, injuries and suspensions (the FotMob `www` replacement)
FotMob's match events (cards) and team `injured` flags are unreachable while its `www` API is blocked, so Sofascore is the source for them — verified live on all
five leagues (Dec 2026, probes `scripts/sofascore/probe*.browser.js`):
- **Cards**: `event/{id}/incidents` → `incidentType: "card"`, `incidentClass` `yellow` / `red` / `yellowRed` (2nd yellow), `isHome`, `time`, `player.id`, `rescinded`. Stored as `cards` on the match
  (`absent` = not imported yet, `[]` = nobody carded). Feeds the yellow count and "red in the last match" (`cardSummaryFromSofascore` → `addSofascoreSuspensions`, never lowering FotMob's own count).
- **Absences**: `event/{id}/lineups` → `{home,away}.missingPlayers[]` of an **upcoming** match, present even before the lineups are confirmed. Entry: `type` `missing` / `doubtful`, `reason`, `description`,
  `expectedEndDate`, `player`. Codes seen: **1** injury / illness (description names it), **11** yellow-card accumulation, **12** yellow-or-red-card suspension, **13** red-card suspension,
  **3** disciplinary charge, **4** national team / club decision (`absenceKind`; unknown codes = "other"). Stored per league as one document `sofascore_availability` (+ `availability` in the exported snapshot file).
- **Ukraine (441) has no `missingPlayers` at all** — only cards. Its bans come from upl.ua, its injuries from nothing (see `docs/player-availability.md`).
- How the app uses them: `matchAbsences` links an entry to a squad player (club + name, ambiguous → skipped); `missing` injuries / national-team duty / club decision become `PlayerInjuryInfo`
  (name, expected return date) ahead of FotMob's flag (`getPlayerInjuriesBatch(players, { leagueId })`); `missing` suspensions become `nextMatchBan` (auto-Suspended on My Team);
  `doubtful` is ignored. The snapshot is only as current as the last sync — its age shows in the Tour-page banner.

## Data model
Collection **`sofascore_matches`** (plus the bundled snapshot with the same shape) — one document per finished match, key `{ leagueId, eventId }`, index `{ leagueId, seasonId }`, plus `importedAt`.
Shape: `SofascoreMatch` in `lib/sofascore.ts` (header + `players: SofascorePlayerRow[]`: `rating`, `minutes`, `started`, `goals`,
`assists`, `birthDate`, …, optional `cards`). The newest `seasonId` present for the league is the one used. Collection **`sofascore_availability`**: one document per league `{ leagueId, fetchedAt (server time), teams: [{ teamId, teamName, eventId, startTimestamp, missing: SofascoreAbsence[] }] }`.

Endpoint facts (from a real HAR, fixture `lib/__fixtures__/sofascore-event-16413008.json`):
- `lineups.{home,away}.players[]`: `statistics.rating` (null for short cameos / unused subs), `statistics.minutesPlayed`,
  `substitute` (false = starting XI), `statistics.goals` / `goalAssist`, `player.dateOfBirthTimestamp`.
- **An entry's own `teamId` is the parent club for loaned players** (4 of 46 in the sample) — the parser takes the team from the lineup side.
- The `…/team-events/total` endpoint only lists each team's last ~3 matches; the full season comes from `events/round/{n}`.
- Not imported: other incidents (goals, substitutions), odds (FotMob already has them), xG, heat maps.

## How the app uses it (`lib/sofascoreStore.ts`, `lib/sofascoreStats.ts`, `lib/leagueForm.ts`)
- **Linking** Sofascore players → squad players (FotMob ids): club by name similarity (`clubSimilarity` ≥ 0.8), then the player by name token
  coverage ≥ 0.85, else a unique shared surname (≥ 0.9) when no squad teammate shares it. Ambiguous → not linked (no data beats wrong data).
- **Season rating** (`getSquadSeasonStats`, only `sofascoreRatings` leagues): mean of rated appearances replaces FotMob's `rating` (and fills missing matches/minutes); a squad player FotMob has no entry for (Ukraine: only `goals.json` is reachable, so every non-scorer) gets one created. Used by the
  analytics and tour pages. There is no prior-season Sofascore data, so the early-season prior stays FotMob (empty for Ukraine).
- **Form** (`getLeagueForm`, used by `/api/leagues/[id]/form` and the My Team page): built **entirely from the imported Sofascore matches**
  (`formFromSofascore`): the team's last 5 league matches with score, opponent and the player's minutes / rating / started / goals / assists.
  FotMob's fixtures (`www` → 401) and per-player `playerData` (Turnstile) are unusable for this league, so there is nothing to merge with. A match
  whose squad list lacks the player = did not play (0 min). Card flags are not imported. A player Sofascore can't be linked to falls back to the
  FotMob team results. Feeds tour `formRating` and the suggested Start %.
- Any failure (no import, Mongo error, unlinked player) falls back silently to the FotMob behaviour.

Tests: `lib/sofascore.test.ts` (real fixture), `lib/sofascoreStats.test.ts`, `lib/sofascoreSync.test.ts` (mocked fetch). Not verified live: the browser→Sofascore call from our origin (needs a real browser).
