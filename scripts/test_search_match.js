#!/usr/bin/env node
/**
 * Use pmxt's searchMarkets() to find overlapping markets by topic.
 * Tests specific known topics that exist on both exchanges.
 */

import pmxt from 'pmxtjs';

async function main() {
    const polymarket = new pmxt.polymarket();
    const kalshi = new pmxt.kalshi();

    const topics = [
        'Trump president',
        'Fed interest rates',
        'Ukraine ceasefire',
        'China Taiwan',
        'Iran',
        'Pope',
        'recession',
        'Bitcoin price',
        'Tesla stock',
        'government shutdown',
        'TikTok ban',
        'debt ceiling',
        'NATO',
        'GTA VI',
        'Super Bowl',
        'Oscar best picture',
    ];

    console.log('=== Cross-Exchange Market Search ===\n');

    for (const topic of topics) {
        let polyResults, kalshiResults;
        try {
            [polyResults, kalshiResults] = await Promise.all([
                polymarket.searchMarkets(topic),
                kalshi.searchMarkets(topic)
            ]);
        } catch (e) {
            console.log(`[${topic}] Error: ${e.message}`);
            continue;
        }

        const polyCount = Array.isArray(polyResults) ? polyResults.length : 0;
        const kalshiCount = Array.isArray(kalshiResults) ? kalshiResults.length : 0;

        if (polyCount > 0 && kalshiCount > 0) {
            console.log(`[${topic}] Poly: ${polyCount} | Kalshi: ${kalshiCount} -- OVERLAP`);
            // Show first result from each
            const p = polyResults[0];
            const k = kalshiResults[0];
            console.log(`  Poly:   "${p.title}" (${p.outcomes?.length || 0} outcomes)`);
            if (p.outcomes?.[0]) console.log(`          YES: ${(p.outcomes[0].price * 100).toFixed(1)}c`);
            console.log(`  Kalshi: "${k.title}" (${k.outcomes?.length || 0} outcomes)`);
            if (k.outcomes?.[0]) console.log(`          YES: ${(k.outcomes[0].price * 100).toFixed(1)}c`);
            console.log();
        } else {
            console.log(`[${topic}] Poly: ${polyCount} | Kalshi: ${kalshiCount}`);
        }
    }
}

main().catch(e => { console.error(e); process.exit(1); });
