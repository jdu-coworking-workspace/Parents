import { createHash } from 'crypto';
import request from 'supertest';
import {
    AttributeValue,
    GetItemCommandInput,
    GetItemCommandOutput,
    UpdateItemCommandInput,
    UpdateItemCommandOutput,
    DeleteItemCommandInput,
    DeleteItemCommandOutput,
} from '@aws-sdk/client-dynamodb';
import serverless from 'serverless-http';
import App from '../src/utils/app';
import { errorHandler } from '../src/middlewares/errorHandler';
import {
    DynamoDBRateLimitStore,
    RateLimitDynamoDB,
} from '../src/utils/dynamodb-rate-limit-store';
import { createRateLimiter } from '../src/utils/rate-limiter';
import { handleImageUpload } from '../src/utils/image-upload';

type RateLimitItem = Record<string, AttributeValue>;

function getString(item: RateLimitItem | undefined, name: string): string {
    const attribute = item?.[name];
    return attribute && 'S' in attribute ? (attribute.S ?? '') : '';
}

function getNumber(item: RateLimitItem | undefined, name: string): number {
    const attribute = item?.[name];
    return attribute && 'N' in attribute ? Number(attribute.N) : 0;
}

function createFakeDynamoDB() {
    const items = new Map<string, RateLimitItem>();
    const operations: RateLimitDynamoDB = {
        getItem: async (
            input: GetItemCommandInput
        ): Promise<GetItemCommandOutput> => ({
            Item: items.get(getString(input.Key, 'id')),
            $metadata: {},
        }),
        updateItem: async (
            input: UpdateItemCommandInput
        ): Promise<UpdateItemCommandOutput> => {
            const id = getString(input.Key, 'id');
            const current = items.get(id);
            const values = input.ExpressionAttributeValues ?? {};
            const now = Number(
                values[':nowMs'] && 'N' in values[':nowMs']
                    ? values[':nowMs'].N
                    : 0
            );
            const resetTime = getNumber(current, 'resetTimeMs');

            if (current && resetTime <= now) {
                throw Object.assign(new Error('expired item'), {
                    name: 'ConditionalCheckFailedException',
                });
            }

            const item: RateLimitItem = {
                id: { S: id },
                totalHits: {
                    N: String(getNumber(current, 'totalHits') + 1),
                },
                resetTimeMs: current?.resetTimeMs ?? values[':resetTimeMs']!,
                expiresAt: current?.expiresAt ?? values[':expiresAt']!,
            };
            items.set(id, item);
            return { Attributes: item, $metadata: {} };
        },
        deleteItem: async (
            input: DeleteItemCommandInput
        ): Promise<DeleteItemCommandOutput> => {
            const id = getString(input.Key, 'id');
            const current = items.get(id);
            const now = Number(
                input.ExpressionAttributeValues?.[':nowMs'] &&
                    'N' in input.ExpressionAttributeValues[':nowMs']
                    ? input.ExpressionAttributeValues[':nowMs'].N
                    : 0
            );
            if (current && getNumber(current, 'resetTimeMs') > now) {
                throw Object.assign(new Error('active item'), {
                    name: 'ConditionalCheckFailedException',
                });
            }
            items.delete(id);
            return { $metadata: {} };
        },
    };

    return { items, operations };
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

    test('shares counters between store instances and does not store raw IPs', async () => {
        const { items, operations } = createFakeDynamoDB();
        const firstStore = new DynamoDBRateLimitStore(
            'rate-limits',
            'api-global',
            operations
        );
        const secondStore = new DynamoDBRateLimitStore(
            'rate-limits',
            'api-global',
            operations
        );

        expect((await firstStore.increment('203.0.113.30')).totalHits).toBe(1);
        expect((await secondStore.increment('203.0.113.30')).totalHits).toBe(2);
        expect([...items.keys()][0]).not.toContain('203.0.113.30');
    });

    test('resets expired shared counters even before DynamoDB TTL cleanup', async () => {
        const { items, operations } = createFakeDynamoDB();
        const ip = '203.0.113.31';
        const id = `api-global#${createHash('sha256').update(ip).digest('hex')}`;
        items.set(id, {
            id: { S: id },
            totalHits: { N: '50' },
            resetTimeMs: { N: String(Date.now() - 1) },
            expiresAt: { N: String(Math.floor(Date.now() / 1000) + 60) },
        });
        const store = new DynamoDBRateLimitStore(
            'rate-limits',
            'api-global',
            operations
        );

        expect((await store.increment(ip)).totalHits).toBe(1);
    });
});
