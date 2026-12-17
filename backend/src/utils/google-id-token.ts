import { createRemoteJWKSet, jwtVerify, JWTPayload } from 'jose';
import { timingSafeEqual } from 'crypto';
import { config } from '../config';

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJwks(issuer: string) {
    let jwks = jwksCache.get(issuer);
    if (!jwks) {
        jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
        jwksCache.set(issuer, jwks);
    }
    return jwks;
}

function safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export interface VerifiedGoogleIdentity {
    sub: string;
    email: string;
}

export async function verifyGoogleIdToken(
    idToken: string,
    opts: { poolId: string; clientId: string; expectedNonce: string }
): Promise<VerifiedGoogleIdentity> {
    const issuer = `https://cognito-idp.${config.SERVICE_REGION}.amazonaws.com/${opts.poolId}`;

    // 1. Imzo, issuer, audience va muddat (exp) tekshiruvi
    let payload: JWTPayload;
    try {
        ({ payload } = await jwtVerify(idToken, getJwks(issuer), {
            issuer,
            audience: opts.clientId,
        }));
    } catch {
        throw { status: 401, message: 'invalid_id_token' };
    }

    // 2. Bu aynan id_token ekanligi
    if (payload.token_use !== 'id') {
        throw { status: 401, message: 'invalid_token_use' };
    }

    // 3. nonce mos kelishi
    if (
        typeof payload.nonce !== 'string' ||
        !safeEqual(payload.nonce, opts.expectedNonce)
    ) {
        throw { status: 401, message: 'nonce_mismatch' };
    }

    // 4. Login aynan Google orqali bo'lganligi
    const identities = (payload as any).identities;
    const viaGoogle =
        Array.isArray(identities) &&
        identities.some((i: any) => i?.providerName === 'Google');
    if (!viaGoogle) {
        throw { status: 401, message: 'not_google_identity' };
    }

    // 5. email_verified (Cognito uni boolean yoki "true" string qilib berishi mumkin)
    const ev = (payload as any).email_verified;
    if (ev !== true && ev !== 'true') {
        throw { status: 401, message: 'email_not_verified' };
    }

    // 6. sub va email mavjudligi
    if (
        typeof payload.sub !== 'string' ||
        typeof (payload as any).email !== 'string'
    ) {
        throw { status: 401, message: 'invalid_id_token_claims' };
    }

    return {
        sub: payload.sub,
        email: ((payload as any).email as string).trim().toLowerCase(),
    };
}

export function isEmailVerifiedClaim(value: unknown): boolean {
    return value === true || value === 'true';
}
