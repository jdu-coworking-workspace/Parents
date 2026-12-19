import request from 'supertest';

import createApp from '../src/createApp';
import DB from '../src/utils/db-client';

jest.mock('../src/middlewares/auth', () => {
    const actual = jest.requireActual('../src/middlewares/auth');
    const { createMockVerifyToken } = require('./helpers/mockAuth');
    return {
        ...actual,
        verifyToken: createMockVerifyToken(),
    };
});

jest.mock('../src/utils/db-client', () => ({
    __esModule: true,
    default: {
        query: jest.fn(async (sql: string) => {
            const normalizedSql = sql.toLowerCase();
            if (normalizedSql.includes('count(*) as total')) {
                return [{ total: 0 }];
            }
            return [];
        }),
        execute: jest.fn(async () => ({ insertId: 1 })),
    },
}));

describe('backend smoke tests', () => {
    const app = createApp();

    test('GET /health returns ok', async () => {
        const res = await request(app).get('/health');
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('status', 'ok');
        expect(res.body).toHaveProperty('time');
    });

    test('CORS preflight allows configured origin', async () => {
        const origin = process.env.FRONTEND_URL as string;
        const res = await request(app)
            .options('/health')
            .set('Origin', origin)
            .set('Access-Control-Request-Method', 'GET');

        expect(res.status).toBe(204);
        expect(res.headers['access-control-allow-origin']).toBe(origin);
    });

    test('CORS preflight blocks unknown origin', async () => {
        const res = await request(app)
            .options('/health')
            .set('Origin', 'https://blocked.example')
            .set('Access-Control-Request-Method', 'GET');

        expect(res.status).toBe(500);
        expect(res.body).toEqual(
            expect.objectContaining({
                success: false,
                error: 'internal_server_error',
                statusCode: 500,
            })
        );
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    test('GET /__test/protected returns 404 (not mounted in app)', async () => {
        const res = await request(app).get('/__test/protected');
        expect(res.status).toBe(404);
    });

    test('DB-backed endpoint returns stable shape (form count)', async () => {
        const res = await request(app).get('/admin-panel/form/count');

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ form_count: 0 });
    });

    test('CSV template endpoint returns a CSV file', async () => {
        const res = await request(app).get('/admin-panel/student/template');

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(res.headers['content-disposition']).toContain('attachment');
    });

    test('Parent CSV template endpoint returns a CSV file', async () => {
        const res = await request(app).get('/admin-panel/parent/template');

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(res.headers['content-disposition']).toContain('attachment');
    });

    test('Schedule list endpoint returns stable shape', async () => {
        const res = await request(app).get('/admin-panel/schedule/list');

        expect(res.status).toBe(200);
        expect(res.body).toEqual(
            expect.objectContaining({
                scheduledPosts: expect.any(Array),
                pagination: expect.any(Object),
            })
        );
    });

    test('Schedule list caps requested page size at 100 records', async () => {
        const res = await request(app).get(
            '/admin-panel/schedule/list?perPage=10000'
        );

        expect(res.status).toBe(200);
        expect(res.body.pagination.per_page).toBe(100);
    });

    test('Group list all option remains capped and paginates at 100 records', async () => {
        const res = await request(app).get(
            '/admin-panel/group/list?all=true&page=2'
        );

        expect(res.status).toBe(200);
        expect(res.body.pagination).toEqual(
            expect.objectContaining({
                current_page: 2,
                per_page: 100,
            })
        );
    });

    test('Group ID lookup rejects more than 100 IDs', async () => {
        const res = await request(app)
            .post('/admin-panel/group/ids')
            .send({
                groupIds: Array.from({ length: 101 }, (_, index) => index + 1),
            });

        expect(res.status).toBe(400);
        expect(res.body.error).toBe('too_many_ids');
    });

    test.each([
        '/admin-panel/student/export',
        '/admin-panel/parent/export',
        '/admin-panel/group/export',
        '/admin-panel/admin/export',
    ])('%s rejects exports exceeding 100 records', async endpoint => {
        (DB.query as jest.Mock).mockResolvedValueOnce(
            Array.from({ length: 101 }, () => ({}))
        );

        const res = await request(app).get(endpoint);

        expect(res.status).toBe(413);
        expect(res.body.error).toBe('too_many_records');
    });
});
