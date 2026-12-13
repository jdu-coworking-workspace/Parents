import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { ExtendedRequest } from './auth';

/**
 * Rate limiter for admin-panel endpoints that send temporary passwords
 * (each call triggers a real SMS/email via Cognito).
 *
 * Must be mounted AFTER verifyToken: the counter is keyed by the
 * authenticated admin, not by IP, so spoofing X-Forwarded-For does not
 * create fresh buckets. Falls back to the client IP if no user is set.
 */
export const createPasswordResendLimiter = (options: {
    windowMs: number;
    max: number;
    scope: string;
}) =>
    rateLimit({
        windowMs: options.windowMs,
        limit: options.max,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: (req: ExtendedRequest) => {
            const user = req.user;
            if (user?.id !== undefined && user?.id !== null) {
                return `${options.scope}:admin:${user.id}`;
            }
            return `${options.scope}:ip:${ipKeyGenerator(req.ip ?? '')}`;
        },
        message: {
            error: 'too_many_password_resend_requests',
        },
    });

export const PASSWORD_RESEND_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const PASSWORD_RESEND_MAX = 10; // single resends per admin per window
export const BULK_PASSWORD_RESEND_MAX = 3; // bulk requests per admin per window
export const BULK_PASSWORD_RESEND_MAX_IDS = 100; // parent IDs per bulk request
