/**
 * Copies the imported Sofascore matches (`sofascore_matches`) from one MongoDB to another — e.g. local dev → production,
 * because the "Sync Sofascore" button works from some origins (localhost) and not from others (a production domain).
 *
 *   SOURCE_MONGODB_URI=… TARGET_MONGODB_URI=… node scripts/sofascore/copy.ts [--league 441] [--dry-run]
 *
 * SOURCE_MONGODB_URI defaults to the one in apps/web/.env.local. Upserts by { leagueId, eventId }; never deletes.
 * Needs Node ≥ 22.18. `--dry-run` only counts.
 */
import { MongoClient } from 'mongodb';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const leagueArg = args.indexOf('--league');
const leagueId = leagueArg >= 0 ? Number(args[leagueArg + 1]) : 441;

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

const source = await new MongoClient(sourceUri).connect();
try {
  const docs = await source.db('mantra-football').collection('sofascore_matches').find({ leagueId }, { projection: { _id: 0 } }).toArray();
  console.log(`league ${leagueId}: ${docs.length} matches in the source`);
  if (dryRun || docs.length === 0) process.exit(0);

  const target = await new MongoClient(targetUri as string).connect();
  try {
    const col = target.db('mantra-football').collection('sofascore_matches');
    const res = await col.bulkWrite(
      docs.map((d) => ({ replaceOne: { filter: { leagueId: d.leagueId, eventId: d.eventId }, replacement: d, upsert: true } })),
    );
    await col.createIndex({ leagueId: 1, seasonId: 1 });
    console.log(`target: ${res.upsertedCount} new, ${res.modifiedCount} updated`);
  } finally {
    await target.close();
  }
} finally {
  await source.close();
}
