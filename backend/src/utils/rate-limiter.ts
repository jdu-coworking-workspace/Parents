import rateLimit, {
    Options,
    RateLimitRequestHandler,
} from 'express-rate-limit';
import { config } from '../config';
import { DynamoDBRateLimitStore } from './dynamodb-rate-limit-store';

export function createRateLimiter(
    scope: string,
    options: Partial<Options>
): RateLimitRequestHandler {
    const store =
        config.NODE_ENV === 'production'
            ? new DynamoDBRateLimitStore(
                  config.RATE_LIMIT_DYNAMODB_TABLE,
                  scope
              )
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
