/**
 * Read-only probe, part 2: which kinds of absences does Sofascore report in a lineup's `missingPlayers`, and how are red
 * cards marked in `incidents`? Needed to tell a SUSPENSION from an injury before we import them.
 * For each league it reads the lineups of the next ~10 upcoming and the last ~15 finished matches and tallies
 * (type, reason, description) with one sample player each, plus the card classes of the finished ones.
 * Sofascore blocks server-side requests (403), so this runs in YOUR browser: open https://www.sofascore.com,
 * DevTools → Console → paste this whole file → Enter. ~25 requests per league + the rounds (250 ms apart): about 2 minutes.
 * It downloads `sofascore-probe-availability.json` (public match data only).
 */
(async () => {
  const LEAGUES = { 'Premier League': 17, 'Serie A': 23, 'Belgium': 38, 'LaLiga': 8, 'Ukraine': 218 };
  const UPCOMING = 10;
  const FINISHED = 15;
  const MAX_ROUNDS = 40;
  const DELAY_MS = 250;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const get = async (path) => {
    const res = await fetch('/api/v1' + path, { headers: { Accept: 'application/json' } });
    return res.ok ? res.json() : { __status: res.status };
  };

  const report = { collectedAt: new Date().toISOString(), leagues: {} };
  for (const [name, tid] of Object.entries(LEAGUES)) {
    try {
      const seasons = await get(`/unique-tournament/${tid}/seasons`);
      const seasonId = seasons.seasons && seasons.seasons[0] && seasons.seasons[0].id;
      const events = [];
      for (let round = 1; round <= MAX_ROUNDS; round++) {
        const data = await get(`/unique-tournament/${tid}/season/${seasonId}/events/round/${round}`);
        if (data.__status || !(data.events || []).length) break;
        events.push(...data.events);
        await sleep(DELAY_MS);
      }
      const finished = events.filter((e) => e.status && e.status.type === 'finished').sort((a, b) => b.startTimestamp - a.startTimestamp).slice(0, FINISHED);
      const upcoming = events.filter((e) => e.status && e.status.type === 'notstarted').sort((a, b) => a.startTimestamp - b.startTimestamp).slice(0, UPCOMING);

      const tally = {};
      const cardClasses = {};
      const perTeamUpcoming = [];
      const add = (side, scope, teamName) => {
        const list = (side && side.missingPlayers) || [];
        if (scope === 'upcoming') perTeamUpcoming.push({ team: teamName, missing: list.length });
        for (const m of list) {
          const k = `${scope} | type=${m.type} | reason=${m.reason} | externalType=${m.externalType} | ${m.description}`;
          if (!tally[k]) tally[k] = { count: 0, sample: `${m.player && m.player.name} (${m.player && m.player.position}) end=${m.expectedEndDate || '-'}` };
          tally[k].count += 1;
        }
      };
      for (const [scope, list] of [['upcoming', upcoming], ['finished', finished]]) {
        for (const ev of list) {
          const l = await get(`/event/${ev.id}/lineups`);
          await sleep(DELAY_MS);
          if (!l.__status) { add(l.home, scope, ev.homeTeam.name); add(l.away, scope, ev.awayTeam.name); }
          if (scope === 'finished') {
            const inc = await get(`/event/${ev.id}/incidents`);
            await sleep(DELAY_MS);
            for (const i of inc.incidents || []) {
              if (i.incidentType !== 'card') continue;
              const k = `${i.incidentClass} | reason=${i.reason || '-'} | rescinded=${i.rescinded}`;
              cardClasses[k] = (cardClasses[k] || 0) + 1;
            }
          }
        }
      }
      report.leagues[name] = { tournamentId: tid, seasonId, upcomingChecked: upcoming.length, finishedChecked: finished.length, tally, cardClasses, perTeamUpcoming };
      console.log(name, report.leagues[name]);
    } catch (err) {
      report.leagues[name] = { error: String(err) };
      console.warn(name, err);
    }
  }

  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  a.download = 'sofascore-probe-availability.json';
  a.click();
  console.log('done — sofascore-probe-availability.json downloaded');
})();
