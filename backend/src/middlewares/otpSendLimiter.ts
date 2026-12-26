import { createHmac } from 'crypto';
import { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config';
import { createRateLimiter } from '../utils/rate-limiter';

export type OtpIdentifierType = 'phone' | 'email';

export const OTP_SEND_WINDOW_MS = 15 * 60 * 1000;
export const OTP_SEND_MAX = 5;

export function normalizeOtpIdentifier(
    value: string,
    type: OtpIdentifierType
): string {
    return type === 'phone'
        ? value.replace(/\D/g, '')
        : value.trim().toLowerCase();
}

export function createOtpIdentifierKey(
    scope: string,
    type: OtpIdentifierType,
    value: string
): string {
    const normalized = normalizeOtpIdentifier(value, type);
    const digest = createHmac(
        'sha256',
        config.FORGOT_PASSWORD_RESET_TOKEN_SECRET
    )
        .update(`otp-send:v1:${type}:${normalized}`)
        .digest('hex');

    return `${scope}:${digest}`;
}

export function createOtpSendLimiter(options: {
    scope: string;
    identifierField: string;
    identifierType: OtpIdentifierType;
}) {
    return createRateLimiter(options.scope, {
        windowMs: OTP_SEND_WINDOW_MS,
        max: OTP_SEND_MAX,
        keyGenerator: (req: Request) => {
            const value = req.body?.[options.identifierField];
            if (typeof value !== 'string') {
                return `${options.scope}:ip:${ipKeyGenerator(req.ip ?? '')}`;
            }

            const normalized = normalizeOtpIdentifier(
                value,
                options.identifierType
            );
            if (!normalized) {
                return `${options.scope}:ip:${ipKeyGenerator(req.ip ?? '')}`;
            }

            return createOtpIdentifierKey(
                options.scope,
                options.identifierType,
                value
            );
        },
        message: {
            error: 'too_many_otp_send_requests',
            message_key: 'tooManyAttempts',
        },
    });
}
