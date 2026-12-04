/**
 * Exports the locally synced Sofascore matches to `apps/web/src/data/sofascore-<leagueId>.json`, a snapshot that is
 * committed and deployed with the app — production then needs no database writes at all (the "Sync Sofascore" button only
 * works from some origins, e.g. localhost). The app merges this file with `sofascore_matches` (the database wins).
 *
 *   node scripts/sofascore/export.ts [--league 441]
 *
 * Source: SOURCE_MONGODB_URI, else MONGODB_URI from apps/web/.env.local. Needs Node ≥ 22.18.
 */
import { writeFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const args = process.argv.slice(2);
const leagueArg = args.indexOf('--league');
const leagueId = leagueArg >= 0 ? Number(args[leagueArg + 1]) : 441;

if (!process.env.SOURCE_MONGODB_URI) {
  process.loadEnvFile(new URL('../../apps/web/.env.local', import.meta.url).pathname);
  process.env.SOURCE_MONGODB_URI = process.env.MONGODB_URI;
}
const client = await new MongoClient(process.env.SOURCE_MONGODB_URI as string).connect();
try {
  const docs = await client.db('mantra-football').collection('sofascore_matches')
    .find({ leagueId }, { projection: { _id: 0, importedAt: 0 } }).toArray();
  if (docs.length === 0) {
    console.error(`No matches for league ${leagueId} in the database — click "Sync Sofascore" locally first.`);
    process.exit(1);
  }
  docs.sort((a, b) => a.startTimestamp - b.startTimestamp);
  const out = new URL(`../../apps/web/src/data/sofascore-${leagueId}.json`, import.meta.url).pathname;
  writeFileSync(out, JSON.stringify({ leagueId, exportedAt: new Date().toISOString(), matches: docs }) + '\n');
  console.log(`${docs.length} matches → ${out}`);
} finally {
  await client.close();
}
