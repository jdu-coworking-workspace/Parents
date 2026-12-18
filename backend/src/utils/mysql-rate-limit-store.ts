import { createHash } from 'crypto';
import { ClientRateLimitInfo, Options, Store } from 'express-rate-limit';
import dbClient from './db-client';

interface RateLimitCounterRow {
    total_hits: number | string;
    reset_time_ms: number | string;
}

export interface RateLimitDatabase {
    query(sql: string, params?: Array<string | number>): Promise<unknown>;
}

const defaultDatabase: RateLimitDatabase = {
    query: (sql, params) => dbClient.query(sql, params),
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function getCounterRow(result: unknown): RateLimitCounterRow | undefined {
    if (!Array.isArray(result)) {
        throw new Error('Rate-limit database returned an invalid result.');
    }

    const row = result[0];
    if (row === undefined) return undefined;
    if (
        !isRecord(row) ||
        !('total_hits' in row) ||
        !('reset_time_ms' in row) ||
        (typeof row.total_hits !== 'number' &&
            typeof row.total_hits !== 'string') ||
        (typeof row.reset_time_ms !== 'number' &&
            typeof row.reset_time_ms !== 'string')
    ) {
        throw new Error('Rate-limit database returned an invalid counter.');
    }

    return {
        total_hits: row.total_hits,
        reset_time_ms: row.reset_time_ms,
    };
}

function toCounterInfo(
    row: RateLimitCounterRow | undefined
): ClientRateLimitInfo {
    if (!row) {
        throw new Error(
            'Rate-limit database returned no counter after increment.'
        );
    }

    const totalHits = Number(row.total_hits);
    const resetTimeMs = Number(row.reset_time_ms);
    if (
        !Number.isSafeInteger(totalHits) ||
        totalHits < 0 ||
        !Number.isFinite(resetTimeMs)
    ) {
        throw new Error(
            'Rate-limit database returned an invalid counter value.'
        );
    }

    return { totalHits, resetTime: new Date(resetTimeMs) };
}

export class MySQLRateLimitStore implements Store {
    public localKeys = false;
    private windowMs = 15 * 60 * 1000;
    private incrementsSinceCleanup = 0;

    constructor(
        private readonly scope: string,
        private readonly database: RateLimitDatabase = defaultDatabase
    ) {}

    init(options: Options): void {
        this.windowMs = options.windowMs;
    }

    async get(key: string): Promise<ClientRateLimitInfo | undefined> {
        const now = Date.now();
        const result = await this.database.query(
            'SELECT total_hits, reset_time_ms FROM `ApiRateLimitCounter` WHERE id = ? AND reset_time_ms > ? LIMIT 1',
            [this.getStorageKey(key), now]
        );
        const row = getCounterRow(result);
        return row ? toCounterInfo(row) : undefined;
    }

    async increment(key: string): Promise<ClientRateLimitInfo> {
        const now = Date.now();
        const resetTimeMs = now + this.windowMs;
        const storageKey = this.getStorageKey(key);

        await this.database.query(
            `INSERT INTO \`ApiRateLimitCounter\` (id, total_hits, reset_time_ms)
             VALUES (?, 1, ?)
             ON DUPLICATE KEY UPDATE
                 total_hits = IF(reset_time_ms <= ?, 1, total_hits + 1),
                 reset_time_ms = IF(reset_time_ms <= ?, VALUES(reset_time_ms), reset_time_ms)`,
            [storageKey, resetTimeMs, now, now]
        );

        this.incrementsSinceCleanup += 1;
        if (this.incrementsSinceCleanup >= 1000) {
            this.incrementsSinceCleanup = 0;
            await this.database.query(
                'DELETE FROM `ApiRateLimitCounter` WHERE reset_time_ms <= ? LIMIT 1000',
                [Date.now()]
            );
        }

        const result = await this.database.query(
            'SELECT total_hits, reset_time_ms FROM `ApiRateLimitCounter` WHERE id = ? LIMIT 1',
            [storageKey]
        );
        return toCounterInfo(getCounterRow(result));
    }

    async decrement(key: string): Promise<void> {
        await this.database.query(
            `UPDATE \`ApiRateLimitCounter\`
             SET total_hits = GREATEST(total_hits - 1, 0)
             WHERE id = ? AND total_hits > 0 AND reset_time_ms > ?`,
            [this.getStorageKey(key), Date.now()]
        );
    }

    async resetKey(key: string): Promise<void> {
        await this.database.query(
            'DELETE FROM `ApiRateLimitCounter` WHERE id = ?',
            [this.getStorageKey(key)]
        );
    }

    private getStorageKey(key: string): string {
        const hashedKey = createHash('sha256').update(key).digest('hex');
        return `${this.scope}#${hashedKey}`;
    }
}
