import { getDb } from '@/lib/mongodb';
import { LEAGUES } from '@/lib/leagues';
import type { SofascoreMatch } from '@/lib/sofascore';
import {
  linkSofascoreToSquad, sofascoreSeasonStats, enrichFormWithSofascore, mergeSofascoreMatches,
  type LinkedPlayer, type SquadRef, type SofascoreSeasonStats,
} from '@/lib/sofascoreStats';
import type { PlayerRecentMatch } from '@/lib/fotmob';
import { getBundledSofascoreMatches } from '@/lib/sofascoreSnapshot';

/**
 * Reads the Sofascore matches: collection `sofascore_matches` (written by the sync button / `scripts/sofascore/import.ts`)
 * merged with the snapshot bundled in the repo. Sofascore blocks server requests, so this is a snapshot, not a live cache.
 * Only for leagues with `sofascoreTournamentId` in leagues.ts; every function returns "nothing" for other leagues
 * or when nothing was imported, so callers fall back to FotMob unchanged.
 */
export const SOFASCORE_COLLECTION = 'sofascore_matches';

export interface SofascoreImportStatus {
  matchCount: number;
  /** Event ids already stored for the newest season — the sync button skips them. */
  eventIds: number[];
  lastImportedAt: string | null;
}

/** What is already imported for the league's newest season. */
export async function getSofascoreImportStatus(leagueId: number): Promise<SofascoreImportStatus> {
  const fromDb = await getDbMatches(leagueId).catch(() => []);
  const all = mergeSofascoreMatches(fromDb, getBundledSofascoreMatches(leagueId));
  const last = fromDb.reduce<number>((t, d) => Math.max(t, d.importedAt ? new Date(d.importedAt).getTime() : 0), 0);
  return { matchCount: all.length, eventIds: all.map((m) => m.eventId), lastImportedAt: last ? new Date(last).toISOString() : null };
}

/** Upserts matches by { leagueId, eventId } (re-importing refreshes them). Returns how many were written. */
export async function saveSofascoreMatches(matches: SofascoreMatch[]): Promise<number> {
  if (matches.length === 0) return 0;
  const col = (await getDb()).collection(SOFASCORE_COLLECTION);
  const importedAt = new Date();
  await col.bulkWrite(
    matches.map((m) => ({
      replaceOne: { filter: { leagueId: m.leagueId, eventId: m.eventId }, replacement: { ...m, importedAt }, upsert: true },
    })),
  );
  await col.createIndex({ leagueId: 1, seasonId: 1 });
  return matches.length;
}

export function usesSofascore(leagueId: number): boolean {
  return LEAGUES.find((l) => l.id === leagueId)?.sofascoreTournamentId != null;
}

/**
 * Matches of the newest season for the league: the database (`sofascore_matches`) merged over the bundled snapshot
 * (`sofascoreSnapshot.ts`). A database failure or an empty database falls back to the snapshot alone.
 */
export async function getSofascoreMatches(leagueId: number): Promise<SofascoreMatch[]> {
  if (!usesSofascore(leagueId)) return [];
  const fromDb = await getDbMatches(leagueId).catch(() => []);
  return mergeSofascoreMatches(fromDb, getBundledSofascoreMatches(leagueId));
}

async function getDbMatches(leagueId: number): Promise<(SofascoreMatch & { importedAt?: Date })[]> {
  const col = (await getDb()).collection<SofascoreMatch & { importedAt?: Date }>(SOFASCORE_COLLECTION);
  const latest = await col.find({ leagueId }, { projection: { seasonId: 1 } }).sort({ seasonId: -1 }).limit(1).next();
  if (!latest) return [];
  return col.find({ leagueId, seasonId: latest.seasonId }, { projection: { _id: 0 } }).toArray();
}

/** Squad player id → linked Sofascore data; empty when the league has no import. Never throws (callers degrade). */
export async function getSofascoreLinks(leagueId: number, players: SquadRef[]): Promise<Map<number, LinkedPlayer>> {
  try {
    const matches = await getSofascoreMatches(leagueId);
    return matches.length ? linkSofascoreToSquad(matches, players) : new Map();
  } catch {
    return new Map();
  }
}

export async function getSofascoreSeasonStats(leagueId: number, players: SquadRef[]): Promise<Map<number, SofascoreSeasonStats>> {
  return sofascoreSeasonStats(await getSofascoreLinks(leagueId, players));
}

/** Enriches `formById` (player id → FotMob-shaped form entries) with Sofascore minutes/ratings where linked. */
export async function enrichLeagueFormWithSofascore(
  leagueId: number,
  players: SquadRef[],
  formById: Record<string, PlayerRecentMatch[]>,
): Promise<Record<string, PlayerRecentMatch[]>> {
  const links = await getSofascoreLinks(leagueId, players);
  if (links.size === 0) return formById;
  const out: Record<string, PlayerRecentMatch[]> = { ...formById };
  links.forEach((linked, id) => {
    if (out[String(id)]) out[String(id)] = enrichFormWithSofascore(out[String(id)], linked);
  });
  return out;
}
