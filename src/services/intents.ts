export type CopilotIntent =
  | { type: 'NAVIGATE_NEAREST' }
  | { type: 'NAVIGATE_GOOGLE_MAPS' }
  | { type: 'BOOK_SLOT' }
  | { type: 'FILTER_FAST' }
  | { type: 'FILTER_AVAILABLE' }
  | { type: 'FILTER_5KM' }
  | { type: 'FILTER_STATIONS'; radiusKm?: number; fastOnly: boolean; availableOnly: boolean }
  | { type: 'RAISE_PAYMENT_QUERY' }
  | { type: 'ASK' };

/** Deterministic local intent routing for the actions named in the ZEUS method deck. */
export function parseCopilotIntent(message: string): CopilotIntent {
  const query = message.trim().toLowerCase();
  if (/\b(payment query|payment dispute|raise (a )?(query|dispute)|payment (issue|problem)|utr issue|charge complaint)\b/.test(query)) {
    return { type: 'RAISE_PAYMENT_QUERY' };
  }
  if (/\b(book|reserve)\b/.test(query)) return { type: 'BOOK_SLOT' };
  if (/\b(google maps|open maps|directions in maps)\b/.test(query)) return { type: 'NAVIGATE_GOOGLE_MAPS' };
  if (/\b(navigate|take me|route me|drive me)\b/.test(query) && /\b(nearest|closest|charger|station)\b/.test(query)) {
    return { type: 'NAVIGATE_NEAREST' };
  }
  const radiusRequested = /\b(within|under|less than|5\s?km|five kilometers?)\b/.test(query);
  const fastRequested = /\b(fast chargers?|fast charging|100\s?kw|rapid chargers?)\b/.test(query);
  const availableRequested = /\b(available|open|free plug|free charger)\b/.test(query);
  if ((radiusRequested && (fastRequested || availableRequested)) || (fastRequested && availableRequested)) {
    return { type: 'FILTER_STATIONS', ...(radiusRequested ? { radiusKm: 5 } : {}), fastOnly: fastRequested, availableOnly: availableRequested };
  }
  if (radiusRequested) return { type: 'FILTER_5KM' };
  if (fastRequested) return { type: 'FILTER_FAST' };
  if (availableRequested) return { type: 'FILTER_AVAILABLE' };
  return { type: 'ASK' };
}
