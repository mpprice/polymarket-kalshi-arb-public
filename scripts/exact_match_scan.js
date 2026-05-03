#!/usr/bin/env node
/**
 * Exact same-question matching across exchanges.
 * Manually curated market type pairs — no fuzzy matching.
 */
import pmxt from 'pmxtjs';

// Known matching market types
const MARKET_TYPES = [
    {
        name: 'EPL Winner',
        polyPattern: /will (.+?) win the 2025.26 english premier league/i,
        kalshiPattern: /will (.+?) win the english premier league/i,
    },
    {
        name: 'EPL Relegation',
        polyPattern: /will (.+?) be relegated from the english premier league/i,
        kalshiPattern: /will (.+?) be relegated from english premier league/i,
    },
    {
        name: 'Champions League Winner',
        polyPattern: /will (.+?) win the 2024.25 uefa champions league/i,
        kalshiPattern: /will (.+?) win the champions league/i,
    },
    {
        name: 'La Liga Winner',
        polyPattern: /will (.+?) win.+la liga/i,
        kalshiPattern: /will (.+?) win the la liga/i,
    },
    {
        name: 'NBA Champion',
        polyPattern: /will the (.+?) win the 2026 nba finals/i,
        kalshiPattern: /will the (.+?) win the 2026 pro basketball championship/i,
    },
    {
        name: 'NHL Stanley Cup',
        polyPattern: /will the (.+?) win the 2025.26 nhl stanley cup/i,
        kalshiPattern: /will (.+?) win the stanley cup/i,
    },
    {
        name: 'NHL Division',
        polyPattern: /will the (.+?) win the (.+?) division/i,
        kalshiPattern: /nhl (.+?) division winner.+(.+)/i,
    },
];

async function fetchAllKalshi() {
    const markets = [];
    let cursor = null;
    let page = 0;
    while (true) {
        const url = new URL('https://api.elections.kalshi.com/trade-api/v2/markets');
        url.searchParams.set('limit', '1000');
        url.searchParams.set('status', 'open');
        if (cursor) url.searchParams.set('cursor', cursor);
        const resp = await fetch(url.toString());
        if (!resp.ok) break;
        const data = await resp.json();
        if (!data.markets || data.markets.length === 0) break;
        for (const m of data.markets) {
            if (m.ticker?.includes('KXMVE')) continue;
            markets.push({
                ticker: m.ticker,
                title: m.title,
                sub: m.yes_sub_title || '',
                fullTitle: m.title + (m.yes_sub_title && m.yes_sub_title !== '::' ? ' - ' + m.yes_sub_title : ''),
                yesBid: m.yes_bid || 0,
                yesAsk: m.yes_ask || 0,
                volume: m.volume || 0,
                oi: m.open_interest || 0,
            });
        }
        cursor = data.cursor;
        page++;
        if (page % 100 === 0) process.stderr.write(`Kalshi page ${page}...\n`);
        if (!cursor || data.markets.length < 1000) break;
    }
    return markets;
}

function normalize(name) {
    return name.toLowerCase()
        .replace(/^the /, '')
        .replace(/fc$/, '').replace(/^fc /, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function namesMatch(a, b) {
    const na = normalize(a);
    const nb = normalize(b);
    if (na === nb) return true;
    if (na.includes(nb) || nb.includes(na)) return true;
    // Handle abbreviations: "Man City" vs "Manchester City"
    const abbrevs = {
        'man city': 'manchester city', 'man utd': 'manchester united', 'man united': 'manchester united',
        'wolves': 'wolverhampton', 'spurs': 'tottenham',
        'la lakers': 'los angeles lakers', 'la clippers': 'los angeles clippers',
    };
    const ea = abbrevs[na] || na;
    const eb = abbrevs[nb] || nb;
    if (ea === eb || ea.includes(eb) || eb.includes(ea)) return true;
    return false;
}

async function main() {
    console.log('=== EXACT SAME-QUESTION CROSS-EXCHANGE SCAN ===\n');

    // Fetch
    console.log('Fetching Kalshi...');
    const allKalshi = await fetchAllKalshi();
    console.log(`Kalshi: ${allKalshi.length} markets\n`);

    console.log('Fetching Polymarket...');
    const poly = new pmxt.polymarket();
    const allPolyRaw = await poly.fetchMarkets({ limit: 100000 });
    const allPoly = allPolyRaw.map(m => {
        if (!m.outcomes || m.outcomes.length < 2) return null;
        const yes = m.outcomes.find(o => o.label?.toLowerCase() === 'yes' || o.side === 'yes') || m.outcomes[0];
        const no = m.outcomes.find(o => o.label?.toLowerCase() === 'no' || o.side === 'no') || m.outcomes[1];
        return {
            title: m.title,
            yesPrice: Number(((yes.price || 0) * 100).toFixed(2)),
            noPrice: Number(((no.price || 0) * 100).toFixed(2)),
            volume: m.volume || 0,
        };
    }).filter(Boolean);
    console.log(`Polymarket: ${allPoly.length} markets\n`);

    // For each market type, find exact same-question pairs
    const allPairs = [];

    for (const mt of MARKET_TYPES) {
        // Extract team names from Poly
        const polyTeams = [];
        for (const m of allPoly) {
            const match = m.title.match(mt.polyPattern);
            if (match) polyTeams.push({ ...m, team: match[1] });
        }

        // Extract team names from Kalshi
        const kalshiTeams = [];
        for (const m of allKalshi) {
            const match = m.fullTitle.match(mt.kalshiPattern);
            if (match) kalshiTeams.push({ ...m, team: match[1] });
            // Also try matching on sub title
            if (!match && m.sub) {
                const match2 = m.title.match(mt.kalshiPattern);
                if (match2) kalshiTeams.push({ ...m, team: m.sub });
            }
        }

        if (polyTeams.length === 0 || kalshiTeams.length === 0) continue;

        console.log(`\n${'='.repeat(70)}`);
        console.log(`${mt.name}: ${polyTeams.length} Poly x ${kalshiTeams.length} Kalshi`);
        console.log('='.repeat(70));

        // Match by team name
        for (const pm of polyTeams) {
            for (const km of kalshiTeams) {
                if (!namesMatch(pm.team, km.team)) continue;

                // Compute real edge using bid/ask
                const kNoCost = km.yesBid > 0 ? (100 - km.yesBid) : null;
                const s1Raw = kNoCost !== null ? 100 - (pm.yesPrice + kNoCost) : -999;
                const s2Raw = 100 - (km.yesAsk + pm.noPrice);
                const bestRaw = Math.max(s1Raw, s2Raw);

                // Conservative fees: Kalshi tiered + Poly 2c
                const fee = 4;
                const bestNet = bestRaw - fee;

                const tag = bestNet > 0 ? '>>> TRADEABLE <<<' : bestRaw > 0 ? '~ raw edge ~' : '';

                console.log(`\n${tag}`);
                console.log(`  Team: ${pm.team} <-> ${km.team}`);
                console.log(`  P: YES:${pm.yesPrice}c NO:${pm.noPrice}c vol:${pm.volume.toFixed(0)} | "${pm.title.slice(0, 80)}"`);
                console.log(`  K: bid:${km.yesBid}c ask:${km.yesAsk}c spr:${km.yesAsk - km.yesBid}c vol:${km.volume} | "${km.fullTitle.slice(0, 80)}"`);
                console.log(`  Raw: ${bestRaw.toFixed(1)}c | Net (after ~4c fees): ${bestNet.toFixed(1)}c`);

                if (bestRaw === s1Raw && kNoCost !== null) {
                    console.log(`  Strategy: Buy YES Poly @${pm.yesPrice}c + Buy NO Kalshi @${kNoCost}c = ${(pm.yesPrice + kNoCost).toFixed(1)}c`);
                } else {
                    console.log(`  Strategy: Buy YES Kalshi @${km.yesAsk}c + Buy NO Poly @${pm.noPrice}c = ${(km.yesAsk + pm.noPrice).toFixed(1)}c`);
                }

                allPairs.push({
                    type: mt.name, team: pm.team,
                    polyYes: pm.yesPrice, polyNo: pm.noPrice, polyVol: pm.volume,
                    kalshiBid: km.yesBid, kalshiAsk: km.yesAsk, kalshiVol: km.volume,
                    spread: km.yesAsk - km.yesBid,
                    bestRaw, bestNet,
                });
            }
        }
    }

    // Summary
    allPairs.sort((a, b) => b.bestNet - a.bestNet);
    console.log('\n\n' + '='.repeat(70));
    console.log(`SUMMARY: ${allPairs.length} exact same-question pairs`);
    console.log('='.repeat(70));

    const tradeable = allPairs.filter(p => p.bestNet > 0);
    const rawPositive = allPairs.filter(p => p.bestRaw > 0);
    console.log(`With raw edge > 0: ${rawPositive.length}`);
    console.log(`With net edge > 0 (tradeable): ${tradeable.length}`);
    console.log();

    console.log('ALL PAIRS sorted by net edge:');
    for (const p of allPairs) {
        const tag = p.bestNet > 0 ? '***' : p.bestRaw > 0 ? ' + ' : '   ';
        console.log(`${tag} net:${p.bestNet.toFixed(1)}c raw:${p.bestRaw.toFixed(1)}c spr:${p.spread}c | [${p.type}] ${p.team} | P:${p.polyYes}/${p.polyNo} K:${p.kalshiBid}/${p.kalshiAsk} | Pvol:${(p.polyVol/1000).toFixed(0)}k Kvol:${(p.kalshiVol/1000).toFixed(0)}k`);
    }
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
