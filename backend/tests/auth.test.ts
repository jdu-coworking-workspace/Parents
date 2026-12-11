import request from 'supertest';
import createApp from '../src/createApp';

jest.mock('../src/utils/db-client', () => ({
    __esModule: true,
    default: {
        query: jest.fn(async () => []),
        execute: jest.fn(async () => ({ insertId: 1 })),
    },
}));

describe('Auth middleware and test endpoint hardening', () => {
    const app = createApp();
    const DB = require('../src/utils/db-client').default;

    beforeEach(() => {
        jest.clearAllMocks();
        DB.query.mockResolvedValue([]);
    });

    test('GET /__test/protected is not mounted and returns 404', async () => {
        const res = await request(app)
            .get('/__test/protected')
            .set('x-test-auth', '1');

        expect(res.status).toBe(404);
    });

    test('x-test-auth header does not bypass authentication even in NODE_ENV=test', async () => {
        const res = await request(app)
            .get('/admin-panel/form/count')
            .set('x-test-auth', '1');

        expect(res.status).toBe(401);
        expect(res.body).toEqual({
            error: 'Access token is missing or invalid.',
        });
    });

    test('rejects malformed Authorization header with 401', async () => {
        const res = await request(app)
            .get('/admin-panel/form/count')
            .set('Authorization', 'Basic invalid-token');

        expect(res.status).toBe(401);
        expect(res.body).toEqual({
            error: 'Access token is missing or invalid.',
        });
    });

    test('allows authenticated admin request with valid Bearer token in test env', async () => {
        DB.query
            .mockResolvedValueOnce([
                {
                    id: 1,
                    email: 'firdavsgaybullayev22@gmail.com',
                    school_id: 1,
                },
            ])
            .mockResolvedValueOnce([{ total: 3 }]);

        const res = await request(app)
            .get('/admin-panel/form/count')
            .set('Authorization', 'Bearer mockAccessToken');

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ form_count: 3 });
    });
});
