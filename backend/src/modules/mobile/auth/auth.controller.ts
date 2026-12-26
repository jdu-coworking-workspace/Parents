import express, { NextFunction, Request, Response, Router } from 'express';

import { verifyToken, ExtendedRequest } from '../../../middlewares/mobileAuth';
import { Parent, Student } from '../../../utils/cognito-client';
import DB from '../../../utils/db-client';
import {
    consumeResetToken,
    issueResetToken,
} from '../../../utils/forgot-password-session-store';
import { IController } from '../../../utils/icontroller';
import { MockCognitoClient } from '../../../utils/mock-cognito-client';
import { config } from '../../../config';
import { ApiError } from '../../../errors/ApiError';
import { createRateLimiter } from '../../../utils/rate-limiter';
import { createOtpSendLimiter } from '../../../middlewares/otpSendLimiter';
import {
    consumeLoginCode,
    consumeOAuthAttempt,
    createLoginCode,
    createOAuthAttempt,
} from '../../../utils/oauth-store';
import { verifyGoogleIdToken } from '../../../utils/google-id-token';

class MobileAuthModuleController implements IController {
    public router: Router = express.Router();
    public cognitoClient: any;
    public studentCognitoClient: any;

    // Add general rate limiting for all auth endpoints
    private authLimiter = createRateLimiter('mobile-auth', {
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 10, // limit each IP to 10 requests per windowMs
        message: {
            error: 'Too many authentication requests from this IP, please try again later.',
        },
        standardHeaders: true,
        legacyHeaders: false,
    });

    // Stricter rate limiting for login attempts
    private loginLimiter = createRateLimiter('mobile-auth-login', {
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 5, // limit each IP to 5 login attempts per windowMs
        message: {
            error: 'Too many login attempts from this IP, please try again later.',
        },
        standardHeaders: true,
        legacyHeaders: false,
    });

    // Student initiate step has lower risk than password verification,
    // so keep a separate higher limit to avoid blocking multi-step login UX.
    private studentLoginInitiateLimiter = createRateLimiter(
        'mobile-auth-student-login-initiate',
        {
            windowMs: 15 * 60 * 1000, // 15 minutes
            max: 12,
            message: {
                error: 'Too many login initiation requests from this IP, please try again later.',
            },
            standardHeaders: true,
            legacyHeaders: false,
        }
    );

    // Rate limiter for forgot password endpoint
    private forgotPasswordLimiter = createRateLimiter(
        'mobile-auth-forgot-password',
        {
            windowMs: 15 * 60 * 1000, // 15 minutes
            max: 5, // limit each IP to 5 requests per windowMs
            message: {
                error: 'Too many password reset requests from this IP, please try again later.',
            },
            standardHeaders: true, // Return rate limit info in headers
            legacyHeaders: false, // Disable X-RateLimit-* headers
        }
    );

    private phoneOtpSendLimiter = createOtpSendLimiter({
        scope: 'mobile-auth-phone-send',
        identifierField: 'phone_number',
        identifierType: 'phone',
    });

    private emailAuthMessageLimiter = createOtpSendLimiter({
        scope: 'mobile-auth-email-send',
        identifierField: 'email',
        identifierType: 'email',
    });

    constructor() {
        this.cognitoClient = config.USE_MOCK_COGNITO
            ? MockCognitoClient
            : Parent;
        this.studentCognitoClient = config.USE_MOCK_COGNITO
            ? MockCognitoClient
            : Student;
        this.initRoutes();
    }

    initRoutes(): void {
        // Apply rate limiting to login
        this.router.post(
            '/login',
            this.loginLimiter,
            (req, res, next) => {
                if (req.body?.password) {
                    next();
                    return;
                }
                this.phoneOtpSendLimiter(req, res, next);
            },
            this.login
        );
        this.router.get(
            '/student/google',
            this.authLimiter,
            this.studentGoogleLogin
        );
        this.router.get(
            '/student/google/callback',
            this.authLimiter,
            this.studentGoogleCallback
        );
        this.router.post(
            '/student/google/exchange',
            this.authLimiter,
            this.studentGoogleExchange
        );
        this.router.post(
            '/student/login-initiate',
            this.studentLoginInitiateLimiter,
            this.emailAuthMessageLimiter,
            this.studentLoginInitiate
        );
        this.router.post(
            '/student/login',
            this.loginLimiter,
            this.studentLogin
        );
        this.router.post(
            '/student/change-temp-password',
            this.authLimiter,
            this.studentChangeTemporaryPassword
        );
        this.router.post(
            '/student/refresh-token',
            this.authLimiter,
            this.studentRefreshToken
        );
        this.router.post(
            '/student/change-password',
            this.authLimiter,
            this.studentChangePassword
        );
        this.router.get(
            '/student/password-status',
            this.authLimiter,
            this.studentPasswordStatus
        );
        this.router.post(
            '/student/first-password',
            this.authLimiter,
            this.studentCreateFirstPassword
        );
        this.router.post(
            '/student/forgot-password-initiate',
            this.forgotPasswordLimiter,
            this.emailAuthMessageLimiter,
            this.studentForgotPasswordInitiate
        );
        this.router.post(
            '/student/forgot-password-verify-code',
            this.forgotPasswordLimiter,
            this.studentForgotPasswordVerifyCode
        );
        this.router.post(
            '/student/forgot-password-set-password',
            this.forgotPasswordLimiter,
            this.studentForgotPasswordSetPassword
        );
        this.router.post('/refresh-token', this.authLimiter, this.refreshToken);
        this.router.post(
            '/change-temp-password',
            this.authLimiter,
            this.changeTemporaryPassword
        );
        this.router.post(
            '/change-password',
            this.authLimiter,
            verifyToken,
            this.changePassword
        );
        this.router.post(
            '/device-token',
            this.authLimiter,
            verifyToken,
            this.deviceToken
        );
        this.router.post(
            '/student/device-token',
            this.authLimiter,
            this.studentDeviceToken
        );

        // Apply rate limiting to forgot password endpoints
        this.router.post(
            '/forgot-password-initiate',
            this.forgotPasswordLimiter,
            this.phoneOtpSendLimiter,
            this.forgotPasswordInitiate
        );
        this.router.post(
            '/forgot-password-verify-code',
            this.forgotPasswordLimiter,
            this.forgotPasswordVerifyCode
        );
        this.router.post(
            '/forgot-password-set-password',
            this.forgotPasswordLimiter,
            this.forgotPasswordSetPassword
        );
        this.router.post(
            '/forgot-password-confirm',
            this.authLimiter,
            this.forgotPasswordConfirm
        );
        this.router.post('/verify-otp', this.authLimiter, this.verifyOtp);
    }

    private buildStudentSignInUrl(params: Record<string, string>): string {
        const baseUrl = 'mobilestudents://sign-in';
        const searchParams = new URLSearchParams();

        Object.entries(params).forEach(([key, value]) => {
            searchParams.set(key, value);
        });

        const queryString = searchParams.toString();
        return queryString ? `${baseUrl}?${queryString}` : baseUrl;
    }

    private getStudentCognitoDomain(): string {
        return config.STUDENT_COGNITO_DOMAIN || config.COGNITO_DOMAIN;
    }

    private async getGoogleUserInfo(accessToken: string) {
        const cognitoDomain = this.getStudentCognitoDomain();

        if (!cognitoDomain) {
            throw new Error('COGNITO_DOMAIN not configured');
        }

        const response = await fetch(`${cognitoDomain}/oauth2/userInfo`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
        });

        if (!response.ok) {
            throw new ApiError(401, 'Access token is invalid.');
        }

        const data = await response.json();

        if (data.email_verified !== true && data.email_verified !== 'true') {
            throw new ApiError(401, 'Access token is invalid.');
        }

        return {
            email: data.email as string,
            sub_id: data.sub as string,
        };
    }

    private async getStudentAuthUser(accessToken: string) {
        try {
            return await this.studentCognitoClient.accessToken(accessToken);
        } catch (err: any) {
            if (err?.status !== 401 || config.USE_MOCK_COGNITO) {
                throw err;
            }

            return this.getGoogleUserInfo(accessToken);
        }
    }

    studentGoogleLogin = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const cognitoDomain = this.getStudentCognitoDomain();
            const clientId = config.STUDENT_CLIENT_ID;
            const callbackUrl = `${config.BACKEND_URL}/mobile/student/google/callback`;

            if (!cognitoDomain || !clientId || !config.BACKEND_URL) {
                throw new ApiError(500, 'Cognito configuration missing');
            }

            // state, nonce va PKCE code_verifier DB'da saqlanadi
            const { state, nonce, codeChallenge } =
                await createOAuthAttempt('student');

            const cognitoUrl =
                `${cognitoDomain}/oauth2/authorize?` +
                `response_type=code&` +
                `client_id=${encodeURIComponent(clientId)}&` +
                `redirect_uri=${encodeURIComponent(callbackUrl)}&` +
                `identity_provider=Google&` +
                `prompt=select_account&` +
                `scope=${encodeURIComponent('openid email profile')}&` +
                `state=${encodeURIComponent(state)}&` +
                `nonce=${encodeURIComponent(nonce)}&` +
                `code_challenge=${encodeURIComponent(codeChallenge)}&` +
                `code_challenge_method=S256`;

            return res.redirect(cognitoUrl);
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    private async bindStudentGoogleSub(
        studentId: number,
        sub: string
    ): Promise<boolean> {
        try {
            await DB.execute(
                `UPDATE Student
                 SET google_cognito_sub_id = :sub
                 WHERE id = :id AND google_cognito_sub_id IS NULL`,
                { id: studentId, sub }
            );
        } catch {
            // UNIQUE buzildi: bu sub boshqa studentga bog'langan
            return false;
        }

        const rows = await DB.query(
            'SELECT google_cognito_sub_id FROM Student WHERE id = :id',
            { id: studentId }
        );
        return rows.length > 0 && rows[0].google_cognito_sub_id === sub;
    }

    studentGoogleCallback = async (req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'no-store');

        const fail = (errorKey: string) =>
            res.redirect(this.buildStudentSignInUrl({ error: errorKey }));

        try {
            const { code, error, state } = req.query;

            // 1. state tekshiruvi (bir martalik, DB'da)
            if (typeof state !== 'string' || state.length === 0) {
                return fail('callback_error');
            }

            const attempt = await consumeOAuthAttempt(state, 'student');
            if (!attempt) {
                console.error('Student Google callback: invalid state');
                return fail('callback_error');
            }

            if (error) {
                return fail('oauth_error');
            }

            if (typeof code !== 'string' || code.length === 0) {
                return fail('callback_error');
            }

            // 2. Kodni tokenga almashtirish (PKCE code_verifier bilan)
            const redirectUri = `${config.BACKEND_URL}/mobile/student/google/callback`;
            const tokens = await this.exchangeCodeForTokens(
                code,
                redirectUri,
                config.STUDENT_CLIENT_ID,
                attempt.codeVerifier
            );

            if (!tokens.access_token || !tokens.id_token) {
                return fail('callback_error');
            }

            // 3. id_token: imzo, iss, aud, exp, nonce, email_verified
            const identity = await verifyGoogleIdToken(tokens.id_token, {
                poolId: config.STUDENT_POOL_ID,
                clientId: config.STUDENT_CLIENT_ID,
                expectedNonce: attempt.nonce,
            });

            const students = await DB.query(
                `SELECT
                    st.id,
                    st.email,
                    st.phone_number,
                    st.given_name,
                    st.family_name,
                    sc.name AS school_name
                FROM Student AS st
                INNER JOIN School AS sc ON sc.id = st.school_id
                WHERE st.email = :email
                LIMIT 1`,
                { email: identity.email }
            );

            if (students.length <= 0) {
                return fail('user_not_found');
            }

            const student = students[0];

            // 4. google_cognito_sub_id tekshiruvi
            const subOk = await this.bindStudentGoogleSub(
                student.id,
                identity.sub
            );
            if (!subOk) {
                console.error('Student Google callback: sub mismatch');
                return fail('callback_error');
            }

            await DB.execute(
                'UPDATE Student SET last_login_at = NOW() WHERE id = :id',
                { id: student.id }
            );

            // 5. URLga token emas, faqat 60 soniyalik bir martalik kod chiqadi
            const loginCode = await createLoginCode('student', {
                access_token: tokens.access_token,
                refresh_token: tokens.refresh_token ?? null,
                user: {
                    id: student.id,
                    email: student.email,
                    phone_number: student.phone_number,
                    given_name: student.given_name,
                    family_name: student.family_name,
                },
                school_name: student.school_name ?? '',
            });

            return res.redirect(
                this.buildStudentSignInUrl({ code: loginCode })
            );
        } catch (e: any) {
            console.error('Student Google callback error:', e?.message ?? e);
            return fail('callback_error');
        }
    };

    studentGoogleExchange = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const code = req.body?.code;
            if (typeof code !== 'string' || code.length === 0) {
                throw new ApiError(400, 'Code is required', 'invalidInput');
            }

            const payload = await consumeLoginCode('' + code, 'student');
            if (!payload) {
                throw new ApiError(401, 'invalid_or_expired_code');
            }

            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).json(payload);
        } catch (e: any) {
            if (e?.status) {
                return next(new ApiError(e.status, e.message, e.code));
            }
            return next(e);
        }
    };

    private async exchangeCodeForTokens(
        code: string,
        redirectUri: string,
        clientId: string,
        codeVerifier: string
    ) {
        const cognitoDomain = this.getStudentCognitoDomain();

        if (!cognitoDomain) {
            throw new Error('COGNITO_DOMAIN not configured');
        }

        const tokenUrl = `${cognitoDomain}/oauth2/token`;

        const params = new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            code,
            redirect_uri: redirectUri,
            code_verifier: codeVerifier,
        });

        const response = await fetch(tokenUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: params.toString(),
        });

        if (!response.ok) {
            throw new ApiError(400, 'Failed to exchange code for tokens');
        }

        return response.json();
    }

    forgotPasswordInitiate = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { phone_number } = req.body;
            const genericResponse = {
                message_key: 'registrationCodeSent',
                message:
                    'If this phone number is registered, you will receive a verification code',
            };

            // Validate phone number
            if (!phone_number) {
                throw new ApiError(400, 'Phone number is required');
            }

            // Clean phone number for database lookup (remove + and any spaces)
            let cleanPhoneNumber = phone_number.replace(/\s+/g, ''); // Remove spaces
            if (cleanPhoneNumber.startsWith('+')) {
                cleanPhoneNumber = cleanPhoneNumber.slice(1); // Remove + for database
            }

            // Check if user exists in database first
            const parents = await DB.query(
                `SELECT phone_number, email FROM Parent WHERE phone_number = :phone_number`,
                {
                    phone_number: cleanPhoneNumber,
                }
            );

            if (parents.length === 0) {
                return res.status(200).json(genericResponse).end();
            }

            // Format phone number for Cognito (must have + prefix)
            const cognitoPhoneNumber = phone_number.startsWith('+')
                ? phone_number
                : `+${phone_number}`;

            // Keep the public response identical for known and unknown numbers.
            try {
                const verificationStatus =
                    await this.cognitoClient.checkUserVerificationStatus(
                        cognitoPhoneNumber
                    );

                if (!verificationStatus.phoneVerified) {
                    await this.cognitoClient.verifyPhoneNumber(
                        cognitoPhoneNumber
                    );
                }

                await this.cognitoClient.forgotPassword(cognitoPhoneNumber);
            } catch (e: any) {
                console.warn(
                    'Parent password recovery message delivery failed',
                    {
                        errorName: e?.name ?? 'unknown',
                    }
                );
            }

            return res.status(200).json(genericResponse).end();
        } catch (e: any) {
            // Handle specific Cognito errors
            if (e?.name === 'InvalidParameterException') {
                if (
                    e?.message &&
                    e.message.includes('no registered/verified')
                ) {
                    return next(
                        new ApiError(
                            400,
                            'Phone number verification failed. Please contact support.'
                        )
                    );
                }
                return next(new ApiError(400, 'Invalid phone number format'));
            }

            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    forgotPasswordConfirm = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { phone_number, verification_code, new_password } = req.body;

            // Validate required fields
            if (!phone_number || !verification_code || !new_password) {
                throw new ApiError(
                    400,
                    'Phone number, verification code, and new password are required'
                );
            }

            // Format phone number for Cognito
            const fullPhoneNumber = phone_number.startsWith('+')
                ? phone_number
                : `+${phone_number}`;

            // Confirm forgot password with Cognito
            const result = await this.cognitoClient.confirmForgotPassword(
                fullPhoneNumber,
                verification_code,
                new_password
            );

            return res
                .status(200)
                .json({
                    message: result.message,
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    forgotPasswordVerifyCode = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { phone_number, verification_code } = req.body;

            // ✅ Validation qo'shildi
            if (!phone_number || !verification_code) {
                throw new ApiError(
                    400,
                    'Phone number and verification code are required'
                );
            }

            // ✅ fullPhoneNumber aniqlandi
            const fullPhoneNumber = phone_number.startsWith('+')
                ? phone_number
                : `+${phone_number}`;

            await this.cognitoClient.verifyForgotPasswordCode(
                fullPhoneNumber,
                verification_code
            );

            const resetToken = await issueResetToken({
                identifier: fullPhoneNumber,
                userType: 'parent',
            });

            return res
                .status(200)
                .json({
                    message_key: 'verificationCodeVerified',
                    message: 'Verification code verified successfully',
                    reset_token: resetToken,
                })
                .end();
        } catch (e: any) {
            // ✅ Phone enumeration oldini olish
            if (e?.status === 404) {
                return next(new ApiError(400, 'Invalid verification code'));
            }
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    forgotPasswordSetPassword = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { phone_number, new_password, reset_token } = req.body;

            if (!phone_number || !new_password || !reset_token) {
                throw new ApiError(
                    400,
                    'Phone number, new password and reset token are required'
                );
            }

            const fullPhoneNumber = phone_number.startsWith('+')
                ? phone_number
                : `+${phone_number}`;

            this.assertStrongPassword(new_password);

            // Verifies signature + expiry and marks the token as used (one-time)
            const consumed = await consumeResetToken(
                reset_token,
                fullPhoneNumber,
                'parent'
            );

            if (!consumed.ok) {
                console.warn('Reset token rejected:', consumed.reason);
                throw new ApiError(
                    401,
                    'OTP not verified or verification session expired'
                );
            }

            const result =
                await this.cognitoClient.setPasswordAfterForgotPasswordVerification(
                    fullPhoneNumber,
                    new_password
                );

            return res.status(200).json({ message: result.message }).end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    private normalizeToken(raw: any): string | null {
        if (!raw) return null;
        if (typeof raw === 'string') return raw.trim();
        if (typeof raw === 'object' && typeof raw.data === 'string')
            return raw.data.trim();
        return null;
    }

    private isValidDeviceToken(token: string | null): token is string {
        return token != null && token !== '' && token !== '[object Object]';
    }

    private normalizeEmail(email: string): string {
        return email.trim().toLowerCase();
    }

    // Cognito rejects weak passwords AFTER the one-time token is consumed.
    // Validate here first so a typo in the password does not burn the token.
    private assertStrongPassword(password: unknown): void {
        if (
            typeof password !== 'string' ||
            password.length < 8 ||
            !/[0-9]/.test(password) ||
            !/[a-z]/.test(password) ||
            !/[A-Z]/.test(password) ||
            !/[^A-Za-z0-9]/.test(password)
        ) {
            throw new ApiError(
                400,
                'Password must contain at least 8 characters, 1 number, 1 special character, 1 uppercase, 1 lowercase',
                'passwordRequirementsNotMet'
            );
        }
    }

    deviceToken = async (
        req: ExtendedRequest,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { token } = req.body;
            const normalizedToken = this.normalizeToken(token);

            if (
                normalizedToken == null ||
                normalizedToken == '[object Object]'
            ) {
                throw new ApiError(401, 'Invalid Device Token');
            }

            await DB.execute(`UPDATE Parent SET arn = :arn WHERE id = :id;`, {
                id: req.user.id,
                arn: normalizedToken,
            });

            return res
                .status(200)
                .json({
                    message_key: 'deviceTokenUpdated',
                    message: 'Device token updated successfully',
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    studentDeviceToken = async (
        req: ExtendedRequest,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const authHeader = req.headers['authorization'];

            if (!authHeader || !/^Bearer .+$/.test(authHeader)) {
                return res
                    .status(401)
                    .json({
                        message: 'Access token is missing or invalid.',
                    })
                    .end();
            }

            const accessToken = authHeader.split(' ')[1];
            const authUser = await this.getStudentAuthUser(accessToken);
            const students = await DB.query(
                `SELECT st.id
                 FROM Student AS st
                 WHERE st.email = :email
                    OR st.cognito_sub_id = :cognito_sub_id
                 LIMIT 1`,
                {
                    email: authUser.email,
                    cognito_sub_id: authUser.sub_id,
                }
            );

            if (students.length <= 0) {
                return res
                    .status(403)
                    .json({
                        message: 'Student account has not been registered',
                    })
                    .end();
            }

            const { token } = req.body;
            const normalizedToken = this.normalizeToken(token);

            if (
                normalizedToken == null ||
                normalizedToken === '[object Object]'
            ) {
                throw new ApiError(401, 'Invalid Device Token');
            }

            await DB.execute(`UPDATE Student SET arn = :arn WHERE id = :id;`, {
                id: students[0].id,
                arn: normalizedToken,
            });

            return res
                .status(200)
                .json({
                    message_key: 'deviceTokenUpdated',
                    message: 'Device token updated successfully',
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    changePassword = async (
        req: ExtendedRequest,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { previous_password, new_password } = req.body;
            await this.cognitoClient.changePassword(
                req.token,
                previous_password,
                new_password
            );

            return res
                .status(200)
                .json({
                    message_key: 'passwordChangedSuccess',
                    message: 'Password changed successfully',
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    studentChangePassword = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const token = this.getBearerToken(req);
            const { previous_password, new_password } = req.body;

            if (!previous_password || !new_password) {
                return res
                    .status(400)
                    .json({
                        message:
                            'Current password and new password are required',
                    })
                    .end();
            }

            const { student } = await this.getAuthenticatedStudent(token);

            try {
                await this.studentCognitoClient.login(
                    student.email,
                    previous_password
                );
            } catch (e: any) {
                if (e?.status === 401) {
                    throw new ApiError(
                        400,
                        'invalidCurrentPassword',
                        'invalidCurrentPassword'
                    );
                }

                throw e;
            }

            await this.studentCognitoClient.setPermanentPassword(
                student.email,
                new_password
            );

            return res
                .status(200)
                .json({
                    message_key: 'passwordChangedSuccess',
                    message: 'Password changed successfully',
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    private getBearerToken(req: Request): string {
        const authHeader = req.headers['authorization'];
        if (!authHeader || !/^Bearer .+$/.test(authHeader)) {
            throw new ApiError(
                401,
                'Access token is missing or invalid.',
                'invalidAccessToken'
            );
        }

        return authHeader.split(' ')[1];
    }

    private async getAuthenticatedStudent(token: string) {
        const authUser = await this.getStudentAuthUser(token);
        const students = await DB.query(
            `SELECT st.id, st.email, st.cognito_sub_id
             FROM Student AS st
             WHERE st.email = :email
                OR st.cognito_sub_id = :cognito_sub_id
             LIMIT 1`,
            {
                email: authUser.email,
                cognito_sub_id: authUser.sub_id,
            }
        );

        if (students.length <= 0) {
            throw new ApiError(401, 'Student account not found');
        }

        return { authUser, student: students[0] };
    }

    private async getNativeStudentPasswordStatus(email: string): Promise<{
        exists: boolean;
        status: string;
    }> {
        try {
            const status = await this.studentCognitoClient.getUserStatus(email);
            return { exists: true, status };
        } catch (e: any) {
            if (e?.status === 404) {
                return { exists: false, status: 'NOT_FOUND' };
            }

            throw e;
        }
    }

    private hasPermanentStudentPassword(status: {
        exists: boolean;
        status: string;
    }): boolean {
        return (
            status.exists &&
            status.status !== 'EXTERNAL_PROVIDER' &&
            status.status !== 'FORCE_CHANGE_PASSWORD'
        );
    }

    studentPasswordStatus = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const token = this.getBearerToken(req);
            const { student } = await this.getAuthenticatedStudent(token);
            const passwordStatus = await this.getNativeStudentPasswordStatus(
                student.email
            );

            return res
                .status(200)
                .json({
                    has_cognito_password:
                        this.hasPermanentStudentPassword(passwordStatus),
                    cognito_status: passwordStatus.status,
                })
                .end();
        } catch (e: any) {
            if (e?.status) {
                return next(new ApiError(e.status, e.message, e.code));
            }
            return next(e);
        }
    };

    studentCreateFirstPassword = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const token = this.getBearerToken(req);
            const { new_password } = req.body;

            if (!new_password) {
                throw new ApiError(
                    400,
                    'New password is required',
                    'invalidInput'
                );
            }

            const { student } = await this.getAuthenticatedStudent(token);
            const passwordStatus = await this.getNativeStudentPasswordStatus(
                student.email
            );

            if (this.hasPermanentStudentPassword(passwordStatus)) {
                throw new ApiError(
                    409,
                    'Student already has a permanent password',
                    'passwordAlreadyExists'
                );
            }

            if (!passwordStatus.exists) {
                await this.studentCognitoClient.createUserWithoutMessage(
                    student.email,
                    student.email,
                    ''
                );
            }

            await this.studentCognitoClient.setPermanentPassword(
                student.email,
                new_password
            );

            return res
                .status(200)
                .json({
                    message_key: 'passwordCreatedSuccessfully',
                    message: 'Password created successfully',
                })
                .end();
        } catch (e: any) {
            if (e?.status) {
                return next(new ApiError(e.status, e.message, e.code));
            }
            return next(e);
        }
    };

    login = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { phone_number, password, token } = req.body;
            const normalizedToken = this.normalizeToken(token);

            const formattedPhoneNumber = phone_number.startsWith('+')
                ? phone_number
                : `+${phone_number}`;
            // OTP Flow: If no password, initiate phone sign-in
            if (!password) {
                const result =
                    await this.cognitoClient.signInWithPhone(
                        formattedPhoneNumber
                    );
                return res.status(200).json(result).end();
            }

            const authData = await this.cognitoClient.login(
                formattedPhoneNumber,
                password
            );

            const parents = await DB.query(
                `SELECT
                pa.id,pa.email,pa.phone_number,
                pa.given_name,pa.family_name,
                sc.name AS school_name
            FROM Parent AS pa
            INNER JOIN School AS sc ON sc.id = pa.school_id
            WHERE pa.phone_number = :phone_number`,
                {
                    phone_number: formattedPhoneNumber.slice(1),
                }
            );

            if (parents.length <= 0) {
                throw new ApiError(401, 'Invalid phone_number or password');
            }

            const parent = parents[0];

            try {
                // Clients without push support (e.g. Expo Go) log in without a
                // token and register it later via /device-token.
                if (this.isValidDeviceToken(normalizedToken)) {
                    await DB.execute(
                        `UPDATE Parent SET last_login_at = NOW(), arn = :arn WHERE id = :id;`,
                        {
                            id: parent.id,
                            arn: normalizedToken,
                        }
                    );
                } else {
                    await DB.execute(
                        `UPDATE Parent SET last_login_at = NOW() WHERE id = :id;`,
                        { id: parent.id }
                    );
                }
            } catch (error) {
                console.error('Error during updating device token:', error);
            }

            return res
                .status(200)
                .json({
                    access_token: authData.accessToken,
                    refresh_token: authData.refreshToken,
                    user: {
                        id: parent.id,
                        email: parent.email,
                        phone_number: parent.phone_number,
                        given_name: parent.given_name,
                        family_name: parent.family_name,
                    },
                    school_name: parent.school_name,
                })
                .end();
        } catch (e: any) {
            if (e?.status === 401) {
                // Add message_key for login failures so client can translate
                return res
                    .status(401)
                    .json({
                        error: e.message,
                        message_key: 'invalidUsernameOrPassword',
                    })
                    .end();
            }
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    studentLoginInitiate = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { email } = req.body;

            if (!email) {
                throw new ApiError(400, 'Email is required');
            }

            const normalizedEmail = this.normalizeEmail(email);
            const genericResponse = {
                message_key: 'temporaryPasswordIfRegistered',
                message:
                    'If the email is registered, sign-in instructions will be sent when needed.',
                show_temporary_password_message: true,
            };

            const students = await DB.query(
                `SELECT st.id, st.email
                FROM Student AS st
                WHERE st.email = :email
                LIMIT 1`,
                { email: normalizedEmail }
            );

            // Do not expose whether an email belongs to a student account.
            if (students.length <= 0) {
                return res.status(200).json(genericResponse).end();
            }

            try {
                await this.studentCognitoClient.resendTemporaryPassword(
                    normalizedEmail
                );
            } catch (e: any) {
                if (e?.status === 404) {
                    try {
                        const registeredStudent =
                            await this.studentCognitoClient.register(
                                normalizedEmail,
                                normalizedEmail,
                                ''
                            );

                        await this.syncStudentCognitoSub(
                            normalizedEmail,
                            registeredStudent.sub_id
                        );
                    } catch (registrationError: any) {
                        console.warn(
                            'Student sign-in message delivery failed',
                            {
                                errorName: registrationError?.name ?? 'unknown',
                            }
                        );
                    }
                } else if (e?.status !== 400) {
                    console.warn('Student sign-in message delivery failed', {
                        errorName: e?.name ?? 'unknown',
                    });
                }
            }

            return res.status(200).json(genericResponse).end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    private mapStudentForgotPasswordError(message: string): string {
        if (
            message ===
            'Phone number is not verified in the system. Please contact support.'
        ) {
            return 'Email is not verified in the system. Please contact support.';
        }

        if (message === 'Invalid phone number format') {
            return 'Invalid email format';
        }

        if (message.includes('phone number is registered')) {
            return 'Verification code sent successfully.';
        }

        return message;
    }

    private getStudentForgotPasswordMessageKey(
        message?: string
    ): string | undefined {
        switch (message) {
            case 'Invalid verification code':
                return 'invalidOtp';
            case 'Verification code has expired':
                return 'otpExpired';
            case 'OTP not verified or verification session expired':
                return 'forgotPasswordSessionExpired';
            case 'Password must contain at least 8 characters, 1 number, 1 special character, 1 uppercase, 1 lowercase':
                return 'passwordRequirementsNotMet';
            case 'Too many requests. Please try again later':
            case 'Too many failed attempts. Please try again later':
                return 'tooManyAttempts';
            case 'Email is not verified in the system. Please contact support.':
            case 'Email verification failed. Please contact support.':
                return 'emailVerificationFailed';
            case 'Invalid email format':
                return 'invalidInput';
            default:
                return undefined;
        }
    }

    studentForgotPasswordInitiate = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { email } = req.body;

            if (!email) {
                throw new ApiError(400, 'Email is required');
            }

            const normalizedEmail = this.normalizeEmail(email);
            const genericResponse = {
                message_key: 'forgotPasswordCodeSent',
                message: 'Verification code sent successfully.',
            };

            const students = await DB.query(
                `SELECT st.email
                 FROM Student AS st
                 WHERE st.email = :email
                 LIMIT 1`,
                { email: normalizedEmail }
            );

            if (students.length === 0) {
                return res.status(200).json(genericResponse).end();
            }

            // Keep delivery failures from revealing whether the email is registered.
            try {
                const verificationStatus =
                    await this.studentCognitoClient.checkUserVerificationStatus(
                        normalizedEmail
                    );

                if (!verificationStatus.emailVerified) {
                    await this.studentCognitoClient.verifyEmail(
                        normalizedEmail
                    );
                }

                await this.studentCognitoClient.forgotPassword(normalizedEmail);
            } catch (e: any) {
                console.warn(
                    'Student password recovery message delivery failed',
                    {
                        errorName: e?.name ?? 'unknown',
                    }
                );
            }

            return res.status(200).json(genericResponse).end();
        } catch (e: any) {
            if (e?.name === 'InvalidParameterException') {
                if (
                    e?.message &&
                    e.message.includes('no registered/verified')
                ) {
                    return next(
                        new ApiError(
                            400,
                            'Email verification failed. Please contact support.',
                            'emailVerificationFailed'
                        )
                    );
                }

                return next(
                    new ApiError(400, 'Invalid email format', 'invalidInput')
                );
            }

            if (e?.status === 404) {
                return res
                    .status(200)
                    .json({
                        message_key: 'forgotPasswordCodeSent',
                        message: 'Verification code sent successfully.',
                    })
                    .end();
            }

            if (e?.status) {
                return next(
                    new ApiError(
                        e.status,
                        this.mapStudentForgotPasswordError(e.message),
                        e.code
                    )
                );
            }

            return next(e);
        }
    };

    studentForgotPasswordVerifyCode = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { email, verification_code } = req.body;

            if (!email || !verification_code) {
                throw new ApiError(
                    400,
                    'Email and verification code are required',
                    'invalidInput'
                );
            }

            const normalizedEmail = this.normalizeEmail(email);
            const normalizedCode = String(verification_code).trim();

            if (!/^\d{6}$/.test(normalizedCode)) {
                throw new ApiError(
                    400,
                    'Invalid verification code',
                    'invalidOtp'
                );
            }

            const resetToken = await issueResetToken({
                identifier: normalizedEmail,
                userType: 'student',
                verificationCode: normalizedCode,
            });

            return res
                .status(200)
                .json({
                    message_key: 'verificationCodeVerified',
                    message: 'Verification code verified successfully',
                    reset_token: resetToken,
                })
                .end();
        } catch (e: any) {
            if (e?.status === 404) {
                return next(
                    new ApiError(400, 'Invalid verification code', 'invalidOtp')
                );
            }
            if (e?.status) {
                return next(
                    new ApiError(
                        e.status,
                        e.message,
                        e.code ||
                            this.getStudentForgotPasswordMessageKey(e.message)
                    )
                );
            }
            return next(e);
        }
    };

    studentForgotPasswordSetPassword = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { email, new_password, reset_token } = req.body;

            if (!email || !new_password || !reset_token) {
                throw new ApiError(
                    400,
                    'Email, new password and reset token are required',
                    'invalidInput'
                );
            }

            const normalizedEmail = this.normalizeEmail(email);
            this.assertStrongPassword(new_password);

            // Verifies signature + expiry and marks the token as used (one-time)
            const consumed = await consumeResetToken(
                reset_token,
                normalizedEmail,
                'student'
            );

            if (!consumed.ok || !consumed.payload.verificationCode) {
                console.warn(
                    'Reset token rejected:',
                    consumed.ok ? 'missing_code' : consumed.reason
                );
                throw new ApiError(
                    401,
                    'OTP not verified or verification session expired',
                    'forgotPasswordSessionExpired'
                );
            }

            // Official Cognito Forgot Password confirm: code + new password together.
            const result =
                await this.studentCognitoClient.confirmForgotPassword(
                    normalizedEmail,
                    consumed.payload.verificationCode,
                    new_password
                );

            return res.status(200).json({ message: result.message }).end();
        } catch (e: any) {
            if (e?.status) {
                return next(
                    new ApiError(
                        e.status,
                        e.message,
                        e.code ||
                            this.getStudentForgotPasswordMessageKey(e.message)
                    )
                );
            }
            return next(e);
        }
    };

    studentLogin = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { email, password } = req.body;

            if (!email || !password) {
                throw new ApiError(400, 'Email and password are required');
            }

            const students = await DB.query(
                `SELECT
                    st.id,
                    st.email,
                    st.phone_number,
                    st.given_name,
                    st.family_name,
                    sc.name AS school_name
                FROM Student AS st
                INNER JOIN School AS sc ON sc.id = st.school_id
                WHERE st.email = :email
                LIMIT 1`,
                { email }
            );

            if (students.length <= 0) {
                throw new ApiError(401, 'Invalid email or password');
            }

            let authData;
            try {
                authData = await this.studentCognitoClient.login(
                    email,
                    password
                );
            } catch (e: any) {
                throw e;
            }

            const authUser = await this.studentCognitoClient.accessToken(
                authData.accessToken
            );
            await this.syncStudentCognitoSub(email, authUser.sub_id);

            const student = students[0];

            return res
                .status(200)
                .json({
                    access_token: authData.accessToken,
                    refresh_token: authData.refreshToken,
                    user: {
                        id: student.id,
                        email: student.email,
                        phone_number: student.phone_number,
                        given_name: student.given_name,
                        family_name: student.family_name,
                    },
                    school_name: student.school_name,
                })
                .end();
        } catch (e: any) {
            if (e?.status === 401) {
                // Add message_key for login failures so client can translate
                return res
                    .status(401)
                    .json({
                        error: e.message,
                        message_key: 'invalidUsernameOrPassword',
                    })
                    .end();
            }
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    studentChangeTemporaryPassword = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { email, temp_password, new_password } = req.body;

            if (!email || !temp_password || !new_password) {
                throw new ApiError(
                    400,
                    'Email, temp password and new password are required'
                );
            }

            const students = await DB.query(
                `SELECT
                    st.id,
                    st.email,
                    st.phone_number,
                    st.given_name,
                    st.family_name,
                    sc.name AS school_name
                FROM Student AS st
                INNER JOIN School AS sc ON sc.id = st.school_id
                WHERE st.email = :email
                LIMIT 1`,
                { email }
            );

            if (students.length <= 0) {
                throw new ApiError(401, 'Invalid email or password');
            }

            const authData = await this.studentCognitoClient.changeTempPassword(
                email,
                temp_password,
                new_password
            );

            const authUser = await this.studentCognitoClient.accessToken(
                authData.accessToken
            );
            await this.syncStudentCognitoSub(email, authUser.sub_id);

            const student = students[0];

            return res
                .status(200)
                .json({
                    access_token: authData.accessToken,
                    refresh_token: authData.refreshToken,
                    user: {
                        id: student.id,
                        email: student.email,
                        phone_number: student.phone_number,
                        given_name: student.given_name,
                        family_name: student.family_name,
                    },
                    school_name: student.school_name,
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    syncStudentCognitoSub = async (email: string, cognitoSubId: string) => {
        if (!cognitoSubId) {
            return;
        }

        await DB.execute(
            `UPDATE Student
             SET cognito_sub_id = :cognito_sub_id
             WHERE email = :email
               AND (cognito_sub_id IS NULL OR cognito_sub_id = '')`,
            {
                email,
                cognito_sub_id: cognitoSubId,
            }
        );
    };

    studentRefreshToken = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { refresh_token } = req.body;
            const authData =
                await this.studentCognitoClient.refreshToken(refresh_token);

            return res
                .status(200)
                .json({
                    access_token: authData.accessToken,
                    refresh_token: refresh_token,
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    refreshToken = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { refresh_token } = req.body;
            const authData =
                await this.cognitoClient.refreshToken(refresh_token);

            return res
                .status(200)
                .json({
                    access_token: authData.accessToken,
                    refresh_token: refresh_token,
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    changeTemporaryPassword = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const { phone_number, temp_password, new_password, token } =
                req.body;
            const normalizedToken = this.normalizeToken(token);
            const authData = await this.cognitoClient.changeTempPassword(
                phone_number,
                temp_password,
                new_password
            );

            const parents = await DB.query(
                `SELECT
                pa.id,pa.email,pa.phone_number,
                pa.given_name,pa.family_name,
                sc.name AS school_name
            FROM Parent AS pa
            INNER JOIN School AS sc ON sc.id = pa.school_id
            WHERE pa.phone_number = :phone_number`,
                {
                    phone_number: phone_number.slice(1),
                }
            );

            if (parents.length <= 0) {
                throw new ApiError(401, 'Invalid phone number or password');
            }

            const parent = parents[0];

            try {
                if (this.isValidDeviceToken(normalizedToken)) {
                    await DB.execute(
                        `UPDATE Parent SET arn = :arn WHERE id = :id;`,
                        {
                            id: parent.id,
                            arn: normalizedToken,
                        }
                    );
                }
            } catch (error) {
                console.error('Error during updating device token:', error);
            }

            return res
                .status(200)
                .json({
                    access_token: authData.accessToken,
                    refresh_token: authData.refreshToken,
                    user: {
                        id: parent.id,
                        email: parent.email,
                        phone_number: parent.phone_number,
                        given_name: parent.given_name,
                        family_name: parent.family_name,
                    },
                    school_name: parent.school_name,
                })
                .end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    verifyOtp = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { phone_number, code, session, token } = req.body;
            const normalizedToken = this.normalizeToken(token);

            let formattedPhoneNumber = phone_number.startsWith('+')
                ? phone_number
                : `+${phone_number}`;

            const authData = await this.cognitoClient.respondToAuthChallenge(
                formattedPhoneNumber,
                code,
                session
            );

            const parents = await DB.query(
                `SELECT
                pa.id,pa.email,pa.phone_number,
                pa.given_name,pa.family_name,
                sc.name AS school_name
            FROM Parent AS pa
            INNER JOIN School AS sc ON sc.id = pa.school_id
            WHERE pa.phone_number = :phone_number`,
                {
                    phone_number: formattedPhoneNumber.slice(1),
                }
            );

            if (parents.length <= 0) {
                // Note: Auth success but user not found in DB
                // In production might want to handle differently
                throw new ApiError(401, 'User not found in database');
            }

            const parent = parents[0];

            try {
                if (this.isValidDeviceToken(normalizedToken)) {
                    await DB.execute(
                        `UPDATE Parent SET last_login_at = NOW(), arn = :arn WHERE id = :id;`,
                        {
                            id: parent.id,
                            arn: normalizedToken,
                        }
                    );
                } else {
                    await DB.execute(
                        `UPDATE Parent SET last_login_at = NOW() WHERE id = :id;`,
                        { id: parent.id }
                    );
                }
            } catch (error) {
                console.error('Error during updating device token:', error);
            }

            return res
                .status(200)
                .json({
                    access_token: authData.accessToken,
                    refresh_token: authData.refreshToken,
                    user: {
                        id: parent.id,
                        email: parent.email,
                        phone_number: parent.phone_number,
                        given_name: parent.given_name,
                        family_name: parent.family_name,
                    },
                    school_name: parent.school_name,
                })
                .end();
        } catch (e: any) {
            if (e?.status === 401 && e?.session) {
                // Wrong OTP but retries allowed — return new session to client
                return res
                    .status(401)
                    .json({ error: e.message, session: e.session });
            }
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };
}

export default MobileAuthModuleController;
