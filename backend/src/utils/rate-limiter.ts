import rateLimit, {
    Options,
    RateLimitRequestHandler,
} from 'express-rate-limit';
import { config } from '../config';
import { MySQLRateLimitStore } from './mysql-rate-limit-store';

export function createRateLimiter(
    scope: string,
    options: Partial<Options>
): RateLimitRequestHandler {
    const store =
        config.NODE_ENV === 'production'
            ? new MySQLRateLimitStore(scope)
            : undefined;

    return rateLimit({
        ...options,
        standardHeaders: true,
        legacyHeaders: false,
        // Express intentionally ignores X-Forwarded-For in this Lambda setup.
        validate: { xForwardedForHeader: false },
        ...(store ? { store } : {}),
    });
}
