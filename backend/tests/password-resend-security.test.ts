/**
 * PA-31: password resend APIs must be scoped to the admin's school and
 * rate limited per authenticated admin.
 *
 * The admin user is in school 1 (id 'test-user').
 */
import request from 'supertest';
import createApp from '../src/createApp';
import { MockCognitoClient } from '../src/utils/mock-cognito-client';
import {
    PASSWORD_RESEND_MAX,
    BULK_PASSWORD_RESEND_MAX,
    BULK_PASSWORD_RESEND_MAX_IDS,
} from '../src/middlewares/passwordResendLimiter';

jest.mock('../src/middlewares/auth', () => {
    const actual = jest.requireActual('../src/middlewares/auth');
    const { createMockVerifyToken } = require('./helpers/mockAuth');
    return {
        ...actual,
        verifyToken: createMockVerifyToken({ school_id: 1 }),
    };
});

jest.mock('../src/utils/db-client', () => ({
    __esModule: true,
    default: {
        query: jest.fn(async () => []),
        execute: jest.fn(async () => ({ insertId: 1 })),
    },
}));

const DB = require('../src/utils/db-client').default;

const ownParent = (id: number) => ({
    id,
    email: `p${id}@example.com`,
    phone_number: '998901234567',
    given_name: 'Own',
    family_name: 'Parent',
    last_login_at: null,
    arn: null,
});

describe('PA-31 password resend security', () => {
    let app: ReturnType<typeof createApp>;
    let resendSpy: jest.SpyInstance;

    beforeEach(() => {
        // Fresh app => fresh rate-limit counters per test
        app = createApp();
        DB.query.mockReset();
        DB.query.mockImplementation(async () => []);
        resendSpy = jest
            .spyOn(MockCognitoClient, 'resendTemporaryPassword')
            .mockResolvedValue({ message: 'ok' } as any);
    });

    afterEach(() => {
        resendSpy.mockRestore();
    });

    describe('school isolation', () => {
        test('single resend of a foreign parent returns 404 and sends nothing', async () => {
            const res = await request(app).post(
                '/admin-panel/parent/10/resend-password'
            );

            expect(res.status).toBe(404);
            expect(res.body).not.toHaveProperty('email');
            expect(resendSpy).not.toHaveBeenCalled();

            const [sql, params] = DB.query.mock.calls[0];
            expect(sql).toMatch(/FROM Parent/);
            expect(sql).toMatch(/p\.school_id = :schoolId/);
            expect(params).toEqual({ parentId: '10', schoolId: 1 });
        });

        test('single resend of own parent sends the password', async () => {
            DB.query.mockImplementationOnce(async () => [ownParent(10)]);

            const res = await request(app).post(
                '/admin-panel/parent/10/resend-password'
            );

            expect(res.status).toBe(200);
            expect(resendSpy).toHaveBeenCalledWith('+998901234567');
        });

        test('bulk resend is scoped to the admin school', async () => {
            // DB only returns rows of school 1; id 11 belongs to another school
            DB.query.mockImplementationOnce(async () => [ownParent(10)]);

            const res = await request(app)
                .post('/admin-panel/parent/bulk-resend-password')
                .send({ parentIds: [10, 11] });

            expect(res.status).toBe(200);
            expect(res.body.successful_count).toBe(1);
            expect(res.body.results.map((r: any) => r.parent_id)).toEqual([10]);
            expect(resendSpy).toHaveBeenCalledTimes(1);

            const [sql, params] = DB.query.mock.calls[0];
            expect(sql).toMatch(/p\.school_id = \?/);
            expect(params).toEqual([10, 11, 1]);
        });

        test('bulk resend with only foreign parents returns 404', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/bulk-resend-password')
                .send({ parentIds: [11, 12] });

            expect(res.status).toBe(404);
            expect(resendSpy).not.toHaveBeenCalled();
        });

        test('bulk resend rejects more than the maximum number of IDs', async () => {
            const parentIds = Array.from(
                { length: BULK_PASSWORD_RESEND_MAX_IDS + 1 },
                (_, i) => i + 1
            );

            const res = await request(app)
                .post('/admin-panel/parent/bulk-resend-password')
                .send({ parentIds });

            expect(res.status).toBe(400);
            expect(DB.query).not.toHaveBeenCalled();
            expect(resendSpy).not.toHaveBeenCalled();
        });
    });

    describe('rate limiting', () => {
        test('single parent resend is limited per admin, ignoring X-Forwarded-For', async () => {
            DB.query.mockImplementation(async () => [ownParent(10)]);

            for (let i = 0; i < PASSWORD_RESEND_MAX; i++) {
                const res = await request(app)
                    .post('/admin-panel/parent/10/resend-password')
                    .set('X-Forwarded-For', `10.0.0.${i + 1}`);
                expect(res.status).toBe(200);
            }

            const blocked = await request(app)
                .post('/admin-panel/parent/10/resend-password')
                .set('X-Forwarded-For', '10.0.1.1');

            expect(blocked.status).toBe(429);
            expect(blocked.body.error).toBe(
                'too_many_password_resend_requests'
            );
            expect(resendSpy).toHaveBeenCalledTimes(PASSWORD_RESEND_MAX);
        });

        test('bulk parent resend is limited per admin', async () => {
            DB.query.mockImplementation(async () => [ownParent(10)]);

            for (let i = 0; i < BULK_PASSWORD_RESEND_MAX; i++) {
                const res = await request(app)
                    .post('/admin-panel/parent/bulk-resend-password')
                    .send({ parentIds: [10] });
                expect(res.status).toBe(200);
            }

            const blocked = await request(app)
                .post('/admin-panel/parent/bulk-resend-password')
                .send({ parentIds: [10] });

            expect(blocked.status).toBe(429);
            expect(resendSpy).toHaveBeenCalledTimes(BULK_PASSWORD_RESEND_MAX);
        });

        test('admin resend is limited per admin', async () => {
            DB.query.mockImplementation(async () => [
                {
                    id: 5,
                    email: 'a@example.com',
                    given_name: 'A',
                    family_name: 'B',
                },
            ]);

            for (let i = 0; i < PASSWORD_RESEND_MAX; i++) {
                const res = await request(app).post(
                    '/admin-panel/admin/5/resend-password'
                );
                expect(res.status).toBe(200);
            }

            const blocked = await request(app).post(
                '/admin-panel/admin/5/resend-password'
            );

            expect(blocked.status).toBe(429);
            expect(resendSpy).toHaveBeenCalledTimes(PASSWORD_RESEND_MAX);
        });
    });
});
