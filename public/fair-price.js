/**
 * SliceDrop — Fair-Price Shield Engine
 * Compares real-time DEX execution prices against CoinGecko reference prices,
 * detects US equity weekend/after-hours markup windows, and translates price
 * spread into beginner-friendly badges with zero crypto jargon.
 */

export const FAIR_PRICE_THRESHOLDS = Object.freeze({
  DISCOUNT_PCT: -0.5,
  FAIR_MAX_PCT: 0.75,
  ELEVATED_MAX_PCT: 1.5,
  MARKUP_WARN_PCT: 1.5,
});

const SIMULATED_WEEKEND_MARKUP_PCT = 2.45;

/**
 * Returns true during US equity weekend closure window:
 * Friday >= 21:00 UTC through Monday < 13:30 UTC (includes all Saturday & Sunday UTC).
 */
export function isUsEquityWeekendWindow(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return false;

  const day = date.getUTCDay(); // 0=Sun, 1=Mon, ..., 5=Fri, 6=Sat
  const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes();

  if (day === 6 || day === 0) return true;
  if (day === 5 && utcMinutes >= 21 * 60) return true;
  if (day === 1 && utcMinutes < 13 * 60 + 30) return true;
  return false;
}

/**
 * Returns true when US regular equity market hours are closed (13:30–21:00 UTC Mon–Fri).
 */
export function isUsEquityAfterHours(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return false;
  if (isUsEquityWeekendWindow(date)) return true;

  const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  return utcMinutes < 13 * 60 + 30 || utcMinutes >= 21 * 60;
}

function formatSignedPct(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return '+0.00%';
  const rounded = Math.round(n * 100) / 100;
  if (Object.is(rounded, -0) || rounded === 0) return '+0.00%';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}%`;
}

function roundTo(value, decimals = 4) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

/**
 * Evaluate live gift card pricing against reference market pricing.
 *
 * All user-facing strings (`shortLabel`, `badgeText`, `explanation`,
 * `recommendedAlternativeLabel`) are strictly free of crypto jargon.
 */
export function evaluateFairPrice({
  card = {},
  referencePriceUsd,
  executionPriceUsd,
  priceImpactPct = 0,
  simulateWeekend = false,
  now = new Date(),
} = {}) {
  const evalDate = now instanceof Date ? now : new Date(now);
  const realWeekend = isUsEquityWeekendWindow(evalDate);
  const afterHours = isUsEquityAfterHours(evalDate);
  const isStock = card?.assetClass === 'stock';

  const ref = Number(referencePriceUsd);
  const rawExec = Number(executionPriceUsd);
  const validRef = Number.isFinite(ref) && ref > 0;
  const validExec = Number.isFinite(rawExec) && rawExec > 0;

  const simulatedWeekendPreview = Boolean(simulateWeekend && isStock);
  const effectiveWeekend = Boolean(realWeekend || simulatedWeekendPreview);

  let effectiveExec = validExec ? rawExec : 0;
  if (simulatedWeekendPreview) {
    if (validRef) {
      effectiveExec = ref * (1 + SIMULATED_WEEKEND_MARKUP_PCT / 100);
    } else if (validExec) {
      effectiveExec = rawExec * (1 + SIMULATED_WEEKEND_MARKUP_PCT / 100);
    }
  }

  let diffPct = null;
  if (validRef && effectiveExec > 0) {
    diffPct = ((effectiveExec - ref) / ref) * 100;
  } else if (simulatedWeekendPreview && validExec) {
    diffPct = SIMULATED_WEEKEND_MARKUP_PCT;
  }

  const hasComparableSpread = diffPct !== null && Number.isFinite(diffPct);
  const diffPctRounded = hasComparableSpread ? roundTo(diffPct, 2) : null;
  const diffBps = hasComparableSpread ? Math.round(diffPct * 100) : 0;
  const signedPct = hasComparableSpread ? formatSignedPct(diffPct) : '';

  const recommendedAltId = card?.id === 'gold' ? 'safe-pick' : 'gold';
  const recommendedAltLabel =
    card?.id === 'gold' ? 'Try Safe Pick' : 'Try Gold Instead';

  let status = 'FAIR';
  let badgeColor = 'green';
  let shortLabel = 'Fair Price Now';
  let badgeText = `Fair Price Now · ${signedPct} vs market`;
  let explanation = `Live buying price closely matches the market reference (${signedPct}). Prices may change before purchase.`;
  let recommendedAlternativeCardId = null;
  let recommendedAlternativeLabel = null;

  if (!hasComparableSpread) {
    status = 'UNAVAILABLE';
    badgeColor = 'neutral';
    shortLabel = 'Price pending';
    badgeText = 'Price comparison unavailable';
    explanation = 'We need both a market reference and a buying quote to compare prices. Try again shortly.';
  } else if (diffPct >= FAIR_PRICE_THRESHOLDS.MARKUP_WARN_PCT - 1e-9) {
    status = 'MARKUP_WARNING';
    badgeColor = 'orange';
    shortLabel = simulatedWeekendPreview ? 'Example markup' : effectiveWeekend ? 'Weekend Markup' : 'High Markup';
    badgeText = effectiveWeekend
      ? `Weekend Markup · ${signedPct} above market`
      : `High Markup · ${signedPct} above market`;
    recommendedAlternativeCardId = recommendedAltId;
    recommendedAlternativeLabel = recommendedAltLabel;
    explanation = simulatedWeekendPreview
      ? `Example weekend spread of ${signedPct} over market price. Compare Gold before choosing.`
      : effectiveWeekend
        ? `Stock markets are closed for the weekend, so live buying price is ${signedPct} above reference. Compare another card.`
        : `Live buying price is ${signedPct} above the market reference right now. ${recommendedAltLabel} to compare prices.`;
  } else if (diffPct >= FAIR_PRICE_THRESHOLDS.FAIR_MAX_PCT - 1e-9) {
    status = 'ELEVATED';
    badgeColor = 'amber';
    shortLabel = 'Slight Markup';
    badgeText = `Slight Markup · ${signedPct} vs market`;
    explanation = `Live buying price is slightly above the market reference (${signedPct}), still within normal range.`;
  } else if (diffPct <= FAIR_PRICE_THRESHOLDS.DISCOUNT_PCT + 1e-9) {
    status = 'DISCOUNT';
    badgeColor = 'green';
    shortLabel = 'Below Reference';
    badgeText = `Below Reference · ${signedPct} vs market`;
    explanation = `The quote is ${Math.abs(diffPctRounded).toFixed(2)}% below the market reference.`;
  }

  return {
    status,
    badgeColor,
    shortLabel,
    badgeText,
    explanation,
    diffPct: diffPctRounded,
    diffBps,
    referencePriceUsd: validRef ? roundTo(ref, 6) : 0,
    executionPriceUsd: effectiveExec > 0 ? roundTo(effectiveExec, 6) : 0,
    rawExecutionPriceUsd: validExec ? roundTo(rawExec, 6) : 0,
    priceImpactPct: roundTo(Number(priceImpactPct) || 0, 4),
    isWeekend: effectiveWeekend,
    isRealWeekend: realWeekend,
    isAfterHours: afterHours,
    simulatedWeekendPreview,
    recommendedAlternativeCardId,
    recommendedAlternativeLabel,
    dataAvailable: validRef && validExec && !simulatedWeekendPreview,
    evaluatedAt: evalDate.toISOString(),
  };
}
