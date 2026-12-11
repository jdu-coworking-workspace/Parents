import { createHmac } from 'crypto';
import request from 'supertest';

import { config } from '../src/config';
import createApp from '../src/createApp';
import { MockCognitoClient } from '../src/utils/mock-cognito-client';
import {
    RESET_TOKEN_TTL_SECONDS,
    consumeResetToken,
    issueResetToken,
} from '../src/utils/forgot-password-session-store';

jest.mock('../src/utils/db-client', () => ({
    __esModule: true,
    default: {
        query: jest.fn(),
        execute: jest.fn(),
    },
}));

const DB = require('../src/utils/db-client').default;

const DAY_MS = 24 * 60 * 60 * 1000;
const TTL_MS = RESET_TOKEN_TTL_SECONDS * 1000;

type Row = {
    token_hash: string;
    identifier: string;
    user_type: string;
    expires_at: number;
    used_at: number | null;
};

let rows: Row[] = [];
let currentTime = 1_800_000_000_000;

// In-memory imitation of the PasswordResetToken table.
// Date.now() is used as NOW(), so moving the clock affects both Node and "MySQL".
function installFakeDb() {
    DB.execute.mockImplementation(async (sql: string, params: any) => {
        if (sql.includes('DELETE FROM PasswordResetToken')) {
            const before = rows.length;
            rows = rows.filter(r => !(r.expires_at < currentTime - DAY_MS));
            return { affectedRows: before - rows.length };
        }

        if (sql.includes('INSERT INTO PasswordResetToken')) {
            rows.push({
                token_hash: params.token_hash,
                identifier: params.identifier,
                user_type: params.user_type,
                expires_at: currentTime + params.ttl * 1000,
                used_at: null,
            });
            return { affectedRows: 1 };
        }

        // consume: marks one token as used
        if (sql.includes('token_hash = :token_hash')) {
            const row = rows.find(
                r =>
                    r.token_hash === params.token_hash &&
                    r.identifier === params.identifier &&
                    r.user_type === params.user_type &&
                    r.used_at === null &&
                    r.expires_at > currentTime
            );
            if (!row) return { affectedRows: 0 };
            row.used_at = currentTime;
            return { affectedRows: 1 };
        }

        // revoke: marks all unused tokens of one user as used
        if (sql.includes('UPDATE PasswordResetToken')) {
            let affected = 0;
            for (const r of rows) {
                if (
                    r.user_type === params.user_type &&
                    r.identifier === params.identifier &&
                    r.used_at === null
                ) {
                    r.used_at = currentTime;
                    affected++;
                }
            }
            return { affectedRows: affected };
        }

        throw new Error(`Unexpected SQL in test: ${sql}`);
    });

    DB.query.mockImplementation(async (_sql: string, params: any) => {
        const row = rows.find(r => r.token_hash === params.token_hash);
        return row ? [{ used_at: row.used_at }] : [];
    });
}

function decodePayload(token: string) {
    return JSON.parse(
        Buffer.from(token.split('.')[0], 'base64url').toString('utf8')
    );
}

function forgeToken(payload: object, secret: string): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
        'base64url'
    );
    const signature = createHmac('sha256', secret)
        .update(encoded)
        .digest('base64url');
    return `${encoded}.${signature}`;
}

const PHONE = '+998901234567';
const EMAIL = 'firdavsgaybullayev22@gmail.com';

beforeEach(() => {
    rows = [];
    currentTime = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => currentTime);
    installFakeDb();
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('reset token: one-time use', () => {
    test('valid token is accepted once', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        const result = await consumeResetToken(token, PHONE, 'parent');

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.payload.identifier).toBe(PHONE);
            expect(result.payload.userType).toBe('parent');
        }
    });

    test('same token cannot be used a second time', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        const first = await consumeResetToken(token, PHONE, 'parent');
        const second = await consumeResetToken(token, PHONE, 'parent');

        expect(first.ok).toBe(true);
        expect(second).toEqual({ ok: false, reason: 'used' });
    });

    test('two parallel requests: only one succeeds', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        const results = await Promise.all([
            consumeResetToken(token, PHONE, 'parent'),
            consumeResetToken(token, PHONE, 'parent'),
        ]);

        expect(results.filter(r => r.ok)).toHaveLength(1);
        expect(results.filter(r => !r.ok)).toHaveLength(1);
    });

    test('issuing a new token revokes the previous one', async () => {
        const oldToken = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });
        const newToken = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        expect(await consumeResetToken(oldToken, PHONE, 'parent')).toEqual({
            ok: false,
            reason: 'used',
        });
        expect((await consumeResetToken(newToken, PHONE, 'parent')).ok).toBe(
            true
        );
    });

    test('only a hash is stored in DB, never the token or jti', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });
        const { jti } = decodePayload(token);

        expect(rows).toHaveLength(1);
        expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
        expect(rows[0].token_hash).not.toBe(jti);
        expect(JSON.stringify(rows)).not.toContain(jti);
    });
});

describe('reset token: expiration', () => {
    test('token is valid just before expiry', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        currentTime += TTL_MS - 1000;

        expect((await consumeResetToken(token, PHONE, 'parent')).ok).toBe(true);
    });

    test('expired token is rejected', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        currentTime += TTL_MS + 1000;

        expect(await consumeResetToken(token, PHONE, 'parent')).toEqual({
            ok: false,
            reason: 'expired',
        });
    });

    test('token is rejected when DB says it is expired', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        // Token body still looks valid, but the DB record has expired
        rows[0].expires_at = currentTime - 1;

        expect(await consumeResetToken(token, PHONE, 'parent')).toEqual({
            ok: false,
            reason: 'expired',
        });
    });
});

describe('reset token: signature and ownership', () => {
    test('token with a wrong signature is rejected', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });
        const broken = `${token.split('.')[0]}.${'A'.repeat(43)}`;

        expect(await consumeResetToken(broken, PHONE, 'parent')).toEqual({
            ok: false,
            reason: 'invalid',
        });
    });

    test('token with a tampered payload is rejected', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });
        const [, signature] = token.split('.');
        const payload = decodePayload(token);
        payload.identifier = '+998900000000';
        const tamperedBody = Buffer.from(
            JSON.stringify(payload),
            'utf8'
        ).toString('base64url');

        expect(
            await consumeResetToken(
                `${tamperedBody}.${signature}`,
                '+998900000000',
                'parent'
            )
        ).toEqual({ ok: false, reason: 'invalid' });
    });

    test('token signed with a different secret is rejected', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });
        const forged = forgeToken(
            decodePayload(token),
            'some-other-secret-that-is-long-enough-0123456789'
        );

        expect(await consumeResetToken(forged, PHONE, 'parent')).toEqual({
            ok: false,
            reason: 'invalid',
        });
    });

    test('correctly signed token that was never issued is rejected', async () => {
        const forged = forgeToken(
            {
                jti: 'never-issued',
                identifier: PHONE,
                userType: 'parent',
                exp: currentTime + TTL_MS,
            },
            config.FORGOT_PASSWORD_RESET_TOKEN_SECRET
        );

        expect(await consumeResetToken(forged, PHONE, 'parent')).toEqual({
            ok: false,
            reason: 'invalid',
        });
    });

    test('token of another user is rejected and not burned', async () => {
        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        expect(
            await consumeResetToken(token, '+998900000000', 'parent')
        ).toEqual({ ok: false, reason: 'invalid' });

        // The real owner can still use it
        expect((await consumeResetToken(token, PHONE, 'parent')).ok).toBe(true);
    });

    test('parent token does not work for students and vice versa', async () => {
        const parentToken = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });
        const studentToken = await issueResetToken({
            identifier: EMAIL,
            userType: 'student',
        });

        expect(await consumeResetToken(parentToken, PHONE, 'student')).toEqual({
            ok: false,
            reason: 'invalid',
        });
        expect(await consumeResetToken(studentToken, EMAIL, 'parent')).toEqual({
            ok: false,
            reason: 'invalid',
        });
    });

    test.each([undefined, null, '', 'abc', 'a.b.c', 123, {}])(
        'garbage token %p is rejected',
        async garbage => {
            expect(await consumeResetToken(garbage, PHONE, 'parent')).toEqual({
                ok: false,
                reason: 'invalid',
            });
        }
    );

    test('student verification code is kept inside the token', async () => {
        const token = await issueResetToken({
            identifier: EMAIL,
            userType: 'student',
            verificationCode: '123456',
        });

        const result = await consumeResetToken(token, EMAIL, 'student');

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.payload.verificationCode).toBe('123456');
        }
    });
});

describe('reset token: cleanup', () => {
    test('rows expired more than 1 day ago are removed on issue', async () => {
        rows.push({
            token_hash: 'a'.repeat(64),
            identifier: '+998911111111',
            user_type: 'parent',
            expires_at: currentTime - 2 * DAY_MS,
            used_at: null,
        });
        rows.push({
            token_hash: 'b'.repeat(64),
            identifier: '+998922222222',
            user_type: 'parent',
            expires_at: currentTime - 60 * 1000, // expired 1 minute ago
            used_at: null,
        });

        await issueResetToken({ identifier: PHONE, userType: 'parent' });

        const hashes = rows.map(r => r.token_hash);
        expect(hashes).not.toContain('a'.repeat(64));
        expect(hashes).toContain('b'.repeat(64));
    });

    test('cleanup failure does not block issuing a token', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        // The first DB call in issueResetToken is the cleanup DELETE
        DB.execute.mockRejectedValueOnce(new Error('DB hiccup'));

        const token = await issueResetToken({
            identifier: PHONE,
            userType: 'parent',
        });

        expect((await consumeResetToken(token, PHONE, 'parent')).ok).toBe(true);
    });
});

describe('student forgot-password endpoints (end to end)', () => {
    test('token is single-use and a weak password does not burn it', async () => {
        const app = createApp();

        // Mock Cognito needs a reset code to exist (normally set by "initiate")
        await MockCognitoClient.forgotPassword(EMAIL);

        const verify = await request(app)
            .post('/mobile/student/forgot-password-verify-code')
            .send({ email: EMAIL, verification_code: '123456' });

        expect(verify.status).toBe(200);
        const resetToken = verify.body.reset_token;
        expect(typeof resetToken).toBe('string');

        // Weak password: rejected before the token is consumed
        const weak = await request(app)
            .post('/mobile/student/forgot-password-set-password')
            .send({
                email: EMAIL,
                new_password: 'weak',
                reset_token: resetToken,
            });

        expect(weak.status).toBe(400);
        expect(rows[0].used_at).toBeNull();

        // Strong password: succeeds with the same token
        const ok = await request(app)
            .post('/mobile/student/forgot-password-set-password')
            .send({
                email: EMAIL,
                new_password: 'NewPass#123',
                reset_token: resetToken,
            });

        expect(ok.status).toBe(200);
        expect(rows[0].used_at).not.toBeNull();

        // Replay: the same token is rejected
        const replay = await request(app)
            .post('/mobile/student/forgot-password-set-password')
            .send({
                email: EMAIL,
                new_password: 'AnotherPass#456',
                reset_token: resetToken,
            });

        expect(replay.status).toBe(401);
        expect(replay.body.message_key).toBe('forgotPasswordSessionExpired');
    });
});
