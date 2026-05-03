import { calcNetEdge } from './fee_model.js';

export function calculateArbitrage(match) {
    const { polymarket, kalshi } = match;

    // Strategy 1: Buy YES on Polymarket + Buy NO on Kalshi
    const strategy1Cost = polymarket.yesPrice + kalshi.noPrice;
    const strategy1RawProfit = 100 - strategy1Cost;
    const strategy1Fees = calcNetEdge(polymarket.yesPrice, kalshi.noPrice, strategy1RawProfit);

    // Strategy 2: Buy YES on Kalshi + Buy NO on Polymarket
    const strategy2Cost = kalshi.yesPrice + polymarket.noPrice;
    const strategy2RawProfit = 100 - strategy2Cost;
    const strategy2Fees = calcNetEdge(polymarket.noPrice, kalshi.yesPrice, strategy2RawProfit);

    let bestStrategy = null;

    if (strategy1Fees.netEdgeCents > 0 && strategy1Fees.netEdgeCents >= strategy2Fees.netEdgeCents) {
        bestStrategy = {
            type: 'STRATEGY_1',
            description: `Buy YES on Polymarket (${polymarket.yesPrice}c), Buy NO on Kalshi (${kalshi.noPrice}c)`,
            polymarketSide: 'YES',
            kalshiSide: 'NO',
            totalCost: strategy1Cost,
            profit: strategy1RawProfit,
            netEdgeCents: strategy1Fees.netEdgeCents,
            totalFeeCents: strategy1Fees.totalFeeCents,
            feeBreakdown: strategy1Fees,
        };
    } else if (strategy2Fees.netEdgeCents > 0) {
        bestStrategy = {
            type: 'STRATEGY_2',
            description: `Buy YES on Kalshi (${kalshi.yesPrice}c), Buy NO on Polymarket (${polymarket.noPrice}c)`,
            polymarketSide: 'NO',
            kalshiSide: 'YES',
            totalCost: strategy2Cost,
            profit: strategy2RawProfit,
            netEdgeCents: strategy2Fees.netEdgeCents,
            totalFeeCents: strategy2Fees.totalFeeCents,
            feeBreakdown: strategy2Fees,
        };
    }

    if (!bestStrategy) return null;

    return {
        outcome: polymarket.title,
        similarity: match.similarity,
        ...bestStrategy,
        polymarketOutcome: polymarket,
        kalshiOutcome: kalshi,
    };
}

export function findArbitrageOpportunities(matches, minProfit = 0) {
    const opportunities = [];
    for (const match of matches) {
        const arb = calculateArbitrage(match);
        // Filter by net edge (after fees), not just raw profit
        if (arb && arb.netEdgeCents > 0) opportunities.push(arb);
    }
    opportunities.sort((a, b) => b.netEdgeCents - a.netEdgeCents);
    return opportunities;
}

export function getBestOpportunity(opportunities) {
    return opportunities.length > 0 ? opportunities[0] : null;
}
