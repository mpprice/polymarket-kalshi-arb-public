/**
 * Risk manager: position sizing, exposure limits, Kelly criterion.
 */

export class RiskManager {
    constructor(config) {
        this.maxPairExposure = config.maxPairExposure || 50;       // $50 per pair
        this.maxTotalExposure = config.maxTotalExposure || 1000;   // $1000 total
        this.maxPerExchange = config.maxPerExchange || 600;        // $600 per exchange
        this.minNetEdgeCents = config.minNetEdgeCents || 1.5;      // min 1.5c net edge
        this.maxDaysToResolution = config.maxDaysToResolution || 14;
        this.currentExposure = { polymarket: 0, kalshi: 0, total: 0, pairs: 0 };
    }

    /**
     * Kelly fraction for hedged arb. Since arb is near-riskless when both legs fill,
     * variance is very low. We use half-Kelly as a safety margin.
     *
     * For a riskless arb: optimal bet = edge / variance.
     * With hedged positions, effective Kelly is high; we cap at maxPairExposure.
     */
    kellySize(netEdgeCents, contractPriceCents) {
        if (netEdgeCents <= 0) return 0;

        // Edge as fraction of payout (100c)
        const edgeFraction = netEdgeCents / 100;

        // For hedged arb, win prob ~1 (minus execution risk ~5%)
        const winProb = 0.95;
        const lossProb = 0.05;

        // Kelly: f = (p * b - q) / b where b = odds, p = win prob, q = loss prob
        // For binary: b = (100 - contractPriceCents) / contractPriceCents
        // Simplified half-Kelly for arb:
        const halfKelly = (edgeFraction * winProb) / 2;

        // Convert to dollar amount (max = maxPairExposure)
        const dollarSize = Math.min(halfKelly * this.maxTotalExposure, this.maxPairExposure);
        return Math.max(0, Math.floor(dollarSize * 100) / 100); // round to cents
    }

    /**
     * Check if we can open a new position.
     * @returns {{ allowed: boolean, reason?: string, sizeUsd: number }}
     */
    checkNewPosition(netEdgeCents, polyPriceCents, kalshiPriceCents) {
        if (netEdgeCents < this.minNetEdgeCents) {
            return { allowed: false, reason: `Net edge ${netEdgeCents.toFixed(2)}c < min ${this.minNetEdgeCents}c`, sizeUsd: 0 };
        }

        if (this.currentExposure.total >= this.maxTotalExposure) {
            return { allowed: false, reason: `Total exposure $${this.currentExposure.total} >= max $${this.maxTotalExposure}`, sizeUsd: 0 };
        }

        // Calculate size
        const avgPrice = (polyPriceCents + kalshiPriceCents) / 2;
        let sizeUsd = this.kellySize(netEdgeCents, avgPrice);

        // Respect per-exchange limits
        const polyRoom = this.maxPerExchange - this.currentExposure.polymarket;
        const kalshiRoom = this.maxPerExchange - this.currentExposure.kalshi;
        const totalRoom = this.maxTotalExposure - this.currentExposure.total;
        sizeUsd = Math.min(sizeUsd, polyRoom, kalshiRoom, totalRoom / 2, this.maxPairExposure);

        if (sizeUsd < 1) {
            return { allowed: false, reason: 'Computed size < $1', sizeUsd: 0 };
        }

        return { allowed: true, sizeUsd };
    }

    addPosition(polyUsd, kalshiUsd) {
        this.currentExposure.polymarket += polyUsd;
        this.currentExposure.kalshi += kalshiUsd;
        this.currentExposure.total += polyUsd + kalshiUsd;
        this.currentExposure.pairs += 1;
    }

    removePosition(polyUsd, kalshiUsd) {
        this.currentExposure.polymarket = Math.max(0, this.currentExposure.polymarket - polyUsd);
        this.currentExposure.kalshi = Math.max(0, this.currentExposure.kalshi - kalshiUsd);
        this.currentExposure.total = Math.max(0, this.currentExposure.total - polyUsd - kalshiUsd);
        this.currentExposure.pairs = Math.max(0, this.currentExposure.pairs - 1);
    }

    getExposure() {
        return { ...this.currentExposure };
    }
}
