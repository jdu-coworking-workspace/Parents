import { createHash, randomBytes } from 'crypto';
import DB from './db-client';

export type OAuthClientType = 'admin' | 'student';

const rand = (bytes: number) => randomBytes(bytes).toString('base64url');
export const sha256 = (v: string) =>
    createHash('sha256').update(v).digest('base64url');

// ---------- state / nonce / PKCE ----------

export async function createOAuthAttempt(
    clientType: OAuthClientType,
    frontendBase: string | null = null
) {
    const state = rand(32);
    const nonce = rand(32);
    const codeVerifier = rand(64);

    await DB.execute('DELETE FROM OAuthAttempt WHERE expires_at < NOW()', {});
    await DB.execute(
        `INSERT INTO OAuthAttempt
            (state, client_type, code_verifier, nonce, frontend_base, expires_at)
         VALUES
            (:state, :client_type, :code_verifier, :nonce, :frontend_base,
             DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
        {
            state,
            client_type: clientType,
            code_verifier: codeVerifier,
            nonce,
            frontend_base: frontendBase,
        }
    );

    return { state, nonce, codeChallenge: sha256(codeVerifier) };
}

// Bir martalik: o'qiladi va darhol o'chiradi
export async function consumeOAuthAttempt(
    state: string,
    clientType: OAuthClientType
): Promise<{
    codeVerifier: string;
    nonce: string;
    frontendBase: string | null;
} | null> {
    const rows = await DB.query(
        `SELECT code_verifier, nonce, frontend_base
         FROM OAuthAttempt
         WHERE state = :state AND client_type = :client_type
           AND expires_at > NOW()`,
        { state, client_type: clientType }
    );
    await DB.execute('DELETE FROM OAuthAttempt WHERE state = :state', {
        state,
    });

    if (rows.length === 0) return null;
    return {
        codeVerifier: rows[0].code_verifier,
        nonce: rows[0].nonce,
        frontendBase: rows[0].frontend_base,
    };
}

// ---------- URLga token o'rniga bir martalik kod ----------

export async function createLoginCode(
    clientType: OAuthClientType,
    payload: object
): Promise<string> {
    const code = rand(32);
    await DB.execute('DELETE FROM OAuthLoginCode WHERE expires_at < NOW()', {});
    await DB.execute(
        `INSERT INTO OAuthLoginCode (code_hash, client_type, payload, expires_at)
         VALUES (:code_hash, :client_type, :payload,
                 DATE_ADD(NOW(), INTERVAL 60 SECOND))`,
        {
            code_hash: sha256(code),
            client_type: clientType,
            payload: JSON.stringify(payload),
        }
    );
    return code;
}

export async function consumeLoginCode<T = any>(
    code: string,
    clientType: OAuthClientType
): Promise<T | null> {
    const codeHash = sha256(code);
    const rows = await DB.query(
        `SELECT payload FROM OAuthLoginCode
         WHERE code_hash = :code_hash AND client_type = :client_type
           AND expires_at > NOW()`,
        { code_hash: codeHash, client_type: clientType }
    );
    await DB.execute(
        'DELETE FROM OAuthLoginCode WHERE code_hash = :code_hash',
        {
            code_hash: codeHash,
        }
    );

    if (rows.length === 0) return null;
    return JSON.parse(rows[0].payload) as T;
}
