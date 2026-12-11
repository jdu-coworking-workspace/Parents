import { config, MAX_RECORDS_PER_PAGE } from '../config';

export function getPageSize(value?: unknown): number {
    const defaultPageSize = Math.min(config.PER_PAGE, MAX_RECORDS_PER_PAGE);
    if (typeof value !== 'string' && typeof value !== 'number') {
        return defaultPageSize;
    }

    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return defaultPageSize;
    }

    return Math.min(parsed, MAX_RECORDS_PER_PAGE);
}
