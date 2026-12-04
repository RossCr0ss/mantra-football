/**
 * Collects every finished match of a Sofascore tournament season (event + lineups) and downloads one JSON file.
 * Sofascore blocks server-side requests (403), so this runs in YOUR browser: open https://www.sofascore.com,
 * DevTools → Console → paste this whole file → Enter. It makes ~30 + one request per finished match (sequential,
 * with a pause) from your own session, then offers `sofascore-<tournament>-<season>.json`.
 * Next step: `node scripts/sofascore/import.ts ~/Downloads/sofascore-218-97214.json` (see docs/sofascore.md).
 *
 * Ukrainian Premier League: TOURNAMENT_ID 218. SEASON_ID is the season's id in Sofascore URLs
 * (…/unique-tournament/218/season/97214/…; 26/27 = 97214) — change it for another season.
 */
(async () => {
  const TOURNAMENT_ID = 218;
  const SEASON_ID = 97214;
  const ROUNDS = 30;
  const DELAY_MS = 400;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const get = async (path) => {
    const res = await fetch('/api/v1' + path, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
    return res.json();
  };

  const matches = [];
  const failed = [];
  let finished = 0;
  try {
    for (let round = 1; round <= ROUNDS; round++) {
      const data = await get(`/unique-tournament/${TOURNAMENT_ID}/season/${SEASON_ID}/events/round/${round}`);
      const events = (data.events || []).filter((e) => e.status && e.status.type === 'finished');
      finished += events.length;
      console.log(`round ${round}: ${events.length} finished`);
      for (const event of events) {
        await sleep(DELAY_MS);
        try {
          matches.push({ event, lineups: await get(`/event/${event.id}/lineups`) });
        } catch (err) {
          failed.push(event.id);
          console.warn('lineups failed', event.id, String(err));
        }
      }
      await sleep(DELAY_MS);
    }
  } catch (err) {
    console.error('stopped early (partial file will still be offered):', String(err));
  }

  console.log(`done: ${matches.length}/${finished} matches with lineups, ${failed.length} failed`, failed);
  const file = { tournamentId: TOURNAMENT_ID, seasonId: SEASON_ID, collectedAt: new Date().toISOString(), matches };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  a.download = `sofascore-${TOURNAMENT_ID}-${SEASON_ID}.json`;
  a.click();
})();
