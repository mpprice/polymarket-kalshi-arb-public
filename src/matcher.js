import { readFileSync, writeFileSync, existsSync } from 'fs';

// Stopwords to ignore during matching
const STOPWORDS = new Set(['will', 'the', 'a', 'an', 'be', 'in', 'on', 'at', 'to', 'of', 'by', 'for', 'is', 'it', 'or', 'and', 'this', 'that', 'with']);

function jaccardSimilarity(str1, str2) {
    const set1 = new Set(str1.toLowerCase().split(/\s+/));
    const set2 = new Set(str2.toLowerCase().split(/\s+/));
    const intersection = new Set([...set1].filter(x => set2.has(x)));
    const union = new Set([...set1, ...set2]);
    return intersection.size / union.size;
}

function levenshteinDistance(str1, str2) {
    const matrix = [];
    for (let i = 0; i <= str2.length; i++) matrix[i] = [i];
    for (let j = 0; j <= str1.length; j++) matrix[0][j] = j;

    for (let i = 1; i <= str2.length; i++) {
        for (let j = 1; j <= str1.length; j++) {
            if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
                matrix[i][j] = matrix[i - 1][j - 1];
            } else {
                matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
            }
        }
    }
    return matrix[str2.length][str1.length];
}

function combinedSimilarity(str1, str2) {
    const jaccard = jaccardSimilarity(str1, str2);
    const distance = levenshteinDistance(str1.toLowerCase(), str2.toLowerCase());
    const maxLength = Math.max(str1.length, str2.length);
    const levenshtein = maxLength === 0 ? 1 : 1 - distance / maxLength;
    return jaccard * 0.6 + levenshtein * 0.4;
}

/**
 * Normalize title: lowercase, strip stopwords, collapse whitespace.
 */
function normalizeTitle(title) {
    return title
        .toLowerCase()
        .replace(/[?!.,;:'"()]/g, '')
        .split(/\s+/)
        .filter(w => !STOPWORDS.has(w))
        .join(' ')
        .trim();
}

/**
 * Extract significant keyword tokens from a title for inverted index.
 * Returns tokens that are likely to uniquely identify a market.
 */
function extractKeyTokens(title) {
    return title
        .toLowerCase()
        .replace(/[?!.,;:'"()\-]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

// Cache for confirmed market pairs
let matchCache = new Map();
let cachePath = './data/matched_markets.json';

export function loadMatchCache(path) {
    cachePath = path || cachePath;
    try {
        if (existsSync(cachePath)) {
            const data = JSON.parse(readFileSync(cachePath, 'utf8'));
            matchCache = new Map(data.map(m => [`${m.polyId}:${m.kalshiId}`, m]));
        }
    } catch (e) {
        matchCache = new Map();
    }
}

export function saveMatchCache() {
    try {
        const data = [...matchCache.values()];
        writeFileSync(cachePath, JSON.stringify(data, null, 2));
    } catch (e) {
        // non-fatal
    }
}

export function getCachedMatch(polyId, kalshiId) {
    return matchCache.get(`${polyId}:${kalshiId}`);
}

export function cacheMatch(polyOutcome, kalshiOutcome, similarity) {
    const key = `${polyOutcome.marketId}:${kalshiOutcome.marketId}`;
    matchCache.set(key, {
        polyId: polyOutcome.marketId,
        kalshiId: kalshiOutcome.marketId,
        polyTitle: polyOutcome.title,
        kalshiTitle: kalshiOutcome.title,
        similarity,
        confirmedAt: new Date().toISOString(),
        confirmed: similarity >= 0.90,
    });
}

/**
 * Build an inverted index: token -> [indices into kalshiOutcomes].
 * This allows O(1) lookup of candidate matches instead of scanning all Kalshi markets.
 */
function buildInvertedIndex(outcomes) {
    const index = new Map(); // token -> Set<index>
    for (let i = 0; i < outcomes.length; i++) {
        const tokens = extractKeyTokens(outcomes[i].title);
        for (const token of tokens) {
            if (!index.has(token)) index.set(token, new Set());
            index.get(token).add(i);
        }
    }
    return index;
}

/**
 * Find candidate Kalshi indices that share at least `minSharedTokens` tokens with the Poly title.
 * This reduces the search space from O(N) to O(k) where k << N.
 */
function findCandidates(polyTitle, invertedIndex, minSharedTokens = 2) {
    const tokens = extractKeyTokens(polyTitle);
    const candidateCounts = new Map(); // kalshiIndex -> count of shared tokens

    for (const token of tokens) {
        const indices = invertedIndex.get(token);
        if (!indices) continue;
        for (const idx of indices) {
            candidateCounts.set(idx, (candidateCounts.get(idx) || 0) + 1);
        }
    }

    // Return indices that share at least minSharedTokens
    const candidates = [];
    for (const [idx, count] of candidateCounts) {
        if (count >= minSharedTokens) candidates.push(idx);
    }
    return candidates;
}

export function matchOutcomes(polymarketOutcomes, kalshiOutcomes, threshold = 0.85) {
    const matches = [];
    const usedKalshiIndices = new Set();
    const uncertainMatches = [];

    // Build inverted index for fast candidate lookup
    const invertedIndex = buildInvertedIndex(kalshiOutcomes);
    let cacheHits = 0;
    let comparisons = 0;

    for (const polyOutcome of polymarketOutcomes) {
        let bestMatch = null;
        let bestScore = 0;
        let bestIndex = -1;

        // Check cache first
        for (let i = 0; i < kalshiOutcomes.length; i++) {
            if (usedKalshiIndices.has(i)) continue;
            const cached = getCachedMatch(polyOutcome.marketId, kalshiOutcomes[i].marketId);
            if (cached && cached.confirmed) {
                bestMatch = kalshiOutcomes[i];
                bestScore = cached.similarity;
                bestIndex = i;
                cacheHits++;
                break;
            }
        }

        // If no cache hit, use inverted index to find candidates, then fuzzy match
        if (!bestMatch) {
            const normPolyTitle = normalizeTitle(polyOutcome.title);
            const candidates = findCandidates(polyOutcome.title, invertedIndex, 2);

            for (const i of candidates) {
                if (usedKalshiIndices.has(i)) continue;
                comparisons++;
                const normKalshiTitle = normalizeTitle(kalshiOutcomes[i].title);
                const score = combinedSimilarity(normPolyTitle, normKalshiTitle);
                if (score > bestScore && score >= threshold) {
                    bestScore = score;
                    bestMatch = kalshiOutcomes[i];
                    bestIndex = i;
                }
            }
        }

        if (bestMatch) {
            cacheMatch(polyOutcome, bestMatch, bestScore);
            matches.push({ polymarket: polyOutcome, kalshi: bestMatch, similarity: bestScore });
            usedKalshiIndices.add(bestIndex);

            if (bestScore < 0.90) {
                uncertainMatches.push({
                    polyTitle: polyOutcome.title,
                    kalshiTitle: bestMatch.title,
                    similarity: bestScore,
                });
            }
        }
    }

    // Save cache after full scan
    saveMatchCache();

    console.log(`[MATCHER] ${comparisons} comparisons (vs ${polymarketOutcomes.length * kalshiOutcomes.length} brute force) | ${cacheHits} cache hits | ${matches.length} matches`);

    if (uncertainMatches.length > 0) {
        console.log(`[MATCHER] ${uncertainMatches.length} uncertain match(es) need review:`);
        for (const um of uncertainMatches) {
            console.log(`  ? "${um.polyTitle}" <-> "${um.kalshiTitle}" (${(um.similarity * 100).toFixed(1)}%)`);
        }
    }

    return matches;
}
