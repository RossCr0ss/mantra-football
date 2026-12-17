/**
 * Copies the synced Sofascore data of one MongoDB to another — e.g. local dev → production. The "Sync Sofascore" button
 * only works from some origins (localhost; Sofascore answers 403 elsewhere), so production is fed from here instead.
 * No redeploy is needed: the app reads the database over its bundled snapshot.
 *
 *   TARGET_MONGODB_URI=… node scripts/sofascore/copy.ts [--league 441 | --all] [--dry-run]
 *
 * Copies, per league:
 *  - `sofascore_matches`: upserts by { leagueId, eventId }, but NEVER replaces a target match that has `cards` with a source
 *    match that lacks them (an older local sync must not strip data production already holds);
 *  - `sofascore_availability` (injuries / suspensions ahead of each team's next match): the source snapshot replaces the
 *    target's only when it was taken LATER.
 * Nothing is ever deleted. SOURCE_MONGODB_URI defaults to the one in apps/web/.env.local. Default league: 441; `--all` =
 * every league that has data. Needs Node ≥ 22.18. `--dry-run` only counts (and needs no TARGET_MONGODB_URI).
 */
import { MongoClient } from 'mongodb';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const all = args.includes('--all');
const leagueArg = args.indexOf('--league');
const onlyLeague = leagueArg >= 0 ? Number(args[leagueArg + 1]) : 441;

if (!process.env.SOURCE_MONGODB_URI) {
  process.loadEnvFile(new URL('../../apps/web/.env.local', import.meta.url).pathname);
  process.env.SOURCE_MONGODB_URI = process.env.MONGODB_URI;
}
const sourceUri = process.env.SOURCE_MONGODB_URI;
const targetUri = process.env.TARGET_MONGODB_URI;
if (!sourceUri || (!targetUri && !dryRun)) {
  console.error('Set TARGET_MONGODB_URI (and SOURCE_MONGODB_URI unless apps/web/.env.local has it).');
  process.exit(1);
}
if (sourceUri === targetUri) {
  console.error('Source and target are the same database.');
  process.exit(1);
}

type MatchDoc = { leagueId: number; eventId: number; cards?: unknown[] };
type AvailabilityDoc = { leagueId: number; fetchedAt: string };

const source = await new MongoClient(sourceUri).connect();
const target = dryRun || !targetUri ? null : await new MongoClient(targetUri).connect();
try {
  const sourceDb = source.db('mantra-football');
  const leagues = all
    ? ((await sourceDb.collection('sofascore_matches').distinct('leagueId')) as number[]).sort((a, b) => a - b)
    : [onlyLeague];
  console.log(`${dryRun ? 'DRY RUN' : 'COPYING'} → ${target ? new URL(targetUri as string).host : '(no target)'}; leagues: ${leagues.join(', ') || 'none'}`);

  for (const leagueId of leagues) {
    const docs = await sourceDb.collection<MatchDoc>('sofascore_matches').find({ leagueId }, { projection: { _id: 0 } }).toArray();
    const availability = await sourceDb.collection<AvailabilityDoc>('sofascore_availability').findOne({ leagueId }, { projection: { _id: 0 } });
    const withCards = docs.filter((d) => Array.isArray(d.cards)).length;
    console.log(`league ${leagueId}: ${docs.length} matches (${withCards} with cards), absences ${availability ? `taken ${availability.fetchedAt}` : 'none'} in the source`);
    if (!target) continue;

    const matches = target.db('mantra-football').collection<MatchDoc>('sofascore_matches');
    // Target matches that already hold cards must not be replaced by a source copy without them.
    const hasCards = new Set((await matches.find({ leagueId, cards: { $type: 'array' } }, { projection: { eventId: 1 } }).toArray()).map((d) => d.eventId));
    const toWrite = docs.filter((d) => Array.isArray(d.cards) || !hasCards.has(d.eventId));
    if (toWrite.length > 0) {
      const res = await matches.bulkWrite(
        toWrite.map((d) => ({ replaceOne: { filter: { leagueId: d.leagueId, eventId: d.eventId }, replacement: d, upsert: true } })),
      );
      await matches.createIndex({ leagueId: 1, seasonId: 1 });
      console.log(`  matches: ${res.upsertedCount} new, ${res.modifiedCount} updated, ${docs.length - toWrite.length} kept (target has cards, source does not)`);
    }

    if (availability) {
      const col = target.db('mantra-football').collection<AvailabilityDoc>('sofascore_availability');
      const current = await col.findOne({ leagueId }, { projection: { fetchedAt: 1 } });
      if (!current || current.fetchedAt < availability.fetchedAt) {
        await col.replaceOne({ leagueId }, availability, { upsert: true });
        console.log('  absences: replaced with the newer snapshot');
      } else {
        console.log(`  absences: kept (target's snapshot is newer: ${current.fetchedAt})`);
      }
    }
  }
} finally {
  await target?.close();
  await source.close();
}
