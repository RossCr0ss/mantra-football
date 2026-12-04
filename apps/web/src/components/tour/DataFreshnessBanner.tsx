import type { FreshnessIssue } from '@/lib/dataFreshness';

/** Warns on the Tour page when the score inputs (schedule, odds) are out of date. Renders nothing when all is fine. */
export function DataFreshnessBanner({ issues }: { issues: FreshnessIssue[] }) {
  if (issues.length === 0) return null;
  const stale = issues.some((i) => i.level === 'stale');
  return (
    <div
      role="alert"
      className={`rounded-xl border px-4 py-3 text-xs ${
        stale ? 'border-red-500/30 bg-red-950/30 text-red-200' : 'border-amber-500/30 bg-amber-950/30 text-amber-200'
      }`}
    >
      <p className="font-semibold">{stale ? 'Outdated data — the suggested lineup may be wrong' : 'Check the data'}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {issues.map((i) => <li key={i.text}>{i.text}</li>)}
      </ul>
    </div>
  );
}
