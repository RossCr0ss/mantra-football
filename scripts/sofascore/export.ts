/**
 * Exports the locally synced Sofascore matches to `apps/web/src/data/sofascore-<leagueId>.json`, a snapshot that is
 * committed and deployed with the app — production then needs no database writes at all (the "Sync Sofascore" button only
 * works from some origins, e.g. localhost). The app merges these files with `sofascore_matches` (the database wins).
 *
 *   node scripts/sofascore/export.ts [--league 441]      # default: every league with a sofascoreTournamentId
 *
 * Players who did not get on the pitch (unused substitutes) are left out: the app treats "not in the list" as "did not
 * play", the same as an unused-sub row, and it keeps the files ~⅓ smaller. A league with nothing synced yet gets an empty file
 * (the app imports every snapshot statically). Source: SOURCE_MONGODB_URI, else MONGODB_URI from apps/web/.env.local.
 * Needs Node ≥ 22.18.
 */
import { writeFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { LEAGUES } from '../../apps/web/src/lib/leagues.ts';

const args = process.argv.slice(2);
const leagueArg = args.indexOf('--league');
const only = leagueArg >= 0 ? Number(args[leagueArg + 1]) : null;
const leagues = LEAGUES.filter((l) => l.sofascoreTournamentId != null && (only === null || l.id === only));
if (leagues.length === 0) {
  console.error('No matching league with a sofascoreTournamentId.');
  process.exit(1);
}

if (!process.env.SOURCE_MONGODB_URI) {
  process.loadEnvFile(new URL('../../apps/web/.env.local', import.meta.url).pathname);
  process.env.SOURCE_MONGODB_URI = process.env.MONGODB_URI;
}
const client = await new MongoClient(process.env.SOURCE_MONGODB_URI as string).connect();
try {
  const col = client.db('mantra-football').collection('sofascore_matches');
  for (const league of leagues) {
    const docs = await col.find({ leagueId: league.id }, { projection: { _id: 0, importedAt: 0 } }).toArray();
    docs.sort((a, b) => a.startTimestamp - b.startTimestamp);
    for (const d of docs) d.players = d.players.filter((p: { minutes: number | null }) => (p.minutes ?? 0) > 0);
    const out = new URL(`../../apps/web/src/data/sofascore-${league.id}.json`, import.meta.url).pathname;
    writeFileSync(out, JSON.stringify({ leagueId: league.id, exportedAt: new Date().toISOString(), matches: docs }) + '\n');
    console.log(`${league.name} (${league.id}): ${docs.length} matches${docs.length ? '' : ' — nothing synced yet, wrote an empty snapshot'}`);
  }
} finally {
  await client.close();
}
