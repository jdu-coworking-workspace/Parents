import { createHash } from 'crypto';
import request from 'supertest';
import serverless from 'serverless-http';
import App from '../src/utils/app';
import { errorHandler } from '../src/middlewares/errorHandler';
import {
    MySQLRateLimitStore,
    RateLimitDatabase,
} from '../src/utils/mysql-rate-limit-store';
import { createRateLimiter } from '../src/utils/rate-limiter';
import { handleImageUpload } from '../src/utils/image-upload';

interface StoredCounter {
    total_hits: number;
    reset_time_ms: number;
}

function createFakeRateLimitDatabase() {
    const items = new Map<string, StoredCounter>();
    const database: RateLimitDatabase = {
        query: async (
            sql: string,
            params: Array<string | number> = []
        ): Promise<unknown> => {
            if (sql.includes('INSERT INTO `ApiRateLimitCounter`')) {
                const id = String(params[0]);
                const resetTimeMs = Number(params[1]);
                const now = Number(params[2]);
                const current = items.get(id);
                items.set(
                    id,
                    !current || current.reset_time_ms <= now
                        ? { total_hits: 1, reset_time_ms: resetTimeMs }
                        : {
                              total_hits: current.total_hits + 1,
                              reset_time_ms: current.reset_time_ms,
                          }
                );
                return { affectedRows: 1 };
            }

            if (sql.startsWith('SELECT total_hits')) {
                const id = String(params[0]);
                const current = items.get(id);
                if (
                    current &&
                    (!sql.includes('reset_time_ms > ?') ||
                        current.reset_time_ms > Number(params[1]))
                ) {
                    return [current];
                }
                return [];
            }

            if (sql.startsWith('UPDATE `ApiRateLimitCounter`')) {
                const id = String(params[0]);
                const current = items.get(id);
                if (current && current.reset_time_ms > Number(params[1])) {
                    current.total_hits = Math.max(0, current.total_hits - 1);
                }
                return { affectedRows: current ? 1 : 0 };
            }

            if (sql.startsWith('DELETE FROM `ApiRateLimitCounter`')) {
                if (sql.includes('reset_time_ms <= ?')) {
                    const now = Number(params[0]);
                    for (const [id, counter] of items) {
                        if (counter.reset_time_ms <= now) items.delete(id);
                    }
                } else {
                    items.delete(String(params[0]));
                }
                return { affectedRows: 1 };
            }

            throw new Error(`Unexpected rate-limit SQL: ${sql}`);
        },
    };

    return { items, database };
}

describe('API security controls', () => {
    test('uses API Gateway sourceIp and ignores client-supplied X-Forwarded-For', async () => {
        const app = new App([]).app;
        app.use(
            createRateLimiter('gateway-ip-test', {
                windowMs: 60_000,
                max: 2,
                message: { error: 'too_many_requests' },
            })
        );
        app.get('/__test/client-ip', (req, res) => res.json({ ip: req.ip }));
        const handler = serverless(app);

        expect(app.get('trust proxy')).toBe(false);

        const invoke = (forwardedFor: string) =>
            handler(
                {
                    version: '2.0',
                    routeKey: 'GET /__test/client-ip',
                    rawPath: '/__test/client-ip',
                    rawQueryString: '',
                    headers: { 'x-forwarded-for': forwardedFor },
                    requestContext: {
                        http: {
                            method: 'GET',
                            path: '/__test/client-ip',
                            sourceIp: '203.0.113.19',
                        },
                    },
                    body: '',
                    isBase64Encoded: false,
                },
                {}
            );
        const first = await invoke('198.51.100.80');
        const second = await invoke('192.0.2.55');
        const third = await invoke('198.51.100.92');
        const firstResponse = first as { statusCode: number; body: string };
        const secondResponse = second as { statusCode: number };
        const thirdResponse = third as { statusCode: number };

        expect(firstResponse.statusCode).toBe(200);
        expect(secondResponse.statusCode).toBe(200);
        expect(thirdResponse.statusCode).toBe(429);
        expect(JSON.parse(firstResponse.body).ip).toBe('203.0.113.19');
    });

    test('rate-limits requests using the trusted client IP', async () => {
        const app = new App([]).app;
        app.use(
            createRateLimiter('security-test', {
                windowMs: 60_000,
                max: 2,
                message: { error: 'too_many_requests' },
            })
        );
        app.get('/__test/limited', (_req, res) => res.sendStatus(200));

        await request(app)
            .get('/__test/limited')
            .set('X-Forwarded-For', '198.51.100.1')
            .expect(200);
        await request(app)
            .get('/__test/limited')
            .set('X-Forwarded-For', '192.0.2.2')
            .expect(200);
        await request(app)
            .get('/__test/limited')
            .set('X-Forwarded-For', '198.51.100.3')
            .expect(429);
    });

    test('rejects JSON request bodies larger than 1 MB with 413', async () => {
        const app = new App([]).app;
        app.post('/__test/body', (_req, res) => res.sendStatus(200));
        app.use(errorHandler);

        const response = await request(app)
            .post('/__test/body')
            .send({ content: 'x'.repeat(1024 * 1024 + 1) });

        expect(response.status).toBe(413);
        expect(response.body.error).toBe('request_too_large');
    });

    test('rejects oversized non-JSON request bodies before route handling', async () => {
        const app = new App([]).app;
        app.post('/__test/raw-body', (_req, res) => res.sendStatus(200));
        app.use(errorHandler);

        const response = await request(app)
            .post('/__test/raw-body')
            .set('Content-Type', 'application/octet-stream')
            .send(Buffer.alloc(12 * 1024 * 1024 + 1));

        expect(response.status).toBe(413);
        expect(response.body.error).toBe('request_too_large');
    });

    test('rejects image uploads larger than 10 MB with 413', async () => {
        const app = new App([]).app;
        app.post('/__test/image', handleImageUpload, (_req, res) =>
            res.sendStatus(200)
        );

        const response = await request(app)
            .post('/__test/image')
            .attach('image', Buffer.alloc(10 * 1024 * 1024 + 1), {
                filename: 'image.png',
                contentType: 'image/png',
            });

        expect(response.status).toBe(413);
    });

    test('shares MySQL counters between store instances without storing raw IPs', async () => {
        const { items, database } = createFakeRateLimitDatabase();
        const firstStore = new MySQLRateLimitStore('api-global', database);
        const secondStore = new MySQLRateLimitStore('api-global', database);

        expect((await firstStore.increment('203.0.113.30')).totalHits).toBe(1);
        expect((await secondStore.increment('203.0.113.30')).totalHits).toBe(2);
        expect([...items.keys()][0]).not.toContain('203.0.113.30');
    });

    test('resets expired MySQL counters on the next request', async () => {
        const { items, database } = createFakeRateLimitDatabase();
        const ip = '203.0.113.31';
        const id = `api-global#${createHash('sha256').update(ip).digest('hex')}`;
        items.set(id, { total_hits: 50, reset_time_ms: Date.now() - 1 });
        const store = new MySQLRateLimitStore('api-global', database);

        expect((await store.increment(ip)).totalHits).toBe(1);
    });
});
