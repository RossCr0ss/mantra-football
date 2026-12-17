/**
 * Exports the locally synced Sofascore matches to `apps/web/src/data/sofascore-<leagueId>.json`, a snapshot that is
 * committed and deployed with the app — production then needs no database writes at all (the "Sync Sofascore" button only
 * works from some origins, e.g. localhost). The app merges these files with `sofascore_matches` (the database wins).
 *
 *   node scripts/sofascore/export.ts [--league 441]      # default: every league with a sofascoreTournamentId
 *
 * NEVER LOSES DATA: the export is the union of the database and the snapshot file already on disk (database wins per
 * eventId, newest season only — the same rule the app uses). The sync button skips matches it already "knows" from the
 * bundled snapshot, so a database that only holds the newest matches must not shrink the committed file; a league with
 * nothing in the database keeps its file untouched (an empty file is written only when none exists yet).
 *
 * The absences snapshot (injuries / suspensions ahead of each team's next match, `sofascore_availability`) goes into the same
 * file as `availability`; the more recently taken of the database and the file wins, and it is never removed.
 *
 * Players who did not get on the pitch (unused substitutes) are left out: the app treats "not in the list" as "did not
 * play", the same as an unused-sub row, and it keeps the files ~⅓ smaller. A league with nothing synced yet gets an empty file
 * (the app imports every snapshot statically). Source: SOURCE_MONGODB_URI, else MONGODB_URI from apps/web/.env.local.
 * Needs Node ≥ 22.18.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { LEAGUES } from '../../apps/web/src/lib/leagues.ts';
import { mergeSofascoreMatches, newerAvailability, type SofascoreAvailability, type SofascoreMatch } from '../../apps/web/src/lib/sofascore.ts';

const args = process.argv.slice(2);
const leagueArg = args.indexOf('--league');
const only = leagueArg >= 0 ? Number(args[leagueArg + 1]) : null;
const leagues = LEAGUES.filter((l) => l.sofascoreTournamentId != null && (only === null || l.id === only));
if (leagues.length === 0) {
  console.error('No matching league with a sofascoreTournamentId.');
  process.exit(1);
}

/** The snapshot file already on disk; empty when there is none. A file that exists but cannot be read aborts. */
function readSnapshot(path: string): { matches: SofascoreMatch[]; availability: SofascoreAvailability | null } {
  if (!existsSync(path)) return { matches: [], availability: null };
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { matches?: SofascoreMatch[]; availability?: SofascoreAvailability };
  if (!Array.isArray(parsed.matches)) throw new Error(`${path}: no "matches" array — refusing to overwrite it`);
  return { matches: parsed.matches, availability: parsed.availability ?? null };
}

if (!process.env.SOURCE_MONGODB_URI) {
  process.loadEnvFile(new URL('../../apps/web/.env.local', import.meta.url).pathname);
  process.env.SOURCE_MONGODB_URI = process.env.MONGODB_URI;
}
const client = await new MongoClient(process.env.SOURCE_MONGODB_URI as string).connect();
try {
  const col = client.db('mantra-football').collection('sofascore_matches');
  const availabilityCol = client.db('mantra-football').collection('sofascore_availability');
  for (const league of leagues) {
    const out = new URL(`../../apps/web/src/data/sofascore-${league.id}.json`, import.meta.url).pathname;
    const file = readSnapshot(out);
    const existing = file.matches;
    const fromDb = (await col.find({ leagueId: league.id }, { projection: { _id: 0, importedAt: 0 } }).toArray()) as unknown as SofascoreMatch[];
    for (const d of fromDb) d.players = d.players.filter((p) => (p.minutes ?? 0) > 0);
    const dbAvailability = (await availabilityCol.findOne({ leagueId: league.id }, { projection: { _id: 0 } })) as SofascoreAvailability | null;

    if (fromDb.length === 0 && !dbAvailability && existsSync(out)) {
      console.log(`${league.name} (${league.id}): nothing in the database — kept the existing file (${existing.length} matches) untouched`);
      continue;
    }
    const merged = mergeSofascoreMatches(fromDb, existing).sort((a, b) => a.startTimestamp - b.startTimestamp);
    const known = new Set(existing.map((m) => m.eventId));
    const added = merged.filter((m) => !known.has(m.eventId)).length;
    const availability = newerAvailability(dbAvailability, file.availability);
    writeFileSync(out, JSON.stringify({ leagueId: league.id, exportedAt: new Date().toISOString(), matches: merged, ...(availability ? { availability } : {}) }) + '\n');
    const dropped = existing.length + added - merged.length;
    console.log(
      `${league.name} (${league.id}): ${merged.length} matches (${existing.length} in the file, ${fromDb.length} in the database, ${added} new), ` +
      `${merged.filter((m) => Array.isArray(m.cards)).length} with cards, absences of ${availability?.teams.length ?? 0} teams` +
      (merged.length === 0 ? ' — nothing synced yet, wrote an empty snapshot' : '') +
      (dropped > 0 ? ` — NOTE: ${dropped} matches of an older season were dropped (a newer season is present)` : ''),
    );
  }
} finally {
  await client.close();
}
