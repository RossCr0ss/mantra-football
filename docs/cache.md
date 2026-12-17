# Cache Strategy

There is **one** caching layer: the MongoDB SWR cache. All `fetch()` calls in `fotmob.ts` / `mantraFootball.ts` use `cache: 'no-store'` (no Next.js fetch/ISR cache), so every MongoDB miss goes straight to FotMob.

- API routes always go through the MongoDB layer (`fotmobCache.ts`, `fixturesCache.ts`, `mantraFootballCache.ts`).
- Server pages that call raw `fotmob.ts` functions are **uncached** — use a `*Cached` wrapper instead.

---

## Why MongoDB instead of in-memory / Redis?

MongoDB is already running for squad persistence. Adding Redis would increase infrastructure complexity with no benefit at this traffic level. The MongoDB cache survives server restarts (unlike in-memory) and is straightforward to inspect and clear manually.

---

## MongoDB stale-while-revalidate cache (`mongoCache.ts`)

`withCache(collection, filter, ttl, fetcher, { forceRefresh })` where `ttl = { freshMs, staleMs }`:

| Cached doc age | Behaviour |
|---|---|
| `< freshMs` | Serve immediately |
| `freshMs → staleMs` | Serve immediately + deduplicated silent background refresh |
| `> staleMs` or no doc | Synchronous fetch, store, serve |
| Fetch fails and a stale doc exists | Serve stale (graceful degradation) |

`forceRefresh: true` (UI "Refresh" button, `?refresh=1`) skips the TTL checks but is **throttled**: if the doc was cached less than `MIN_FORCE_REFRESH_MS` (30 s) ago the cached data is served, so refresh spam can't hammer FotMob. An empty-array doc is always treated as a miss (legacy Ukrainian-squad bug).

**TTL values are defined only in `CACHE_TTL` in `apps/web/src/lib/mongoCache.ts` — read the code, they are not repeated here** (keys: `TEAMS`, `PLAYERS`, `RATINGS`, `ODDS`, `SEASON`, `FIXTURES`, `INJURIES`, `MANTRA_POSITIONS`, `PLAYER_TEAM`, `MATCH_CARDS`, `UPL_SUSPENSIONS`). Utilities: `deleteCache`, `getCachedAt` (for "last updated" UI).

**Retry gap after a failure (`RETRY_AFTER_FAILURE_MS`, 5 min).** When a refresh fails — the fetcher throws, or answers with nothing while a good doc exists — that key is not fetched again for 5 minutes: requests keep getting the stale doc (or the same error when nothing is cached) instead of hitting an upstream that is known to be failing (FotMob `www` answers 403). A success clears it; `forceRefresh` (the UI Refresh button) is never blocked. The memory is per process (a serverless instance has its own) and not stored, so losing it costs one extra attempt.

> Caveat: the background refresh is a fire-and-forget promise; on serverless hosts (Vercel) it may be cut off after the response. Self-hosted/Docker is fine.

---

## Fetcher contract: a failure is never an answer

`withCache` stores whatever the fetcher returns. So **a fetcher feeding the cache must THROW when the upstream cannot be read** (HTTP 401/403/5xx, network error, a body that is not the expected shape) and return `[]` / `null` only when the upstream really answered "nothing". Never `catch { return [] }` / `if (!res.ok) return null` in such a fetcher.

Why it matters: `fotmob_match_cards` stores `{cards: []}` for 7 days (a match with no cards is a real answer), and `fotmob_odds` stores `null` (`nullIsValid`). While FotMob's `www` API answered 403, the old fetchers returned `[]`/`null` and the cache recorded "no cards"/"no odds" — 163 of 184 card documents in the dev database were such (all from 2026-12-04), hiding every card, so suspensions and yellow counts were wrong for a week at a time. With a throwing fetcher `withCache` serves the stale document when there is one; otherwise the error reaches the wrapper, which decides how to degrade **without storing** (`getMatchOddsCached` → `null`, suspension check → skips that match for this request).

`withCache`'s own guard (never replace a good doc with an empty array / null) only covers *bare* arrays and, unless `nullIsValid`, null. Values wrapped in an object (`{cards}`, `{matches}`, `{results}`) bypass it — the fetcher contract above is the only protection there.

### Clean-up migration (once per database)
`scripts/migrations/2026-12-purge-failure-cache-docs.ts` deletes the cache documents that recorded a failure as an answer (empty `fotmob_match_cards` / `fotmob_form` / `fotmob_search`, null `fotmob_odds` / season / player-team / player-position / rich-stats). Real content is never touched; it is idempotent. Cost: each deleted match-cards document is fetched again once.
```
TARGET_MONGODB_URI=<uri> node scripts/migrations/2026-12-purge-failure-cache-docs.ts --dry-run   # count
TARGET_MONGODB_URI=<uri> node scripts/migrations/2026-12-purge-failure-cache-docs.ts --yes       # delete
```
Run it against production **after** the fixed code is deployed (before, the old code would write the same documents again). Without `TARGET_MONGODB_URI` it uses the local database from `apps/web/.env.local`.

---

## Fixtures cache (`fixturesCache.ts`)

`getLeagueFixturesCached(leagueId, { forceRefresh })` is a thin wrapper over `withCache` (collection **`fixtures_league`**, `CACHE_TTL.FIXTURES`) — it has no cache logic of its own, so SWR, stale-on-failure and the forced-refresh throttle behave exactly as above. Mongo cannot store a `Map`, so the stored document is `{ leagueId, cachedAt, data: { tablePositions: Record<string, number>, matches, currentRound } }` and the wrapper converts back to a `Map`. FotMob is tried first, then ESPN (`lib/espn.ts`, `docs/espn.md`) for leagues with an `espnSlug`; the document records `source` (`'fotmob'` | `'espn'`). If both fail and nothing is cached it returns an empty result (never throws); an empty answer is never stored.

> The older `fixtures_cache` collection (top-level `matches`/`tablePositions`) is no longer read. It can be dropped: `db.fixtures_cache.drop()`.

**`buildTeamFixtures` is pure:** it takes pre-fetched `matches` and `tablePositions` as arguments, with no I/O. This makes it easy to test and reuse.

---

## `fotmobCache.ts` — cached wrappers

All expensive FotMob calls used in API routes go through this module. It wraps `fotmob.ts` functions with `withCache`.

| Function | Collection | Key | TTL |
|---|---|---|---|
| `getLeagueTeamsCached(leagueId)` | `fotmob_teams` | `{ leagueId }` | TEAMS |

`getLeagueTeamsCached` falls back to `fetchLeagueTeamsFromCdn` (CDN stat lists, season id from `getLeagueSeasonIdCached`) when FotMob's www league table is blocked, so the squad editor still lists the clubs. LaLiga (87) has no pinned `fotmobSeasonId` in `leagues.ts`, so it has no fallback yet.

`fotmob_players` is as old as FotMob's last successful read, so squads drift behind transfers (and miss new arrivals) while the www API is blocked. The squad editor therefore passes `leagueId` and the route builds the squads from `mantra_positions` (the game's own player pool with current clubs), borrowing FotMob's id / portrait / stats by name (`lib/currentSquads.ts`, `lib/leagueSquads.ts`); the stored `fotmob_players` documents are not changed.
| `getTeamPlayersCached(teamId, teamName)` | `fotmob_players` | `{ teamId }` | PLAYERS |
| `getTeamPlayerStatsCached(teamId, teamName)` | `fotmob_stats` | `{ teamId }` | PLAYERS |
| `getLeagueRatingStatsCached(leagueId, seasonId)` | `fotmob_ratings` | `{ leagueId, seasonId }` | RATINGS |
| `getLeagueSeasonIdCached(leagueId)` | `fotmob_season` | `{ leagueId }` | SEASON |
| `getMatchOddsCached(matchId)` | `fotmob_odds` | `{ matchId }` | ODDS |
| `getEspnOddsCached(slug, matchId)` (`fixturesCache.ts`) | `espn_odds` | `{ matchId }` | ODDS |
| `getLeagueAllPlayerStatsCached(leagueId, seasonId)` | `fotmob_all_stats` | `{ leagueId, seasonId }` | RATINGS |
| `getPlayerFormCached(playerId)` | `fotmob_form` | `{ playerId }` | INJURIES |
| `getPlayerRichStatsCached(playerId)` | `fotmob_rich_stats` | `{ playerId }` | PLAYERS |

`uplCache.ts` (not FotMob): `getUplSuspensionsCached()` → collection `upl_suspensions`, key `{ source: 'upl' }`, TTL `UPL_SUSPENSIONS`. The doc is `{ bans: [...] }` (an object, so "nobody banned" is not treated as an empty-array miss).

### Map serialisation

`Map<K, V>` objects cannot be stored in MongoDB. Stats and ratings are serialised as arrays of objects before storing, and restored on read:

```typescript
// Store: Map<number, PlayerSeasonStats> → PlayerSeasonStats[] (with playerId added)
Array.from(map.values())

// Restore: PlayerSeasonStats[] → Map<number, PlayerSeasonStats>
new Map(rows.map((r) => [r.playerId, r]))
```

---

## Manually clearing cache

Connect to MongoDB and drop or update documents:

```js
// Clear all cached player data for a team (forces re-fetch on next request)
db.fotmob_players.deleteOne({ teamId: 10260 })
db.fotmob_stats.deleteOne({ teamId: 10260 })

// Clear fixtures for a league
db.fixtures_league.deleteOne({ leagueId: 441 })

// Clear odds for a match
db.fotmob_odds.deleteOne({ matchId: "4193490" })

// Clear all data for a league (e.g. start of new season)
db.fotmob_teams.deleteOne({ leagueId: 441 })
db.fotmob_season.deleteOne({ leagueId: 441 })
db.fotmob_ratings.deleteMany({ leagueId: 441 })
db.fotmob_stat_list.deleteMany({ leagueId: 441 })
db.fotmob_all_stats.deleteMany({ leagueId: 441 })

// Clear per-player enrichment caches (form, rich stats, player season stats)
db.fotmob_form.deleteOne({ playerId: 976428 })
db.fotmob_rich_stats.deleteOne({ playerId: 976428 })
```

---

## Adding a new cached function

1. Add the raw fetch function to `fotmob.ts` using `fotmobFetch()` (`cache: 'no-store'` + timeout).
2. Add a cached wrapper in `fotmobCache.ts` using `withCache`.
3. Choose or add a TTL constant in `CACHE_TTL` (`mongoCache.ts`).
4. If the return type contains a `Map`, serialise to array before storing (see existing examples).
5. Use the cached wrapper in API routes, never the raw function.
