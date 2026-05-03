#!/usr/bin/env node
import pmxt from 'pmxtjs';

const kal = new pmxt.kalshi();
const markets = await kal.fetchMarkets({ limit: 2000 });

// Count label types
let colonLabels = 0;
let yesNoLabels = 0;
let namedLabels = 0;

for (const m of markets) {
    const l = m.outcomes?.[0]?.label || '';
    if (l.includes('::')) colonLabels++;
    else if (['yes', 'no'].includes(l.toLowerCase().trim())) yesNoLabels++;
    else namedLabels++;
}

console.log(`Total: ${markets.length}`);
console.log(`:: labels: ${colonLabels}`);
console.log(`yes/no labels: ${yesNoLabels}`);
console.log(`Named labels: ${namedLabels}`);
console.log();

// Show :: examples with IDs to understand the pattern
const colonExamples = markets.filter(m => m.outcomes?.[0]?.label?.includes('::'));
console.log('=== :: Label Examples ===');
for (const m of colonExamples.slice(0, 10)) {
    console.log(`Title: ${m.title}`);
    console.log(`Label: "${m.outcomes[0].label}" | ID: ${m.id}`);
    console.log(`All outcomes: ${m.outcomes.map(o => `"${o.label}" @${o.price}`).join(', ')}`);
    console.log();
}

// The :: might be "Name:: Movie" format (Oscar style)
const oscarColons = colonExamples.filter(m => m.title.toLowerCase().includes('oscar'));
console.log(`=== Oscar :: examples (${oscarColons.length}) ===`);
for (const m of oscarColons.slice(0, 5)) {
    console.log(`Title: ${m.title}`);
    console.log(`Label: "${m.outcomes[0].label}"`);
    console.log();
}

// Named label examples (potential matches)
const named = markets.filter(m => {
    const l = (m.outcomes?.[0]?.label || '').toLowerCase();
    return l.length > 2 && !['yes', 'no'].includes(l) && !l.startsWith('not ') && !l.includes('::');
});
console.log(`=== Named Label Examples (${named.length}) ===`);
for (const m of named.slice(0, 15)) {
    console.log(`Title: ${m.title}`);
    console.log(`Label: "${m.outcomes[0].label}" @${m.outcomes[0].price} | ID: ${m.id}`);
    console.log();
}

// Check which Kalshi categories have the most markets
const catCounts = {};
for (const m of markets) {
    const cat = m.category || 'unknown';
    catCounts[cat] = (catCounts[cat] || 0) + 1;
}
console.log('=== Kalshi Categories ===');
const sorted = Object.entries(catCounts).sort((a, b) => b[1] - a[1]);
for (const [cat, count] of sorted.slice(0, 20)) {
    console.log(`  ${cat}: ${count}`);
}
