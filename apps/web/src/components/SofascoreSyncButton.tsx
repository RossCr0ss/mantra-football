'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { LEAGUES } from '@/lib/leagues';
import { clearLeagueCache } from '@/lib/clientCache';
import { syncSofascore } from '@/lib/sofascoreSync';

/**
 * "Sync Sofascore" — only for leagues with `sofascoreTournamentId` (Ukraine). The click makes the BROWSER read the
 * new finished matches from Sofascore (the server is blocked there) and post them to our API; see docs/sofascore.md.
 */
export default function SofascoreSyncButton({ leagueId }: { leagueId: number }) {
  const router = useRouter();
  const league = LEAGUES.find((l) => l.id === leagueId);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  // Sofascore answers 403 to browsers on other origins (observed for the deployed domain), so only localhost can sync.
  const [isLocal, setIsLocal] = useState(true);
  useEffect(() => { setIsLocal(['localhost', '127.0.0.1'].includes(window.location.hostname)); }, []);

  useEffect(() => {
    if (!league?.sofascoreTournamentId) return;
    fetch(`/api/leagues/${leagueId}/sofascore`)
      .then((r) => (r.ok ? r.json() : null))
      .then((s: { lastImportedAt: string | null } | null) => setLastSync(s?.lastImportedAt ?? null))
      .catch(() => {});
  }, [leagueId, league?.sofascoreTournamentId]);

  if (!league?.sofascoreTournamentId) return null;
  const tournamentId = league.sofascoreTournamentId;

  async function run() {
    setBusy(true);
    setIsError(false);
    try {
      const r = await syncSofascore({
        leagueId, tournamentId, fallbackSeasonId: league?.sofascoreSeasonId, onProgress: setMessage,
      });
      const absences = r.availabilityTeams > 0 ? `injuries/bans of ${r.availabilityTeams} teams` : '';
      setMessage(
        r.saved === 0 && r.failed === 0
          ? `Matches up to date${absences ? `, ${absences}` : ''}`
          : `+${r.saved} matches${r.failed ? `, ${r.failed} failed` : ''}${absences ? `, ${absences}` : ''}`,
      );
      if (r.saved > 0 || r.availabilityTeams > 0) {
        setLastSync(new Date().toISOString());
        clearLeagueCache(leagueId);
        router.refresh();
      }
    } catch (err) {
      setIsError(true);
      setMessage(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setBusy(false);
    }
  }

  if (!isLocal) {
    return (
      <span
        title="Sofascore only allows this from localhost. Sync there, export the snapshot and deploy (docs/sofascore.md) — this deployment already serves the bundled data."
        className="cursor-help rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-600"
      >
        Sync on localhost
      </span>
    );
  }

  return (
    <div className="flex items-center gap-2">
      {message && (
        <span className={`max-w-xs truncate text-[11px] ${isError ? 'text-red-400' : 'text-gray-400'}`} title={message}>
          {message}
        </span>
      )}
      <button
        onClick={run}
        disabled={busy}
        title={lastSync ? `Last Sofascore sync: ${new Date(lastSync).toLocaleString()}` : 'Never synced — ratings come from Sofascore for this league'}
        className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-white/8 hover:text-white disabled:opacity-60"
      >
        {busy && <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />}
        Sync Sofascore
      </button>
    </div>
  );
}
