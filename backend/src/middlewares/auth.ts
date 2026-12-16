import { NextFunction, Request, Response } from 'express';
import { Admin } from '../utils/cognito-client';
import { MockCognitoClient } from '../utils/mock-cognito-client';
import { isEmailVerifiedClaim } from '../utils/google-id-token';
import DB from '../utils/db-client';
import { config } from '../config';

const bearerRegex = /^Bearer .+$/;

export interface ExtendedRequest extends Request {
    [k: string]: any;
}

type AuthUserData = {
    email: string;
    sub_id: string;
    phone_number: string;
    username?: string;
    email_verified?: boolean | string;
};

export const verifyToken = async (
    req: ExtendedRequest,
    res: Response,
    next: NextFunction
) => {
    const authHeader = req.headers['authorization'];

    if (!authHeader || !bearerRegex.test(authHeader)) {
        return res
            .status(401)
            .json({
                error: 'Access token is missing or invalid.',
            })
            .end();
    }

    const token = authHeader.split(' ')[1];
    const cognitoClient = config.USE_MOCK_COGNITO ? MockCognitoClient : Admin;

    try {
        let userData: AuthUserData;
        let federated = false;
        try {
            userData = await cognitoClient.accessToken(token);
            federated = String(userData.username ?? '').startsWith('Google_');
        } catch (err: any) {
            // Fallback for OAuth access tokens from Cognito Hosted UI (Google): use userInfo endpoint
            if (err?.status === 401) {
                const resp = await fetch(
                    `${config.COGNITO_DOMAIN}/oauth2/userInfo`,
                    {
                        method: 'GET',
                        headers: {
                            Authorization: `Bearer ${token}`,
                        },
                    }
                );
                if (!resp.ok) {
                    throw err;
                }
                const data = await resp.json();
                userData = {
                    email: data.email ?? '',
                    sub_id: data.sub ?? '',
                    phone_number: data.phone_number ?? '',
                    email_verified: data.email_verified,
                };
                federated = true;
            } else {
                throw err;
            }
        }

        // Google orqali kirganlar uchun: faqat tasdiqlangan email
        if (federated && !isEmailVerifiedClaim(userData.email_verified)) {
            throw { status: 401, message: 'Invalid access token' };
        }

        const admins = await DB.query(
            `SELECT * FROM Admin as ad WHERE ad.email = :email`,
            {
                email: userData.email,
            }
        );

        if (admins.length <= 0) {
            throw {
                status: 401,
                message: 'Invalid access token',
            };
        }

        const admin = admins[0];

        // Google orqali kirganlar uchun: sub bog'langan google_cognito_sub_id ga mos bo'lishi shart
        if (
            federated &&
            (!userData.sub_id ||
                admin.google_cognito_sub_id !== userData.sub_id)
        ) {
            throw { status: 401, message: 'Invalid access token' };
        }

        req.user = admin;
        req.token = token;
        return next();
    } catch (e: any) {
        if (e.status) {
            return res
                .status(e.status)
                .json({
                    message: e.message,
                })
                .end();
        }
        return res
            .status(500)
            .json({
                message: 'Internal server error',
            })
            .end();
    }
};
