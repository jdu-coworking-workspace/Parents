import { NextFunction, Request, Response, Router } from 'express';
import { AuthService } from './auth.service';
import { ExtendedRequest } from '../../middlewares/auth';
import { ApiError } from '../../errors/ApiError';
import { config } from '../../config';
import { createRateLimiter } from '../../utils/rate-limiter';
import { createOtpSendLimiter } from '../../middlewares/otpSendLimiter';
import {
    consumeOAuthAttempt,
    createOAuthAttempt,
} from '../../utils/oauth-store';

// Allowed frontend base URLs for redirects
const DEFAULT_FRONTEND_URL = config.FRONTEND_URL || 'http://localhost:3000';
const VALID_FRONTEND_URLS: string[] = (
    config.ALLOWED_FRONTEND_URLS
        ? config.ALLOWED_FRONTEND_URLS.split(',')
              .map(s => s.trim())
              .filter(Boolean)
        : [DEFAULT_FRONTEND_URL]
) as string[];

const ALLOWED_FRONTEND_ORIGINS: string[] = VALID_FRONTEND_URLS.map(v => {
    try {
        return new URL(v).origin;
    } catch {
        return '';
    }
}).filter(Boolean);

function getAllowedFrontendBase(state: any): string {
    const defaultBase = DEFAULT_FRONTEND_URL;
    const candidate = Array.isArray(state) ? state[0] : state;
    if (typeof candidate !== 'string' || candidate.length === 0) {
        return defaultBase;
    }

    try {
        const parsed = new URL(candidate, defaultBase);
        if (
            (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            ALLOWED_FRONTEND_ORIGINS.includes(parsed.origin)
        ) {
            const idx = ALLOWED_FRONTEND_ORIGINS.indexOf(parsed.origin);
            return VALID_FRONTEND_URLS[idx];
        }
    } catch {
        // ignore and fall back
    }
    return defaultBase;
}

export class AuthController {
    public router: Router = Router();

    private adminLoginLimiter = createRateLimiter('admin-auth-login', {
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 5,
        message: {
            error: 'Too many admin login attempts from this IP, please try again later.',
        },
        standardHeaders: true,
        legacyHeaders: false,
    });

    private adminAuthLimiter = createRateLimiter('admin-auth', {
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 20,
        message: {
            error: 'Too many admin requests from this IP, please try again later.',
        },
        standardHeaders: true,
        legacyHeaders: false,
    });

    private adminForgotPasswordEmailLimiter = createOtpSendLimiter({
        scope: 'admin-auth-email-send',
        identifierField: 'email',
        identifierType: 'email',
    });

    constructor(private service: AuthService) {
        this.initRoutes();
    }

    private initRoutes(): void {
        // Import verifyToken middleware locally to avoid circular dependency
        const { verifyToken } = require('../../middlewares/auth');

        this.router.post('/login', this.adminLoginLimiter, this.login);
        this.router.get('/google', this.adminAuthLimiter, this.googleLogin);
        this.router.get(
            '/google/callback',
            this.adminAuthLimiter,
            this.googleCallback
        );
        this.router.post(
            '/google/exchange',
            this.adminAuthLimiter,
            this.googleExchange
        );
        this.router.get('/user-info', this.adminAuthLimiter, this.userInfo);
        this.router.post(
            '/refresh-token',
            this.adminAuthLimiter,
            this.refreshToken
        );
        this.router.post(
            '/change-temp-password',
            this.adminAuthLimiter,
            this.changeTemporaryPassword
        );
        this.router.get(
            '/protected-route',
            this.adminAuthLimiter,
            verifyToken,
            this.protectedRoute
        );
        this.router.post(
            '/forgot-password-initiate',
            this.adminAuthLimiter,
            this.adminForgotPasswordEmailLimiter,
            this.forgotPasswordInitiate
        );
        this.router.post(
            '/forgot-password-confirm',
            this.adminAuthLimiter,
            this.forgotPasswordConfirm
        );
    }

    login = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const result = await this.service.login(req.body);
            return res.status(200).json(result).end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    refreshToken = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const result = await this.service.refreshToken(req.body);
            return res.status(200).json(result).end();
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
            const result = await this.service.changeTemporaryPassword(req.body);
            return res.status(200).json(result).end();
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    forgotPasswordInitiate = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const result = await this.service.forgotPasswordInitiate(req.body);
            return res.status(200).json(result);
        } catch (e: any) {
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
            const result = await this.service.forgotPasswordConfirm(req.body);
            return res.status(200).json(result);
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    googleLogin = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const cognitoDomain = config.COGNITO_DOMAIN;
            const clientId = config.ADMIN_CLIENT_ID;
            const callbackUrl = `${config.BACKEND_URL}/admin-panel/google/callback`;

            if (!cognitoDomain || !clientId || !config.BACKEND_URL) {
                throw new ApiError(500, 'Cognito configuration missing');
            }

            // Faqat ruxsat etilgan frontend (allowlist), aks holda default
            const frontendBase = getAllowedFrontendBase(req.query.frontend);

            const { state, nonce, codeChallenge } = await createOAuthAttempt(
                'admin',
                frontendBase
            );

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

    googleCallback = async (req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');

        const fail = (base: string, errorKey: string) => {
            const url = new URL('/login', base);
            url.searchParams.set('error', errorKey);
            return res.redirect(url.toString());
        };

        try {
            const { code, state, error } = req.query;

            // 1. state tekshiruvi (bir martalik, DB'da)
            if (typeof state !== 'string' || state.length === 0) {
                console.error('Google callback: state missing');
                return fail(DEFAULT_FRONTEND_URL, 'callback_error');
            }

            const attempt = await consumeOAuthAttempt(state, 'admin');
            if (!attempt) {
                console.error('Google callback: invalid or expired state');
                return fail(DEFAULT_FRONTEND_URL, 'callback_error');
            }

            const base = getAllowedFrontendBase(attempt.frontendBase);

            if (error) {
                console.error('Google OAuth error');
                return fail(base, 'oauth_error');
            }

            if (typeof code !== 'string' || code.length === 0) {
                return fail(base, 'callback_error');
            }

            const redirectUri = `${config.BACKEND_URL}/admin-panel/google/callback`;

            let loginCode: string;
            try {
                loginCode = await this.service.handleGoogleCallback(
                    code,
                    redirectUri,
                    attempt
                );
            } catch (e: any) {
                console.error('Google callback error:', e?.message ?? e);
                return fail(base, 'callback_error');
            }

            // URLda token yo'q, faqat bir martalik kod
            const redirectUrl = new URL('/login', base);
            redirectUrl.searchParams.set('code', loginCode);
            return res.redirect(redirectUrl.toString());
        } catch (e: any) {
            console.error('Google callback error:', e?.message ?? e);
            return fail(DEFAULT_FRONTEND_URL, 'callback_error');
        }
    };

    googleExchange = async (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        try {
            const result = await this.service.exchangeGoogleLoginCode(
                req.body?.code
            );
            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).json(result);
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    userInfo = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const authHeader = req.headers.authorization;

            if (!authHeader || !authHeader.startsWith('Bearer ')) {
                throw new ApiError(401, 'Access token required');
            }

            const accessToken = authHeader.split(' ')[1];
            const result =
                await this.service.getUserInfoByAccessToken(accessToken);

            return res.json(result);
        } catch (e: any) {
            if (e?.status) return next(new ApiError(e.status, e.message));
            return next(e);
        }
    };

    protectedRoute = async (req: ExtendedRequest, res: Response) => {
        return res
            .status(200)
            .json({
                message: 'You have accessed a protected route',
                user: req.user,
            })
            .end();
    };
}
