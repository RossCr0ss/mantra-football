# Player Availability Model

Players have two orthogonal availability fields that control their tour selection behaviour.

---

## Fields on `SquadPlayer`

```typescript
lineupStatus?: 'injured' | 'suspended'   // hard block
availabilityPct?: number                 // 0–100; unset = the score estimates it from minutes played
```

### `lineupStatus`

A hard block. Set when a player **cannot play** regardless of other factors.

| Value | Meaning | Tour effect |
|---|---|---|
| `undefined` | Available | Normal scoring |
| `'injured'` | Injured — cannot play | Score = −999, excluded from auto-select |
| `'suspended'` | Suspended — cannot play | Score = −999, excluded from auto-select |

Players with `lineupStatus` set can still be **manually** added to the main XI by clicking them (the hard block only affects auto-select).

### Live injuries (tour page only)

`lineupStatus` is a manual field, but the tour page also overlays **live injury data** (`GET /api/leagues/[id]/injuries` → `applyLiveInjuries` in `lib/liveInjuries.ts`): a player with an *active* injury and no manual `lineupStatus` is treated as `injured` (`lineupStatusSource: 'auto'`) — excluded from auto-select, INJ badge, score −999. Nothing is written to the database.

"Active" (`isInjuryActive`, `lib/injuryDate.ts`): there is an injury record (manual override or FotMob's `injured` flag) that is **not** `cleared` and whose `expectedReturnDate`, if any, is **after today**. So the way to put such a player back in play is the **Healed** button (My Team / Injuries pages), or a return date of today or earlier on a manual override. A manual `lineupStatus` (`injured` / `suspended`) always takes precedence. The live data comes through the cached injury lookup, so FotMob changes appear with the usual cache delay.

### Suspensions

Three sources set `suspended` automatically (`lineupStatusSource: 'auto'`, never over a manual status; applied by `TeamSquadView.applySuspensions`):
- **Red / 2nd yellow in the player's most recent league match** (≤ ~12 days) — from FotMob match card events and the Sofascore match cards (`docs/sofascore.md`), all leagues (`suspensionCheck.ts`; FotMob's events are unreachable while its `www` API is blocked). Yellow counts take the larger of the two, so adding a source never lowers one.
- **Sofascore lists the player as suspended for his team's next match** (`nextMatchBan`: red card, yellow-card accumulation, disciplinary charge, with the date he is expected back) — PL / Serie A / Belgium / LaLiga, from the last Sofascore sync. Shown as "🚫 Suspended next match".
- **The league's official suspension list** (`suspensionSource` in `leagues.ts`) — only Ukraine (441) via https://www.upl.ua/en/people/suspensions (`lib/upl.ts`). The list covers disciplinary-committee bans and accumulated yellows that card events cannot see; only rows with competition `UPL` count (cup / UPL-2 / U-19 do not stop a league start). `matches` = matches left, `*` = open-ended (`null`). The player card shows "🚫 Official ban". Every squad player of such a league gets an info entry, so a lapsed ban clears the auto-suspension. If upl.ua is down and nothing is cached, only the card-based rule applies.

Accumulated yellows without an official list stay a warning only ("ban risk" from `yellowCardWarningThreshold`). The ban threshold is **5** by default, **4 for Ukraine** (`yellowCardBanThreshold` in `leagues.ts`) — inferred from upl.ua listing 4-yellow players with no red as banned for 1 match, not from the UPL regulations text.

### `availabilityPct`

A soft signal: the probability that the player starts. It is the start probability of the tour score (`docs/scoring.md`: `total = 15 × startProb × (expectedPoints − 5)`), so the score scales linearly with it.

| Value | Meaning | Tour effect |
|---|---|---|
| unset | Not touched | `startProb` is estimated from the share of his team's minutes he has played (AUC 0.81) |
| 100 | Confirmed starter | Score × 1.0 |
| 75 | Likely starter | Score × 0.75 |
| 50 | Bench / uncertain | Score × 0.50 |
| 0 | Not expected to play | Score × 0 (ranks at bottom, auto-select skips) |

A hand-set value (`availabilityPctSource` `manual`, or unknown) is used as is. A value suggested from recent form (`'suggested'`, see `availabilitySuggestion.ts`) is blended 60/40 with the minutes-based estimate. In the backtest (`docs/scoring-research.md`) having an availability for every player is worth more than any weight: ~3.7 points per tour.

**Display:** an unset value is not 100 %. The Team page card shows `auto` + a grey `MINUTES` tag, and the Tour squad list shows the probability the score really used (`scoreBreakdown.availability`: hand-set, form blend or minutes estimate; the tooltip names the source) for everyone below 100 %.

**Recent form (last 5 matches):** starts and minutes come from the Sofascore snapshot (`getLeagueForm`, `lib/leagueForm.ts`, `docs/sofascore.md`) — only for leagues someone has synced (Sync Sofascore on localhost → export the snapshot); FotMob's `www` API (schedule, `matchDetails` lineups, `playerData`) is blocked for the app, so there is no other source. Leagues without a sync have team results only: no per-player form, no `suggested` value, and the start % is the minutes model alone (shown as `auto` / `MINUTES`). The tour page turns the form into the start % itself (`withFormSuggestions`: everyone without a hand-set value, source `suggested` → 60/40 blend with the minutes model), so it does not depend on visiting the Team page first. Ratings are `null` for non-Ukrainian leagues (the 40 % form-rating blend of the score is off — a backtest showed it adds nothing, `docs/scoring-research.md`).

A 0% player is NOT blocked — they can still be manually selected. They just have a score of 0.

---

## Where it's set

### TeamSquadView (`/league/[id]/team`)

Each player card has:
- **Injury / Suspension toggles** — tapping toggles the status on/off; tapping the active one clears it
- **Start % slider** — only shown when not injured/suspended. A hand-set value gets the yellow **CUSTOM ↺** badge (per-player reset to the form suggestion)
- **Reset N custom ↺** (page toolbar, shown when any value is `manual`) — resets all hand-set Start % at once (`planAvailabilityReset`, `lib/availabilitySuggestion.ts`): players with a form suggestion get it (`suggested`); those without get the value **cleared** (`PATCH` with `availabilityPct: null` → `$unset` of value and source), so the tour falls back to the minutes-based estimate
- **Injured toggle on a healed player** — sets `lineupStatus: 'injured'` *and* deletes the "healed" override (`DELETE /api/players/[id]/injury`), otherwise the card kept showing "✓ Healed" and a stale `cleared` record hid new FotMob injuries. The Injury Report / "Injured" counter list `isInjuryListed` players: an uncleared record **or** a manual `lineupStatus: 'injured'` (`lib/injuryDate.ts`)

### InjuryReportView (`/league/[id]/injuries`)

Quick actions per player:
- **Healed** button — clears FotMob injury data (calls `PUT /api/players/[id]/injury` with `{cleared: true}`) and removes `lineupStatus: 'injured'` if set (persisted via `PATCH /api/squad`; same on the Team page)
- **Clear** button (suspended players) — sends `PATCH /api/squad` with `{lineupStatus: null}`
- **Full** button (doubtful players) — sends `PATCH /api/squad` with `{availabilityPct: 100}`

---

## Persistence

Both fields are stored on the `SquadPlayer` object inside the `squads` MongoDB collection.

`PATCH /api/squad` accepts:
```typescript
{
  leagueId: number
  playerId: number
  lineupStatus?: 'injured' | 'suspended' | null   // null clears it
  availabilityPct?: number | null   // 0–100; null clears the value and its source
}
```

---

## Injury data sources

Injury info (`PlayerInjuryInfo`) is separate from `lineupStatus`. It comes from three sources, in this priority:

```
DB collection player_injuries (manual override)
          ↓ if not found or cleared=false
Sofascore absence (leagues with a Sofascore snapshot: injury name + expected return date)
          ↓ if the player is not listed
FotMob team data: the squad member's `injured` flag (no details)
```

`getPlayerInjuriesBatch(players, { leagueId })` in `injuries.ts` implements all three (it needs the leagueId and player names for Sofascore); `getPlayerInjury(playerId)` (single player) only knows override → FotMob. Sofascore `doubtful` players do not count, suspensions go to `nextMatchBan`, and national-team duty / club decision count as unavailable. Ukraine has no Sofascore absences.

### DB override shape

```typescript
{
  playerId: number
  name: string              // injury name, e.g. "Muscle Strain"
  expectedReturn: string    // display string, e.g. "25 Apr"
  expectedReturnDate: string  // ISO date for comparison, e.g. "2025-04-25"
  lastUpdated: string
  cleared: boolean          // true = suppress FotMob data, player is healthy
}
```

`cleared: true` means the user has manually marked the player as healed. This suppresses FotMob data even if FotMob still shows an injury (useful when FotMob is slow to update).

### API routes for injury

| Method | Endpoint | Effect |
|---|---|---|
| GET | `/api/players/[id]/injury` | Return injury info (DB override → FotMob fallback) |
| PUT | `/api/players/[id]/injury` | Save manual override; pass `{cleared: true}` to mark healed |
| DELETE | `/api/players/[id]/injury` | Remove DB override; returns current live FotMob data |

---

## Injuries page (`/league/[id]/injuries`)

Shows three sections:

1. **Injured** — players where `injuries[p.id] != null` (FotMob data) OR `lineupStatus === 'injured'` (manually set)
2. **Suspended** — players where `lineupStatus === 'suspended'`
3. **Limited availability** — players where `availabilityPct < 100` and not injured/suspended

A player can appear in section 1 and 2 simultaneously (injured AND suspended) since they're independent. Sections are separate lists, not mutually exclusive.

Data is pre-fetched server-side (parallel `getPlayerInjury` calls for all 26 squad players), then passed to `InjuryReportView` client component for interaction.
