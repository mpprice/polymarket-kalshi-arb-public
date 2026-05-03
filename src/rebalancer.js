/**
 * Capital utilization monitor. Alerts when exchange balances are imbalanced.
 * Actual rebalancing is manual (cross-domain transfer).
 */

export class Rebalancer {
    constructor(config, logger) {
        this.alertThreshold = config.rebalanceAlertThreshold || 0.3; // alert at 30%
        this.logger = logger || console;
        this.balances = { polymarket: 0, kalshi: 0 };
        this.initialBalances = { polymarket: 0, kalshi: 0 };
    }

    setBalances(polymarket, kalshi) {
        this.balances.polymarket = polymarket;
        this.balances.kalshi = kalshi;
    }

    setInitialBalances(polymarket, kalshi) {
        this.initialBalances.polymarket = polymarket;
        this.initialBalances.kalshi = kalshi;
        this.balances.polymarket = polymarket;
        this.balances.kalshi = kalshi;
    }

    updateAfterTrade(exchange, amountUsd) {
        if (exchange === 'polymarket') {
            this.balances.polymarket -= amountUsd;
        } else {
            this.balances.kalshi -= amountUsd;
        }
    }

    updateAfterResolution(exchange, payoutUsd) {
        if (exchange === 'polymarket') {
            this.balances.polymarket += payoutUsd;
        } else {
            this.balances.kalshi += payoutUsd;
        }
    }

    checkAlerts() {
        const alerts = [];
        const total = this.balances.polymarket + this.balances.kalshi;
        if (total <= 0) return alerts;

        const polyPct = this.balances.polymarket / total;
        const kalshiPct = this.balances.kalshi / total;

        if (polyPct < this.alertThreshold) {
            alerts.push({
                level: 'WARNING',
                message: `Polymarket balance low: $${this.balances.polymarket.toFixed(2)} (${(polyPct * 100).toFixed(1)}% of total). Consider rebalancing.`,
            });
        }
        if (kalshiPct < this.alertThreshold) {
            alerts.push({
                level: 'WARNING',
                message: `Kalshi balance low: $${this.balances.kalshi.toFixed(2)} (${(kalshiPct * 100).toFixed(1)}% of total). Consider rebalancing.`,
            });
        }

        for (const alert of alerts) {
            this.logger.warn(`[REBALANCER] ${alert.message}`);
        }
        return alerts;
    }

    getStatus() {
        const total = this.balances.polymarket + this.balances.kalshi;
        return {
            polymarket: this.balances.polymarket,
            kalshi: this.balances.kalshi,
            total,
            polymarketPct: total > 0 ? (this.balances.polymarket / total * 100).toFixed(1) : '0.0',
            kalshiPct: total > 0 ? (this.balances.kalshi / total * 100).toFixed(1) : '0.0',
        };
    }
}
