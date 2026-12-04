/**
 * Imports a file produced by `collect.browser.js` into MongoDB (`sofascore_matches`, one document per finished match,
 * upserted by { leagueId, eventId } — re-running with a newer file just refreshes/extends the data).
 *
 *   node scripts/sofascore/import.ts <file.json> [--dry-run]
 *
 * Needs Node ≥ 22.18 (runs TypeScript directly) and MONGODB_URI (read from apps/web/.env.local when unset).
 * `--dry-run` parses and reports without touching the database.
 */
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { LEAGUES } from '../../apps/web/src/lib/leagues.ts';
import { parseSofascoreMatch, type SofascoreMatch } from '../../apps/web/src/lib/sofascore.ts';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: node scripts/sofascore/import.ts <file.json> [--dry-run]');
  process.exit(1);
}

const input = JSON.parse(readFileSync(file, 'utf8')) as { tournamentId?: number; seasonId?: number; matches?: { event: unknown; lineups: unknown }[] };
const league = LEAGUES.find((l) => l.sofascoreTournamentId === input.tournamentId);
if (!league) {
  console.error(`No league in leagues.ts has sofascoreTournamentId ${String(input.tournamentId)}`);
  process.exit(1);
}

const parsed: SofascoreMatch[] = [];
let skipped = 0;
for (const m of input.matches ?? []) {
  const match = parseSofascoreMatch(league.id, m.event, m.lineups);
  if (match) parsed.push(match);
  else skipped += 1;
}
const rows = parsed.flatMap((m) => m.players);
console.log(
  `${league.name}: ${parsed.length} matches (${skipped} skipped), ${rows.length} player rows, ` +
  `${rows.filter((r) => r.rating !== null).length} with a rating, ${new Set(rows.map((r) => r.playerId)).size} players`,
);
if (parsed.length === 0) process.exit(1);
if (dryRun) {
  console.log('dry run — nothing written');
  process.exit(0);
}

if (!process.env.MONGODB_URI) process.loadEnvFile(new URL('../../apps/web/.env.local', import.meta.url).pathname);
const client = await new MongoClient(process.env.MONGODB_URI as string).connect();
try {
  const col = client.db('mantra-football').collection('sofascore_matches');
  const res = await col.bulkWrite(
    parsed.map((m) => ({ replaceOne: { filter: { leagueId: m.leagueId, eventId: m.eventId }, replacement: m, upsert: true } })),
  );
  await col.createIndex({ leagueId: 1, seasonId: 1 });
  console.log(`written: ${res.upsertedCount} new, ${res.modifiedCount} updated`);
} finally {
  await client.close();
}
