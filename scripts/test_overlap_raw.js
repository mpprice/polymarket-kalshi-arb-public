#!/usr/bin/env node
/**
 * Minimal: just show what overlapping markets look like on both exchanges.
 */
import pmxt from 'pmxtjs';

const TOPICS = ['recession', 'Iran', 'Pope', 'GTA', 'Bitcoin', 'Trump', 'Ukraine', 'NATO', 'tariff', 'Fed rate', 'government shutdown', 'hurricane', 'earthquake', 'SpaceX', 'AI'];

async function main() {
    const poly = new pmxt.polymarket();
    const kal = new pmxt.kalshi();

    // Fetch all markets once (avoid repeated full-fetch from searchMarkets)
    console.log('Fetching all markets...');
    const [polyAll, kalAll] = await Promise.all([
        poly.fetchMarkets({ limit: 10000 }),
        kal.fetchMarkets({ limit: 10000 })
    ]);
    console.log(`Poly: ${polyAll.length} | Kalshi: ${kalAll.length}\n`);

    for (const topic of TOPICS) {
        const topicLower = topic.toLowerCase();
        const polyHits = polyAll.filter(m => m.title?.toLowerCase().includes(topicLower)).slice(0, 5);
        const kalHits = kalAll.filter(m => m.title?.toLowerCase().includes(topicLower)).slice(0, 5);

        if (polyHits.length === 0 && kalHits.length === 0) continue;

        console.log(`=== "${topic}" === (Poly: ${polyHits.length}, Kalshi: ${kalHits.length})`);
        for (const m of polyHits) {
            const yes = m.outcomes?.find(o => o.label?.toLowerCase().includes('yes'));
            console.log(`  [P] "${m.title}" → YES:${yes ? (yes.price*100).toFixed(1) : '?'}c`);
        }
        for (const m of kalHits) {
            const yes = m.outcomes?.find(o => o.label?.toLowerCase().includes('yes'));
            console.log(`  [K] "${m.title}" → YES:${yes ? (yes.price*100).toFixed(1) : '?'}c`);
        }
        console.log();
    }
}

main().catch(e => { console.error(e); process.exit(1); });
