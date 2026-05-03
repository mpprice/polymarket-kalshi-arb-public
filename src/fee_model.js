/**
 * Fee model for Polymarket + Kalshi cross-exchange arbitrage.
 *
 * Kalshi fees: tiered by contract price (https://kalshi.com/docs/faq/fees)
 *   - Contracts at 2-5c or 95-98c: 1.5c per contract
 *   - Contracts at 6-10c or 90-94c: 2.0c per contract
 *   - Contracts at 11-25c or 75-89c: 2.5c per contract
 *   - Contracts at 26-50c or 50-74c: 3.0c per contract
 *   - Contracts at 50c: 3.5c per contract (max)
 *
 * Polymarket: ~0 explicit fee, but effective spread cost + gas (~$0.01 per tx on Polygon).
 */

// Kalshi fee per contract in cents, based on contract price in cents
export function kalshiFeePerContract(priceCents) {
    const p = Math.round(priceCents);
    if (p <= 1 || p >= 99) return 0; // no fee at extremes
    if (p <= 5 || p >= 95) return 1.5;
    if (p <= 10 || p >= 90) return 2.0;
    if (p <= 25 || p >= 75) return 2.5;
    if (p <= 49 || p >= 51) return 3.0;
    return 3.5; // exactly 50c
}

// Polymarket effective cost per contract in cents
// Gas is ~$0.01 per tx = ~1c amortized over small trades, negligible for larger ones
// Spread cost is market-dependent; we use a conservative estimate
const POLY_GAS_CENTS = 1.0;
const POLY_SPREAD_ESTIMATE_CENTS = 0.5;

export function polymarketFeePerContract() {
    return POLY_GAS_CENTS + POLY_SPREAD_ESTIMATE_CENTS;
}

/**
 * Calculate net edge after all fees.
 *
 * @param {number} polyPriceCents - Price on Polymarket side (cents)
 * @param {number} kalshiPriceCents - Price on Kalshi side (cents)
 * @param {number} rawProfitCents - Raw arb profit = 100 - (polyPrice + kalshiPrice)
 * @returns {{ netEdgeCents: number, totalFeeCents: number, rawProfitCents: number }}
 */
export function calcNetEdge(polyPriceCents, kalshiPriceCents, rawProfitCents) {
    const kalshiFee = kalshiFeePerContract(kalshiPriceCents);
    const polyFee = polymarketFeePerContract();
    const totalFeeCents = kalshiFee + polyFee;
    const netEdgeCents = rawProfitCents - totalFeeCents;

    return {
        rawProfitCents,
        kalshiFeeCents: kalshiFee,
        polyFeeCents: polyFee,
        totalFeeCents,
        netEdgeCents,
    };
}
