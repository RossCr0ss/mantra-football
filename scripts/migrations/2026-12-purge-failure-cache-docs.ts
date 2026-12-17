/**
 * One-off clean-up of cache documents that recorded an upstream FAILURE as if it were an answer.
 *
 * Until the fix, `fetchMatchCardEvents` returned [] and `fetchMatchOdds` returned null on any HTTP error (FotMob's www API
 * answers 401/403 for the app). The cache stored those as real answers: `{cards: []}` was "fresh" for 7 days (hiding every
 * card, so suspensions and yellow-card counts were wrong), `null` odds replaced good odds, and the same for player form,
 * name search and the season / player-team lookups. The fixed code no longer writes such documents; this removes the ones
 * already there so the next request fetches them again. Documents with real content are never touched. Idempotent.
 *
 *   TARGET_MONGODB_URI=<uri> node scripts/migrations/2026-12-purge-failure-cache-docs.ts --dry-run   # count only
 *   TARGET_MONGODB_URI=<uri> node scripts/migrations/2026-12-purge-failure-cache-docs.ts --yes       # delete
 *
 * TARGET_MONGODB_URI defaults to MONGODB_URI of apps/web/.env.local (the local database). Deleting needs `--yes`.
 * Needs Node ≥ 22.18. Cost of running it: each deleted match-cards document is fetched again once (≈ one request per match).
 */
import { MongoClient, type Document, type Filter } from 'mongodb';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
if (!dryRun && !args.includes('--yes')) {
  console.error('Pass --dry-run to count, or --yes to delete.');
  process.exit(1);
}
if (!process.env.TARGET_MONGODB_URI) {
  process.loadEnvFile(new URL('../../apps/web/.env.local', import.meta.url).pathname);
  process.env.TARGET_MONGODB_URI = process.env.MONGODB_URI;
}
const uri = process.env.TARGET_MONGODB_URI;
if (!uri) {
  console.error('Set TARGET_MONGODB_URI.');
  process.exit(1);
}

const emptyList = (field: string): Filter<Document> => ({
  $or: [{ [`data.${field}`]: { $size: 0 } }, { data: { $size: 0 } }], // wrapped form and the legacy bare-array form
});
const nullData: Filter<Document> = { data: null };

const RULES: { collection: string; why: string; filter: Filter<Document> }[] = [
  { collection: 'fotmob_match_cards', why: 'no cards (a blocked request looked the same)', filter: emptyList('cards') },
  { collection: 'fotmob_odds', why: 'null odds (a blocked request looked the same)', filter: nullData },
  { collection: 'fotmob_form', why: 'empty recent matches', filter: emptyList('matches') },
  { collection: 'fotmob_search', why: 'empty search result', filter: emptyList('results') },
  { collection: 'fotmob_season', why: 'null season id', filter: nullData },
  { collection: 'fotmob_prev_season', why: 'null season id', filter: nullData },
  { collection: 'fotmob_player_team', why: 'null club', filter: nullData },
  { collection: 'fotmob_player_position', why: 'null position', filter: nullData },
  { collection: 'fotmob_rich_stats', why: 'null stats', filter: nullData },
];

const client = await new MongoClient(uri).connect();
try {
  const db = client.db('mantra-football');
  console.log(`${dryRun ? 'DRY RUN' : 'DELETING'} on ${new URL(uri).host}`);
  let total = 0;
  for (const { collection, why, filter } of RULES) {
    const col = db.collection(collection);
    const [all, hit] = [await col.estimatedDocumentCount(), await col.countDocuments(filter)];
    const deleted = !dryRun && hit > 0 ? (await col.deleteMany(filter)).deletedCount : 0;
    total += dryRun ? hit : deleted;
    console.log(`${collection.padEnd(24)} ${String(hit).padStart(5)} of ${String(all).padStart(5)}  ${why}${dryRun || hit === 0 ? '' : '  → deleted'}`);
  }
  // Information only: which source the cached schedule of each league came from (nothing is changed here).
  const fx = await db.collection('fixtures_league').find({}, { projection: { leagueId: 1, 'data.source': 1, cachedAt: 1 } }).toArray();
  for (const d of fx) console.log(`fixtures_league ${d.leagueId}: source=${d.data?.source ?? 'fotmob'} cachedAt=${d.cachedAt?.toISOString?.() ?? '?'}`);
  console.log(`${dryRun ? 'would delete' : 'deleted'} ${total} documents`);
} finally {
  await client.close();
}
