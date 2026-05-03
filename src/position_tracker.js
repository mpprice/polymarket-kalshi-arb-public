/**
 * Position tracker with CSV persistence and trade journal.
 */

import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const POSITIONS_FILE = 'positions.csv';
const JOURNAL_FILE = 'trade_journal.csv';

const POSITIONS_HEADER = 'id,poly_token,kalshi_ticker,outcome,poly_side,kalshi_side,poly_fill_price,kalshi_fill_price,quantity_usd,net_cost_cents,net_edge_cents,status,opened_at,closed_at,resolution,actual_pnl_cents\n';
const JOURNAL_HEADER = 'timestamp,action,pair_id,exchange,side,price_expected,price_actual,slippage_cents,contracts,order_id,notes\n';

export class PositionTracker {
    constructor(dataDir = './data') {
        this.dataDir = dataDir;
        this.positionsPath = join(dataDir, POSITIONS_FILE);
        this.journalPath = join(dataDir, JOURNAL_FILE);
        this.positions = new Map(); // id -> position
        this.nextId = 1;

        if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
        this._initFiles();
        this._loadPositions();
    }

    _initFiles() {
        if (!existsSync(this.positionsPath)) {
            writeFileSync(this.positionsPath, POSITIONS_HEADER);
        }
        if (!existsSync(this.journalPath)) {
            writeFileSync(this.journalPath, JOURNAL_HEADER);
        }
    }

    _loadPositions() {
        try {
            const content = readFileSync(this.positionsPath, 'utf8');
            const lines = content.trim().split('\n').slice(1); // skip header
            for (const line of lines) {
                if (!line.trim()) continue;
                const fields = line.split(',');
                const pos = {
                    id: parseInt(fields[0]),
                    polyToken: fields[1],
                    kalshiTicker: fields[2],
                    outcome: fields[3],
                    polySide: fields[4],
                    kalshiSide: fields[5],
                    polyFillPrice: parseFloat(fields[6]),
                    kalshiFillPrice: parseFloat(fields[7]),
                    quantityUsd: parseFloat(fields[8]),
                    netCostCents: parseFloat(fields[9]),
                    netEdgeCents: parseFloat(fields[10]),
                    status: fields[11],
                    openedAt: fields[12],
                    closedAt: fields[13] || '',
                    resolution: fields[14] || '',
                    actualPnlCents: fields[15] ? parseFloat(fields[15]) : 0,
                };
                this.positions.set(pos.id, pos);
                if (pos.id >= this.nextId) this.nextId = pos.id + 1;
            }
        } catch (e) {
            // Fresh start
        }
    }

    _savePositions() {
        let content = POSITIONS_HEADER;
        for (const pos of this.positions.values()) {
            content += `${pos.id},${pos.polyToken},${pos.kalshiTicker},${pos.outcome},${pos.polySide},${pos.kalshiSide},${pos.polyFillPrice},${pos.kalshiFillPrice},${pos.quantityUsd},${pos.netCostCents},${pos.netEdgeCents},${pos.status},${pos.openedAt},${pos.closedAt},${pos.resolution},${pos.actualPnlCents}\n`;
        }
        writeFileSync(this.positionsPath, content);
    }

    logJournal(action, pairId, exchange, side, priceExpected, priceActual, contracts, orderId, notes = '') {
        const slippage = priceActual - priceExpected;
        const line = `${new Date().toISOString()},${action},${pairId},${exchange},${side},${priceExpected},${priceActual},${slippage.toFixed(2)},${contracts},${orderId},${notes}\n`;
        appendFileSync(this.journalPath, line);
    }

    openPosition({ polyToken, kalshiTicker, outcome, polySide, kalshiSide, polyFillPrice, kalshiFillPrice, quantityUsd, netCostCents, netEdgeCents }) {
        const id = this.nextId++;
        const pos = {
            id,
            polyToken,
            kalshiTicker,
            outcome,
            polySide,
            kalshiSide,
            polyFillPrice,
            kalshiFillPrice,
            quantityUsd,
            netCostCents,
            netEdgeCents,
            status: 'OPEN',
            openedAt: new Date().toISOString(),
            closedAt: '',
            resolution: '',
            actualPnlCents: 0,
        };
        this.positions.set(id, pos);
        this._savePositions();
        return id;
    }

    closePosition(id, resolution = '', actualPnlCents = 0) {
        const pos = this.positions.get(id);
        if (!pos) return false;
        pos.status = 'CLOSED';
        pos.closedAt = new Date().toISOString();
        pos.resolution = resolution;
        pos.actualPnlCents = actualPnlCents;
        this._savePositions();
        return true;
    }

    getOpenPositions() {
        return [...this.positions.values()].filter(p => p.status === 'OPEN');
    }

    getAllPositions() {
        return [...this.positions.values()];
    }

    getPosition(id) {
        return this.positions.get(id) || null;
    }

    // Check if we already have an open position on this pair
    hasOpenPair(polyToken, kalshiTicker) {
        return this.getOpenPositions().some(
            p => p.polyToken === polyToken && p.kalshiTicker === kalshiTicker
        );
    }

    getSummary() {
        const open = this.getOpenPositions();
        const closed = [...this.positions.values()].filter(p => p.status === 'CLOSED');
        const totalPnl = closed.reduce((sum, p) => sum + p.actualPnlCents, 0);
        return {
            openCount: open.length,
            closedCount: closed.length,
            totalRealizedPnlCents: totalPnl,
            openExposureUsd: open.reduce((sum, p) => sum + p.quantityUsd, 0),
        };
    }
}
