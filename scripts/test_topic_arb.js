#!/usr/bin/env node
/**
 * Topic-based cross-exchange arb scanner.
 * 1. Search both exchanges for overlapping topics
 * 2. Within each topic, find binary markets that ask the same question
 * 3. Compute arb edges
 */

import pmxt from 'pmxtjs';
import { calcNetEdge } from '../src/fee_model.js';

const TOPICS = [
    'recession', 'Fed rate cut', 'Fed rate hike', 'interest rates',
    'Iran war', 'Iran nuclear', 'Iran strait hormuz',
    'Ukraine ceasefire', 'Ukraine peace deal', 'Russia Ukraine',
    'China Taiwan invasion', 'China Taiwan blockade',
    'Trump impeach', 'Trump resign', 'Trump president 2028',
    'government shutdown',
    'Pope', 'next pope',
    'GTA VI release',
    'Bitcoin', 'BTC price',
    'Ethereum', 'ETH price',
    'S&P 500', 'stock market crash',
    'debt ceiling', 'US default',
    'NATO', 'NATO withdraw',
    'TikTok',
    'AI regulation', 'AI model',
    'Tesla',
    'SpaceX', 'Mars',
    'climate', 'hurricane',
    'earthquake', 'wildfire',
    'election 2026', 'midterm',
    'immigration', 'border',
    'tariff', 'trade war',
];

function normalizeForComparison(title) {
    return title
        .toLowerCase()
        .replace(/[?!.,;:'"()\-]/g, ' ')
        .replace(/\bwill\b/g, '')
        .replace(/\bthe\b/g, '')
        .replace(/\bby\b/g, '')
        .replace(/\bbefore\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function wordOverlap(t1, t2) {
    const s1 = new Set(t1.split(' ').filter(w => w.length >= 3));
    const s2 = new Set(t2.split(' ').filter(w => w.length >= 3));
    const inter = [...s1].filter(w => s2.has(w));
    const union = new Set([...s1, ...s2]);
    return { overlap: inter.length, jaccard: inter.length / union.size, sharedWords: inter };
}

async function main() {
    const polymarket = new pmxt.polymarket();
    const kalshi = new pmxt.kalshi();

    console.log('=== Topic-Based Cross-Exchange Arb Scanner ===\n');

    const allPairs = [];
    let topicCount = 0;

    for (const topic of TOPICS) {
        let polyResults, kalshiResults;
        try {
            [polyResults, kalshiResults] = await Promise.all([
                polymarket.searchMarkets(topic),
                kalshi.searchMarkets(topic)
            ]);
        } catch (e) {
            continue;
        }

        if (!polyResults?.length || !kalshiResults?.length) continue;

        // Filter to binary markets with prices
        const polyBinary = polyResults.filter(m => m.outcomes?.length >= 2 && m.outcomes[0]?.price > 0);
        const kalshiBinary = kalshiResults.filter(m => m.outcomes?.length >= 2 && m.outcomes[0]?.price > 0);
        if (!polyBinary.length || !kalshiBinary.length) continue;

        topicCount++;

        // Cross-compare within this topic
        for (const pm of polyBinary) {
            for (const km of kalshiBinary) {
                const normP = normalizeForComparison(pm.title);
                const normK = normalizeForComparison(km.title);
                const { overlap, jaccard, sharedWords } = wordOverlap(normP, normK);

                if (overlap < 2 || jaccard < 0.25) continue;

                // Get prices
                const polyYes = pm.outcomes.find(o => o.label?.toLowerCase().includes('yes'))?.price * 100;
                const polyNo = pm.outcomes.find(o => o.label?.toLowerCase().includes('no'))?.price * 100;
                const kalshiYes = km.outcomes.find(o => o.label?.toLowerCase().includes('yes'))?.price * 100;
                const kalshiNo = km.outcomes.find(o => o.label?.toLowerCase().includes('no'))?.price * 100;

                if (!polyYes || !polyNo || !kalshiYes || !kalshiNo) continue;

                // Strategy 1: Buy YES Poly + Buy NO Kalshi
                const raw1 = 100 - (polyYes + kalshiNo);
                const fees1 = calcNetEdge(polyYes, kalshiNo, raw1);

                // Strategy 2: Buy YES Kalshi + Buy NO Poly
                const raw2 = 100 - (kalshiYes + polyNo);
                const fees2 = calcNetEdge(polyNo, kalshiYes, raw2);

                const bestRaw = Math.max(raw1, raw2);
                const bestNet = Math.max(fees1.netEdgeCents, fees2.netEdgeCents);
                const bestStrategy = fees1.netEdgeCents >= fees2.netEdgeCents ? 1 : 2;

                allPairs.push({
                    topic,
                    polyTitle: pm.title,
                    kalshiTitle: km.title,
                    jaccard,
                    sharedWords,
                    polyYes, polyNo, kalshiYes, kalshiNo,
                    bestRaw, bestNet, bestStrategy,
                    fees: bestStrategy === 1 ? fees1 : fees2,
                });
            }
        }
    }

    // Sort by best net edge
    allPairs.sort((a, b) => b.bestNet - a.bestNet);

    console.log(`Searched ${TOPICS.length} topics, ${topicCount} had overlap on both exchanges`);
    console.log(`Found ${allPairs.length} candidate pairs\n`);

    // Show all pairs with net edge breakdown
    const positiveEdge = allPairs.filter(p => p.bestNet > 0);
    console.log(`=== ${positiveEdge.length} pairs with POSITIVE net edge ===\n`);
    for (const p of positiveEdge.slice(0, 30)) {
        console.log(`[NET: ${p.bestNet.toFixed(2)}c | RAW: ${p.bestRaw.toFixed(2)}c] (Strategy ${p.bestStrategy})`);
        console.log(`  Poly:   "${p.polyTitle.slice(0, 80)}" — YES:${p.polyYes.toFixed(1)}c NO:${p.polyNo.toFixed(1)}c`);
        console.log(`  Kalshi: "${p.kalshiTitle.slice(0, 80)}" — YES:${p.kalshiYes.toFixed(1)}c NO:${p.kalshiNo.toFixed(1)}c`);
        console.log(`  Shared: [${p.sharedWords.join(', ')}] (jaccard: ${(p.jaccard * 100).toFixed(0)}%)`);
        console.log();
    }

    if (positiveEdge.length === 0) {
        console.log('No positive net edge found. Showing top 20 by raw edge:\n');
        for (const p of allPairs.slice(0, 20)) {
            console.log(`[NET: ${p.bestNet.toFixed(2)}c | RAW: ${p.bestRaw.toFixed(2)}c]`);
            console.log(`  Poly:   "${p.polyTitle.slice(0, 80)}" — YES:${p.polyYes.toFixed(1)}c NO:${p.polyNo.toFixed(1)}c`);
            console.log(`  Kalshi: "${p.kalshiTitle.slice(0, 80)}" — YES:${p.kalshiYes.toFixed(1)}c NO:${p.kalshiNo.toFixed(1)}c`);
            console.log(`  Shared: [${p.sharedWords.join(', ')}] (jaccard: ${(p.jaccard * 100).toFixed(0)}%)`);
            console.log();
        }
    }
}

main().catch(e => { console.error(e); process.exit(1); });
