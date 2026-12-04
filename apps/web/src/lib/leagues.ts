/**
 * Supported leagues. Client-safe (no server imports) — import this instead of
 * `fotmob.ts` in components/pages so the large FotMob module stays out of the client bundle.
 * Adding a league: see docs/adding-a-league.md (`mantraTournamentId` is part of the entry).
 */

export interface FotMobLeague {
  id: number;
  name: string;
  country: string;
  countryCode: string;
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string;
  /** mantrafootball.org tournament id (stable across seasons) — used to fetch official positions / import squads. */
  mantraTournamentId: number;
  /**
   * Official suspension list to overlay on the card-based detection (`lib/upl.ts`). Only leagues whose
   * federation publishes a machine-readable list; others rely on cards from match events alone.
   */
  suspensionSource?: 'upl';
  /**
   * Sofascore unique-tournament id. When set, player ratings / minutes / starts come from matches imported from
   * Sofascore (`lib/sofascoreStore.ts`, docs/sofascore.md) instead of FotMob, which has no ratings for the league.
   */
  sofascoreTournamentId?: number;
  /**
   * true = Sofascore is also the source of player RATINGS (season rating + form ratings). Only for a league FotMob has no
   * ratings for (Ukraine). Elsewhere Sofascore supplies minutes / starts / goals / assists / results only: the scoring weights
   * are fitted to FotMob ratings and Sofascore's scale differs, so the two must not be mixed.
   */
  sofascoreRatings?: boolean;
  /** Fallback Sofascore season id for the sync button when the `seasons` endpoint can't be read (changes every season). */
  sofascoreSeasonId?: number;
  /**
   * Last known FotMob season ids (current / previous), used only when the live lookup and the cache have none — FotMob's
   * `www` API can be blocked, and without a season id the analytics page has no stats at all. They change every season:
   * refresh them when a new season starts (the `primarySeasonId` of any team in `www.fotmob.com/api/data/teams`).
   */
  fotmobSeasonId?: string;
  fotmobPrevSeasonId?: string;
  /**
   * ESPN league slug (`lib/espn.ts`): the fallback source of the schedule when FotMob's `www` API is blocked. Leagues ESPN
   * does not cover (Ukraine) have none.
   */
  espnSlug?: string;
  /** Accumulated yellow cards that trigger a one-match ban in this league. Default 5 (see `suspensionRules.ts`). */
  yellowCardBanThreshold?: number;
}

export const LEAGUES: FotMobLeague[] = [
  {
    id: 47,
    name: 'Premier League',
    country: 'England',
    countryCode: 'GB-ENG',
    primaryColor: '#3d195b',
    secondaryColor: '#00ff85',
    logoUrl: 'https://images.fotmob.com/image_resources/logo/leaguelogo/47.png',
    mantraTournamentId: 2,
    sofascoreTournamentId: 17,
    espnSlug: 'eng.1',
    fotmobSeasonId: '36781',
    fotmobPrevSeasonId: '27110',
  },
  {
    id: 55,
    name: 'Serie A',
    country: 'Italy',
    countryCode: 'IT',
    primaryColor: '#024494',
    secondaryColor: '#000000',
    logoUrl: 'https://images.fotmob.com/image_resources/logo/leaguelogo/55.png',
    mantraTournamentId: 1,
    sofascoreTournamentId: 23,
    espnSlug: 'ita.1',
    fotmobSeasonId: '36072',
    fotmobPrevSeasonId: '27044',
  },
  {
    id: 40,
    name: 'First Division A',
    country: 'Belgium',
    countryCode: 'BE',
    primaryColor: '#1a1a2e',
    secondaryColor: '#e94560',
    logoUrl: 'https://images.fotmob.com/image_resources/logo/leaguelogo/40.png',
    mantraTournamentId: 13,
    sofascoreTournamentId: 38,
    espnSlug: 'bel.1',
    fotmobSeasonId: '37803',
    fotmobPrevSeasonId: '27152',
  },
  {
    id: 441,
    name: 'Ukrainian Premier League',
    country: 'Ukraine',
    countryCode: 'UA',
    primaryColor: '#005bbb',
    secondaryColor: '#ffd500',
    logoUrl: 'https://images.fotmob.com/image_resources/logo/leaguelogo/441.png',
    mantraTournamentId: 15,
    suspensionSource: 'upl',
    sofascoreTournamentId: 218,
    fotmobSeasonId: '43049',
    fotmobPrevSeasonId: '27187',
    sofascoreRatings: true,
    sofascoreSeasonId: 97214, // 26/27
    // upl.ua lists players with 4 yellows and no red as banned for 1 match (Chekh, Perduta, Da Silva — Dec 2026).
    yellowCardBanThreshold: 4,
  },
  {
    id: 87,
    name: 'LaLiga',
    country: 'Spain',
    countryCode: 'ES',
    primaryColor: '#ee8707',
    secondaryColor: '#a50044',
    logoUrl: 'https://images.fotmob.com/image_resources/logo/leaguelogo/87.png',
    mantraTournamentId: 5,
    sofascoreTournamentId: 8,
    espnSlug: 'esp.1',
  },
];
