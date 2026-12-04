'use client';

import type { ModuleSuggestion } from '@/lib/tourModules';

/**
 * The best formations of the auto-select (best first), each with its optimal XI. Clicking one shows it on the
 * pitch. `activeModule` is the formation currently applied (null after a manual edit of the XI).
 */
export function TacticOptions({
  suggestions,
  activeModule,
  onSelect,
}: {
  suggestions: ModuleSuggestion[];
  activeModule: string | null;
  onSelect: (suggestion: ModuleSuggestion) => void;
}) {
  if (suggestions.length < 2) return null;
  const best = suggestions[0];

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">Top {suggestions.length} tactics</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {suggestions.map((s, i) => {
          const active = s.moduleName === activeModule;
          const gap = s.score - best.score;
          return (
            <button
              key={s.moduleName}
              onClick={() => onSelect(s)}
              aria-pressed={active}
              className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition ${
                active
                  ? 'border-white/40 bg-white/12'
                  : 'border-white/8 bg-gray-900 hover:border-white/15 hover:bg-gray-800/60'
              }`}
            >
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">#{i + 1}</p>
                <p className="text-lg font-bold text-white">{s.moduleName}</p>
              </div>
              <div className="text-right text-xs tabular-nums">
                <p className="font-semibold text-gray-300">{s.playersScore.toFixed(1)} <span className="font-normal text-gray-500">score</span></p>
                <p className="text-gray-500">Def. bonus +{s.defenceBonus}</p>
                {i > 0 && <p className="text-red-400/80">{gap.toFixed(1)} vs #1</p>}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
