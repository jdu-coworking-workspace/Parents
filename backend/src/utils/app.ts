import express from 'express';
import { Application } from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { config, MAX_REQUEST_BODY_BYTES } from '../config';
import { createRateLimiter } from './rate-limiter';
import { ApiError } from '../errors/ApiError';

const allowedOrigins: (string | RegExp)[] = [
    config.FRONTEND_URL,
    /^https:\/\/.*\.d2hff850x2l8tj\.amplifyapp\.com$/,
];
class App {
    public app: Application;

    constructor(routes: any[]) {
        this.app = express();
        // serverless-http maps API Gateway's event sourceIp to remoteAddress.
        // Do not trust X-Forwarded-For: clients can supply that header themselves.
        this.app.set('trust proxy', false);

        this.app.use(
            cors({
                origin: function (origin, callback) {
                    if (!origin) return callback(null, true); // allow server-to-server or tools

                    const isAllowed = allowedOrigins.some(allowed =>
                        typeof allowed === 'string'
                            ? allowed === origin
                            : allowed?.test(origin)
                    );

                    if (isAllowed) {
                        callback(null, true);
                    } else {
                        callback(new Error('Not allowed by CORS'));
                    }
                },
                methods: 'GET,HEAD,PUT,POST,PATCH,DELETE',
                credentials: true,
                optionsSuccessStatus: 204,
                exposedHeaders: ['Content-Disposition'],
            })
        );

        this.app.use(morgan('dev'));

        this.app.use(
            createRateLimiter('api-global', {
                windowMs: 15 * 60 * 1000,
                max: 300,
                message: { error: 'too_many_requests' },
                skip: req => req.method === 'OPTIONS',
            })
        );

        this.app.use((req, _res, next) => {
            const contentLength = req.get('content-length');
            if (
                contentLength !== undefined &&
                Number(contentLength) > MAX_REQUEST_BODY_BYTES
            ) {
                req.once('end', () =>
                    next(new ApiError(413, 'request_too_large'))
                );
                req.once('error', next);
                req.resume();
                return;
            }
            return next();
        });

        const defaultJsonParser = express.json({ limit: '1mb' });
        this.app.use((req, res, next) => {
            if (
                req.method === 'POST' &&
                req.path.replace(/\/+$/, '') === '/admin-panel/post/image'
            ) {
                return next();
            }
            return defaultJsonParser(req, res, next);
        });
        this.app.use(express.urlencoded({ extended: false, limit: '1mb' }));

        // Keep probes in the global API rate limit while returning without DB access.
        this.app.get('/health', (_req, res) => {
            res.json({ status: 'ok', time: new Date().toISOString() });
        });

        routes.forEach(route => {
            if (route.path) {
                this.app.use(route.path, route.router);
            } else {
                this.app.use(route.router);
            }
        });
    }

    public listen() {
        if (config.NODE_ENV !== 'production') {
            this.app.listen(config.PORT, () => {
                console.log(`http://127.0.0.1:${config.PORT}/`);
            });
        }

        return this.app;
    }
}

export default App;
