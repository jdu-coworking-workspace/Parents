import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

import { config } from '../config';
import DB from './db-client';

// One-time password reset tokens.
// - Signed with a dedicated secret (FORGOT_PASSWORD_RESET_TOKEN_SECRET)
// - Each token has a unique id (jti); only its SHA-256 hash is stored in DB
// - A token can be consumed only once (atomic UPDATE on used_at)
// - Expired, used, revoked or tampered tokens are rejected

export type ResetTokenUserType = 'parent' | 'student';

export const RESET_TOKEN_TTL_SECONDS = 10 * 60; // 10 minutes

export type ResetTokenPayload = {
    jti: string;
    identifier: string;
    userType: ResetTokenUserType;
    verificationCode?: string;
    exp: number; // unix time in ms
};

export type ResetTokenRejectReason = 'invalid' | 'expired' | 'used';

export type ConsumeResetTokenResult =
    | { ok: true; payload: ResetTokenPayload }
    | { ok: false; reason: ResetTokenRejectReason };

const USER_TYPES: ResetTokenUserType[] = ['parent', 'student'];

function sign(encodedPayload: string): string {
    return createHmac('sha256', config.FORGOT_PASSWORD_RESET_TOKEN_SECRET)
        .update(encodedPayload)
        .digest('base64url');
}

function signaturesMatch(expected: string, actual: string): boolean {
    const expectedBuffer = Buffer.from(expected, 'base64url');
    const actualBuffer = Buffer.from(actual, 'base64url');

    return (
        expectedBuffer.length === actualBuffer.length &&
        timingSafeEqual(expectedBuffer, actualBuffer)
    );
}

function hashJti(jti: string): string {
    return createHash('sha256').update(jti).digest('hex');
}

function createToken(payload: ResetTokenPayload): string {
    const encodedPayload = Buffer.from(
        JSON.stringify(payload),
        'utf8'
    ).toString('base64url');
    return `${encodedPayload}.${sign(encodedPayload)}`;
}

function parseToken(token: unknown): ResetTokenPayload | null {
    if (typeof token !== 'string' || token.length === 0) {
        return null;
    }

    const [encodedPayload, signature, ...extra] = token.split('.');

    if (!encodedPayload || !signature || extra.length > 0) {
        return null;
    }

    if (!signaturesMatch(sign(encodedPayload), signature)) {
        return null;
    }

    try {
        const payload = JSON.parse(
            Buffer.from(encodedPayload, 'base64url').toString('utf8')
        ) as ResetTokenPayload;

        if (
            !payload ||
            typeof payload.jti !== 'string' ||
            payload.jti.length === 0 ||
            typeof payload.identifier !== 'string' ||
            !USER_TYPES.includes(payload.userType) ||
            typeof payload.exp !== 'number' ||
            (payload.verificationCode !== undefined &&
                typeof payload.verificationCode !== 'string')
        ) {
            return null;
        }

        return payload;
    } catch {
        return null;
    }
}

/**
 * Issues a new one-time reset token and stores its hash in DB.
 * Any previous unused tokens of the same user are revoked.
 */
export async function issueResetToken(params: {
    identifier: string;
    userType: ResetTokenUserType;
    verificationCode?: string;
}): Promise<string> {
    const { identifier, userType, verificationCode } = params;
    const jti = randomBytes(32).toString('base64url');

    // Cleanup: remove rows that expired more than 1 day ago.
    // Best effort: a cleanup failure must never block issuing a token.
    try {
        await deleteExpiredResetTokens();
    } catch (e: any) {
        console.warn('Reset token cleanup failed:', e?.message);
    }

    // Revoke older unused tokens: only the latest token stays valid
    await DB.execute(
        `UPDATE PasswordResetToken
         SET used_at = NOW()
         WHERE user_type = :user_type
           AND identifier = :identifier
           AND used_at IS NULL`,
        { user_type: userType, identifier }
    );

    // Expiry is calculated by MySQL to avoid Node/MySQL timezone mismatch
    await DB.execute(
        `INSERT INTO PasswordResetToken
            (token_hash, identifier, user_type, expires_at)
         VALUES
            (:token_hash, :identifier, :user_type,
             DATE_ADD(NOW(), INTERVAL :ttl SECOND))`,
        {
            token_hash: hashJti(jti),
            identifier,
            user_type: userType,
            ttl: RESET_TOKEN_TTL_SECONDS,
        }
    );

    return createToken({
        jti,
        identifier,
        userType,
        verificationCode,
        exp: Date.now() + RESET_TOKEN_TTL_SECONDS * 1000,
    });
}

/**
 * Verifies the token and marks it as used in a single atomic step.
 * Returns ok:true only once per token, even under parallel requests.
 */
export async function consumeResetToken(
    token: unknown,
    identifier: string,
    userType: ResetTokenUserType
): Promise<ConsumeResetTokenResult> {
    const payload = parseToken(token);

    if (
        !payload ||
        payload.identifier !== identifier ||
        payload.userType !== userType
    ) {
        return { ok: false, reason: 'invalid' };
    }

    if (payload.exp <= Date.now()) {
        return { ok: false, reason: 'expired' };
    }

    const tokenHash = hashJti(payload.jti);

    const result = await DB.execute(
        `UPDATE PasswordResetToken
         SET used_at = NOW()
         WHERE token_hash = :token_hash
           AND identifier = :identifier
           AND user_type = :user_type
           AND used_at IS NULL
           AND expires_at > NOW()`,
        { token_hash: tokenHash, identifier, user_type: userType }
    );

    if (result.affectedRows === 1) {
        return { ok: true, payload };
    }

    // Find out why it was rejected (for logging only)
    const rows = await DB.query(
        `SELECT used_at FROM PasswordResetToken
         WHERE token_hash = :token_hash
         LIMIT 1`,
        { token_hash: tokenHash }
    );

    if (!rows || rows.length === 0) {
        return { ok: false, reason: 'invalid' };
    }

    return { ok: false, reason: rows[0].used_at ? 'used' : 'expired' };
}

/**
 * Removes old rows. Kept for 1 day after expiry for audit/debugging.
 */
export async function deleteExpiredResetTokens(): Promise<number> {
    const result = await DB.execute(
        `DELETE FROM PasswordResetToken
         WHERE expires_at < DATE_SUB(NOW(), INTERVAL 1 DAY)`
    );
    return result.affectedRows;
}
