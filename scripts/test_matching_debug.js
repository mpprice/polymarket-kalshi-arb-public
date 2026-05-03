#!/usr/bin/env node
/**
 * Debug matching: show top near-matches to understand why threshold 0.85 produces 0 results.
 */

import pmxt from 'pmxtjs';

const STOPWORDS = new Set(['will', 'the', 'a', 'an', 'be', 'in', 'on', 'at', 'to', 'of', 'by', 'for', 'is', 'it', 'or', 'and', 'this', 'that', 'with']);

function jaccardSimilarity(str1, str2) {
    const set1 = new Set(str1.toLowerCase().split(/\s+/));
    const set2 = new Set(str2.toLowerCase().split(/\s+/));
    const intersection = new Set([...set1].filter(x => set2.has(x)));
    const union = new Set([...set1, ...set2]);
    return intersection.size / union.size;
}

function levenshteinDistance(str1, str2) {
    const m = [];
    for (let i = 0; i <= str2.length; i++) m[i] = [i];
    for (let j = 0; j <= str1.length; j++) m[0][j] = j;
    for (let i = 1; i <= str2.length; i++)
        for (let j = 1; j <= str1.length; j++)
            m[i][j] = str2[i-1] === str1[j-1] ? m[i-1][j-1] : Math.min(m[i-1][j-1]+1, m[i][j-1]+1, m[i-1][j]+1);
    return m[str2.length][str1.length];
}

function combinedSimilarity(str1, str2) {
    const jaccard = jaccardSimilarity(str1, str2);
    const d = levenshteinDistance(str1.toLowerCase(), str2.toLowerCase());
    const ml = Math.max(str1.length, str2.length);
    const lev = ml === 0 ? 1 : 1 - d / ml;
    return jaccard * 0.6 + lev * 0.4;
}

function normalizeTitle(title) {
    return title.toLowerCase().replace(/[?!.,;:'"()\-]/g, ' ').split(/\s+/).filter(w => w.length >= 2 && !STOPWORDS.has(w)).join(' ').trim();
}

function extractKeyTokens(title) {
    return title.toLowerCase().replace(/[?!.,;:'"()\-]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

async function main() {
    const polymarket = new pmxt.polymarket();
    const kalshi = new pmxt.kalshi();

    console.log('Fetching markets...');
    const [polyMarkets, kalshiMarkets] = await Promise.all([
        polymarket.fetchMarkets({ limit: 2000 }),
        kalshi.fetchMarkets({ limit: 2000 })
    ]);

    const polyOutcomes = polyMarkets.filter(m => m.outcomes?.length >= 2).map(m => ({
        title: m.title || m.outcomes[0]?.label || '',
        yesPrice: m.outcomes.find(o => o.label?.toLowerCase().includes('yes'))?.price * 100 || 0,
        noPrice: m.outcomes.find(o => o.label?.toLowerCase().includes('no'))?.price * 100 || 0,
    })).filter(o => o.title && o.yesPrice > 0);

    const kalshiOutcomes = kalshiMarkets.filter(m => m.outcomes?.length >= 2).map(m => ({
        title: m.title || m.outcomes[0]?.label || '',
        yesPrice: m.outcomes.find(o => o.label?.toLowerCase().includes('yes'))?.price * 100 || 0,
        noPrice: m.outcomes.find(o => o.label?.toLowerCase().includes('no'))?.price * 100 || 0,
    })).filter(o => o.title && o.yesPrice > 0);

    console.log(`Poly: ${polyOutcomes.length} | Kalshi: ${kalshiOutcomes.length}`);

    // Build inverted index on Kalshi
    const index = new Map();
    for (let i = 0; i < kalshiOutcomes.length; i++) {
        for (const t of extractKeyTokens(kalshiOutcomes[i].title)) {
            if (!index.has(t)) index.set(t, new Set());
            index.get(t).add(i);
        }
    }

    // Find top near-matches
    const topMatches = [];

    for (const poly of polyOutcomes.slice(0, 500)) {
        const normPoly = normalizeTitle(poly.title);
        const tokens = extractKeyTokens(poly.title);
        const candidateCounts = new Map();
        for (const t of tokens) {
            const idxs = index.get(t);
            if (!idxs) continue;
            for (const idx of idxs) candidateCounts.set(idx, (candidateCounts.get(idx) || 0) + 1);
        }

        for (const [idx, count] of candidateCounts) {
            if (count < 2) continue;
            const normKalshi = normalizeTitle(kalshiOutcomes[idx].title);
            const score = combinedSimilarity(normPoly, normKalshi);
            if (score > 0.50) {
                topMatches.push({
                    polyTitle: poly.title,
                    kalshiTitle: kalshiOutcomes[idx].title,
                    score,
                    polyYes: poly.yesPrice,
                    polyNo: poly.noPrice,
                    kalshiYes: kalshiOutcomes[idx].yesPrice,
                    kalshiNo: kalshiOutcomes[idx].noPrice,
                });
            }
        }
    }

    topMatches.sort((a, b) => b.score - a.score);

    console.log(`\n=== Top ${Math.min(50, topMatches.length)} near-matches (score > 0.50) ===\n`);
    for (const m of topMatches.slice(0, 50)) {
        const rawArb1 = 100 - (m.polyYes + m.kalshiNo);
        const rawArb2 = 100 - (m.kalshiYes + m.polyNo);
        const bestArb = Math.max(rawArb1, rawArb2);
        console.log(`[${(m.score * 100).toFixed(1)}%] "${m.polyTitle.slice(0, 70)}" <-> "${m.kalshiTitle.slice(0, 70)}"`);
        console.log(`  Poly: YES ${m.polyYes.toFixed(1)}c / NO ${m.polyNo.toFixed(1)}c | Kalshi: YES ${m.kalshiYes.toFixed(1)}c / NO ${m.kalshiNo.toFixed(1)}c | Best arb: ${bestArb.toFixed(1)}c`);
    }

    if (topMatches.length === 0) {
        console.log('No matches above 0.50. Showing raw title samples for comparison:\n');
        console.log('=== Polymarket titles ===');
        polyOutcomes.slice(0, 20).forEach(o => console.log(`  "${o.title}"`));
        console.log('\n=== Kalshi titles ===');
        kalshiOutcomes.slice(0, 20).forEach(o => console.log(`  "${o.title}"`));
    }
}

main().catch(e => { console.error(e); process.exit(1); });
