/**
 * LLM-assisted market matching using Claude API.
 *
 * Takes candidate pairs (pre-filtered by keyword overlap) and asks Claude
 * whether the two markets resolve to the same underlying YES/NO question.
 *
 * Uses Claude Haiku for cost efficiency (~$0.001 per pair).
 * Supports both API key auth and OAuth token auth.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const MODEL = 'claude-haiku-4-5-20251001';
const API_URL = 'https://api.anthropic.com/v1/messages';

const SYSTEM_PROMPT = `You are a prediction market analyst. Your job is to determine whether two markets from different exchanges are asking the SAME underlying question with the SAME resolution criteria.

Two markets match if and only if:
1. They ask about the same event/outcome
2. They have the same (or very similar) resolution deadline
3. A YES on one exchange means the same thing as YES on the other
4. They would resolve the same way given any outcome

Respond with EXACTLY one of:
- MATCH - markets ask the same question, same deadline, same resolution
- CLOSE - same topic but different deadline, different threshold, or different exact question
- NO_MATCH - different questions entirely

Then on the next line, a brief (1 sentence) explanation.`;

function buildUserPrompt(polyTitle, kalshiTitle) {
    return `Market A (Polymarket): "${polyTitle}"
Market B (Kalshi): "${kalshiTitle}"

Are these the same bet?`;
}

/**
 * Call Claude API with either API key or OAuth token.
 */
async function callClaude(prompt, apiKey, oauthToken) {
    const headers = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
    };

    if (apiKey) {
        headers['x-api-key'] = apiKey;
    } else if (oauthToken) {
        headers['Authorization'] = `Bearer ${oauthToken}`;
    } else {
        throw new Error('No Anthropic API key or OAuth token available');
    }

    const body = {
        model: MODEL,
        max_tokens: 100,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }],
    };

    const response = await fetch(API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Claude API ${response.status}: ${errText}`);
    }

    const data = await response.json();
    return data.content?.[0]?.text || '';
}

/**
 * Parse Claude's response into structured result.
 */
function parseResponse(text) {
    const lines = text.trim().split('\n');
    const verdict = lines[0]?.trim().toUpperCase();
    const reason = lines.slice(1).join(' ').trim();

    if (verdict === 'MATCH') return { match: true, close: false, reason };
    if (verdict === 'CLOSE') return { match: false, close: true, reason };
    return { match: false, close: false, reason };
}

/**
 * LLM-assisted matcher class.
 * Maintains a persistent cache of LLM verdicts to avoid redundant API calls.
 */
export class LLMMatcher {
    constructor(options = {}) {
        this.dataDir = options.dataDir || './data';
        this.cachePath = join(this.dataDir, 'llm_match_cache.json');
        this.apiKey = options.apiKey || process.env.ANTHROPIC_API_KEY || null;
        this.oauthToken = options.oauthToken || null;
        this.cache = new Map();
        this.stats = { cacheHits: 0, apiCalls: 0, matches: 0, close: 0, noMatch: 0, errors: 0 };

        if (!existsSync(this.dataDir)) mkdirSync(this.dataDir, { recursive: true });
        this._loadCache();
    }

    _loadCache() {
        try {
            if (existsSync(this.cachePath)) {
                const data = JSON.parse(readFileSync(this.cachePath, 'utf8'));
                for (const entry of data) {
                    this.cache.set(entry.key, entry);
                }
            }
        } catch (e) {
            this.cache = new Map();
        }
    }

    _saveCache() {
        try {
            const data = [...this.cache.values()];
            writeFileSync(this.cachePath, JSON.stringify(data, null, 2));
        } catch (e) {
            // non-fatal
        }
    }

    _cacheKey(polyTitle, kalshiTitle) {
        // Normalize for cache dedup
        return `${polyTitle.toLowerCase().trim()}|||${kalshiTitle.toLowerCase().trim()}`;
    }

    /**
     * Check if two markets are the same bet using LLM.
     * Returns { match, close, reason } with caching.
     */
    async checkPair(polyTitle, kalshiTitle) {
        const key = this._cacheKey(polyTitle, kalshiTitle);

        // Check cache
        const cached = this.cache.get(key);
        if (cached) {
            this.stats.cacheHits++;
            return { match: cached.match, close: cached.close, reason: cached.reason, fromCache: true };
        }

        // Call Claude
        try {
            const prompt = buildUserPrompt(polyTitle, kalshiTitle);
            const responseText = await callClaude(prompt, this.apiKey, this.oauthToken);
            const result = parseResponse(responseText);

            // Update stats
            this.stats.apiCalls++;
            if (result.match) this.stats.matches++;
            else if (result.close) this.stats.close++;
            else this.stats.noMatch++;

            // Cache result
            const entry = {
                key,
                polyTitle,
                kalshiTitle,
                match: result.match,
                close: result.close,
                reason: result.reason,
                checkedAt: new Date().toISOString(),
            };
            this.cache.set(key, entry);
            this._saveCache();

            return { ...result, fromCache: false };
        } catch (error) {
            this.stats.errors++;
            console.error(`[LLM MATCHER] Error: ${error.message}`);
            return { match: false, close: false, reason: `Error: ${error.message}`, fromCache: false };
        }
    }

    /**
     * Batch-check multiple candidate pairs. Runs sequentially to respect rate limits.
     * Returns array of { polyTitle, kalshiTitle, match, close, reason }.
     */
    async checkPairs(pairs, { onProgress } = {}) {
        const results = [];
        for (let i = 0; i < pairs.length; i++) {
            const { polyTitle, kalshiTitle } = pairs[i];
            const result = await this.checkPair(polyTitle, kalshiTitle);
            results.push({ polyTitle, kalshiTitle, ...result });

            if (onProgress) onProgress(i + 1, pairs.length, result);

            // Small delay between API calls to respect rate limits
            if (!result.fromCache) {
                await new Promise(r => setTimeout(r, 200));
            }
        }
        return results;
    }

    getStats() {
        return { ...this.stats, cacheSize: this.cache.size };
    }

    getMatches() {
        return [...this.cache.values()].filter(e => e.match);
    }

    getCloseMatches() {
        return [...this.cache.values()].filter(e => e.close);
    }
}

/**
 * Load OAuth token from Claude credentials file.
 */
export function loadOAuthToken() {
    try {
        const credPath = join(process.env.HOME || process.env.USERPROFILE, '.claude', '.credentials.json');
        if (existsSync(credPath)) {
            const creds = JSON.parse(readFileSync(credPath, 'utf8'));
            const token = creds?.claudeAiOauth?.accessToken;
            if (token && creds.claudeAiOauth.expiresAt > Date.now()) {
                return token;
            }
        }
    } catch (e) {
        // non-fatal
    }
    return null;
}
