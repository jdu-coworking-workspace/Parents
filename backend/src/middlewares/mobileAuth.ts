import { NextFunction, Request, Response } from 'express';
import { Parent, Student } from '../utils/cognito-client';
import { MockCognitoClient } from '../utils/mock-cognito-client';
import DB from '../utils/db-client';
import { config } from '../config/index';
import { isEmailVerifiedClaim } from '../utils/google-id-token';

const bearerRegex = /^Bearer .+$/;

export interface ExtendedRequest extends Request {
    [k: string]: any;
}

async function getStudentUserData(cognitoClient: any, token: string) {
    try {
        const data = await cognitoClient.accessToken(token);
        return {
            ...data,
            federated: String(data?.username ?? '').startsWith('Google_'),
        };
    } catch (err: any) {
        if (err?.status !== 401 || config.USE_MOCK_COGNITO) {
            throw err;
        }

        const cognitoDomain =
            config.STUDENT_COGNITO_DOMAIN || config.COGNITO_DOMAIN;
        if (!cognitoDomain) {
            throw err;
        }

        const resp = await fetch(`${cognitoDomain}/oauth2/userInfo`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
            },
        });

        if (!resp.ok) {
            throw err;
        }

        const data = await resp.json();
        return {
            email: data.email ?? '',
            phone_number: data.phone_number ?? '',
            sub_id: data.sub ?? '',
            email_verified: data.email_verified,
            federated: true,
        };
    }
}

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
    const cognitoClient = config.USE_MOCK_COGNITO ? MockCognitoClient : Parent;

    try {
        let userData;
        try {
            userData = await cognitoClient.accessToken(token);
        } catch (cognitoError: any) {
            // Cognito returned 401 - token invalid or user deleted
            if (cognitoError.status === 401) {
                return res
                    .status(401)
                    .json({
                        message: cognitoError.message,
                    })
                    .end();
            }

            throw cognitoError;
        }

        const parents = await DB.query(
            `SELECT * FROM Parent as pa
            WHERE pa.phone_number = :phone_number and pa.cognito_sub_id = :sub_id`,
            {
                phone_number: userData.phone_number.slice(1),
                sub_id: userData.sub_id,
            }
        );

        if (parents.length <= 0) {
            // Parent was deleted from database - return 403 Forbidden
            return res
                .status(403)
                .json({
                    message: 'Parent account has been deleted',
                })
                .end();
        }

        const parent = parents[0];

        req.user = parent;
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

export const verifyStudentToken = async (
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
    const cognitoClient = config.USE_MOCK_COGNITO ? MockCognitoClient : Student;

    try {
        let userData;
        try {
            userData = await getStudentUserData(cognitoClient, token);
        } catch (cognitoError: any) {
            if (cognitoError.status === 401) {
                return res
                    .status(401)
                    .json({
                        message: cognitoError.message,
                    })
                    .end();
            }

            throw cognitoError;
        }

        // Google orqali kirganlar uchun: faqat tasdiqlangan email
        if (
            userData.federated &&
            !isEmailVerifiedClaim(userData.email_verified)
        ) {
            return res
                .status(401)
                .json({ message: 'Access token is invalid.' })
                .end();
        }

        const students = userData.federated
            ? await DB.query(
                  `SELECT st.id, st.email, st.phone_number, st.given_name,
                          st.family_name, st.school_id, st.google_cognito_sub_id
                   FROM Student AS st
                   WHERE st.email = :email
                   LIMIT 1`,
                  { email: userData.email }
              )
            : await DB.query(
                  `SELECT st.id, st.email, st.phone_number, st.given_name,
                          st.family_name, st.school_id, st.google_cognito_sub_id
                   FROM Student AS st
                   WHERE st.email = :email
                      OR st.cognito_sub_id = :sub_id
                   LIMIT 1`,
                  { email: userData.email, sub_id: userData.sub_id }
              );

        if (students.length <= 0) {
            return res
                .status(403)
                .json({
                    message: 'Student account has not been registered',
                })
                .end();
        }

        // Google orqali kirganlar uchun: sub bog'langan google_cognito_sub_id ga mos bo'lishi shart
        if (
            userData.federated &&
            (!userData.sub_id ||
                students[0].google_cognito_sub_id !== userData.sub_id)
        ) {
            return res
                .status(401)
                .json({ message: 'Access token is invalid.' })
                .end();
        }

        const studentUser = { ...students[0] };
        delete studentUser.google_cognito_sub_id;
        req.user = studentUser;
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
