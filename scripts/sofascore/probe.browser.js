/**
 * Read-only probe: shows what Sofascore returns for the things we do NOT import yet — match `incidents` (cards) and the
 * `missingPlayers` of a lineup (injured / suspended) — for the last finished and the next upcoming match of a league.
 * Sofascore blocks server-side requests (403), so this runs in YOUR browser: open https://www.sofascore.com,
 * DevTools → Console → paste this whole file → Enter. ~40 requests (rounds, 250 ms apart) + 4 for the two matches.
 * It prints a compact structure report and downloads `sofascore-probe.json` (no cookies, only public match data).
 *
 * Premier League: TOURNAMENT_ID 17. Ukrainian Premier League: 218. Serie A 23, Belgium 38, LaLiga 8.
 */
(async () => {
  const TOURNAMENT_ID = 17;
  const MAX_ROUNDS = 40;
  const DELAY_MS = 250;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const get = async (path) => {
    const res = await fetch('/api/v1' + path, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { __status: res.status };
    return res.json();
  };
  const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : null);

  const seasons = await get(`/unique-tournament/${TOURNAMENT_ID}/seasons`);
  const seasonId = seasons.seasons && seasons.seasons[0] && seasons.seasons[0].id;
  console.log('season', seasonId, seasons.seasons && seasons.seasons[0] && seasons.seasons[0].year);

  const events = [];
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const data = await get(`/unique-tournament/${TOURNAMENT_ID}/season/${seasonId}/events/round/${round}`);
    if (data.__status || !(data.events || []).length) break;
    events.push(...data.events);
    await sleep(DELAY_MS);
  }
  const finished = events.filter((e) => e.status && e.status.type === 'finished').sort((a, b) => b.startTimestamp - a.startTimestamp);
  const upcoming = events.filter((e) => e.status && e.status.type === 'notstarted').sort((a, b) => a.startTimestamp - b.startTimestamp);
  const last = finished[0];
  const next = upcoming[0];
  console.log('events', events.length, 'finished', finished.length, 'upcoming', upcoming.length);

  const report = { tournamentId: TOURNAMENT_ID, seasonId, collectedAt: new Date().toISOString(), counts: { events: events.length, finished: finished.length, upcoming: upcoming.length } };

  const one = async (label, ev) => {
    if (!ev) return { note: 'no such event' };
    const out = { eventId: ev.id, match: `${ev.homeTeam.name} - ${ev.awayTeam.name}`, startTimestamp: ev.startTimestamp, status: ev.status };
    const incidents = await get(`/event/${ev.id}/incidents`);
    await sleep(DELAY_MS);
    const lineups = await get(`/event/${ev.id}/lineups`);
    await sleep(DELAY_MS);
    const incList = incidents.incidents || [];
    const types = {};
    for (const i of incList) { const k = `${i.incidentType}${i.incidentClass ? ':' + i.incidentClass : ''}`; types[k] = (types[k] || 0) + 1; }
    out.incidents = {
      status: incidents.__status || 200,
      topLevelKeys: keys(incidents),
      types,
      firstCard: incList.find((i) => i.incidentType === 'card') || null,
      firstOther: incList.find((i) => i.incidentType !== 'card') || null,
    };
    out.lineups = {
      status: lineups.__status || 200,
      topLevelKeys: keys(lineups),
      confirmed: lineups.confirmed,
      homeKeys: keys(lineups.home),
      awayKeys: keys(lineups.away),
      homeMissingPlayers: (lineups.home && lineups.home.missingPlayers) || null,
      awayMissingPlayers: (lineups.away && lineups.away.missingPlayers) || null,
      firstPlayerEntryKeys: keys(lineups.home && lineups.home.players && lineups.home.players[0]),
    };
    console.log(label, out);
    return out;
  };

  report.lastFinished = await one('last finished', last);
  report.nextUpcoming = await one('next upcoming', next);

  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  a.download = 'sofascore-probe.json';
  a.click();
  console.log('done — sofascore-probe.json downloaded');
})();
