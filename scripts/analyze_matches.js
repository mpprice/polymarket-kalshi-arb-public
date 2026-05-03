#!/usr/bin/env node
import { readFileSync } from 'fs';
import { calcNetEdge } from '../src/fee_model.js';

const pairs = JSON.parse(readFileSync('data/confirmed_pairs.json', 'utf8'));
console.log('Total confirmed pairs:', pairs.length);

// Deduplicate
const uniquePairs = new Map();
for (const p of pairs) {
    const key = `${p.polyMarketId}:::${p.kalshiMarketId}`;
    if (!uniquePairs.has(key)) uniquePairs.set(key, p);
}
console.log('Unique market pairs:', uniquePairs.size);
console.log();

// Group by category
const categories = {};
for (const p of uniquePairs.values()) {
    const t = p.polyTitle.toLowerCase();
    const cat = t.includes('senate') ? 'Senate Primaries' :
                t.includes('oscar') ? 'Oscars' :
                t.includes('nhl') ? 'NHL' :
                t.includes('nba') ? 'NBA' :
                t.includes('world cup') ? 'World Cup' :
                t.includes('premier') ? 'Premier League' :
                t.includes('pope') ? 'Pope' :
                t.includes('trump') ? 'Politics' :
                'Other';
    if (!categories[cat]) categories[cat] = [];
    categories[cat].push(p);
}

for (const [cat, items] of Object.entries(categories)) {
    console.log(`=== ${cat} (${items.length} pairs) ===`);
    for (const p of items.slice(0, 5)) {
        const raw1 = 100 - (p.polyYes + p.kalshiNo);
        const raw2 = 100 - (p.kalshiYes + p.polyNo);
        const bestRaw = Math.max(raw1, raw2);
        console.log(`  P: "${p.polyTitle.slice(0, 80)}"`);
        console.log(`  K: "${p.kalshiTitle.slice(0, 80)}"`);
        console.log(`  Poly YES:${p.polyYes}c NO:${p.polyNo}c | Kalshi YES:${p.kalshiYes}c NO:${p.kalshiNo}c | Raw:${bestRaw.toFixed(1)}c`);
        console.log();
    }
    if (items.length > 5) console.log(`  ... and ${items.length - 5} more\n`);
}

// Find pairs with prices on both sides
const priced = [...uniquePairs.values()].filter(p => p.polyYes > 0 && p.kalshiYes > 0);
console.log(`\nPairs with prices on both sides: ${priced.length}`);

// Find pairs with positive raw edge
const withEdge = priced.map(p => {
    const raw1 = 100 - (p.polyYes + p.kalshiNo);
    const raw2 = 100 - (p.kalshiYes + p.polyNo);
    const bestRaw = Math.max(raw1, raw2);
    const fees1 = calcNetEdge(p.polyYes, p.kalshiNo, raw1);
    const fees2 = calcNetEdge(p.polyNo, p.kalshiYes, raw2);
    const bestNet = Math.max(fees1.netEdgeCents, fees2.netEdgeCents);
    const strategy = fees1.netEdgeCents >= fees2.netEdgeCents
        ? `Buy YES Poly @${p.polyYes}c + Buy NO Kalshi @${p.kalshiNo}c`
        : `Buy YES Kalshi @${p.kalshiYes}c + Buy NO Poly @${p.polyNo}c`;
    return { ...p, bestRaw, bestNet, strategy };
}).sort((a, b) => b.bestRaw - a.bestRaw);

console.log(`\n=== ALL PRICED PAIRS SORTED BY RAW EDGE ===\n`);
for (const p of withEdge) {
    const marker = p.bestNet > 0 ? '*** TRADEABLE ***' : '';
    console.log(`Raw:${p.bestRaw.toFixed(1)}c Net:${p.bestNet.toFixed(1)}c ${marker}`);
    console.log(`  P: "${p.polyTitle.slice(0, 85)}"`);
    console.log(`  K: "${p.kalshiTitle.slice(0, 85)}"`);
    console.log(`  Poly YES:${p.polyYes}c NO:${p.polyNo}c | Kalshi YES:${p.kalshiYes}c NO:${p.kalshiNo}c`);
    if (p.bestNet > 0) console.log(`  Strategy: ${p.strategy}`);
    console.log();
}
