/**
 * PA-26: Post API IDOR protection regression tests.
 *
 * The admin user is in school 1. Every Post row in the mocked DB belongs to
 * school 2, so any endpoint that reaches another school's data must answer
 * 404 and must not read or write the sub-resources.
 */
import request from 'supertest';
import createApp from '../src/createApp';

jest.mock('../src/middlewares/auth', () => {
    const actual = jest.requireActual('../src/middlewares/auth');
    const { createMockVerifyToken } = require('./helpers/mockAuth');
    return {
        ...actual,
        verifyToken: createMockVerifyToken({ school_id: 1 }),
    };
});

jest.mock('../src/middlewares/mobileAuth', () => {
    const actual = jest.requireActual('../src/middlewares/mobileAuth');
    return {
        ...actual,
        verifyToken: jest.fn((req: any, _res: any, next: any) => {
            req.user = { id: 7, school_id: 1 };
            req.token = 'test-token';
            next();
        }),
    };
});

jest.mock('../src/utils/db-client', () => ({
    __esModule: true,
    default: {
        query: jest.fn(async () => []),
        execute: jest.fn(async () => ({ insertId: 1 })),
    },
}));

jest.mock('../src/utils/s3-client', () => ({
    Images3Client: {
        uploadFile: jest.fn(async () => true),
        deleteFile: jest.fn(async () => true),
    },
}));

const DB = require('../src/utils/db-client').default;

const allSql = (): string[] => [
    ...DB.query.mock.calls.map((c: any[]) => String(c[0])),
    ...DB.execute.mock.calls.map((c: any[]) => String(c[0])),
];

describe('PA-26 Post API IDOR protection', () => {
    const app = createApp();

    beforeEach(() => {
        DB.query.mockReset();
        DB.execute.mockReset();
        // Default: post lookup scoped by school finds nothing (foreign post)
        DB.query.mockImplementation(async () => []);
        DB.execute.mockImplementation(async () => ({ insertId: 1 }));
    });

    describe('admin post sub-resources of a foreign post return 404', () => {
        const readCases = [
            '/admin-panel/post/10/students',
            '/admin-panel/post/10/student/2',
            '/admin-panel/post/10/groups',
            '/admin-panel/post/10/group/20',
            '/admin-panel/post/10/group/20/student/2',
        ];

        test.each(readCases)('GET %s', async url => {
            const res = await request(app).get(url);

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('post_not_found');
            // Only the scoped post lookup ran; no student/parent data was read
            const sql = allSql();
            expect(sql).toHaveLength(1);
            expect(sql[0]).toMatch(/FROM Post/);
            expect(sql[0]).toMatch(/school_id = :school_id/);
            expect(DB.query.mock.calls[0][1]).toEqual({
                id: 10,
                school_id: 1,
            });
        });

        const writeCases = [
            '/admin-panel/post/10/groups/20',
            '/admin-panel/post/10/students/2',
            '/admin-panel/post/10/parents/2',
        ];

        test.each(writeCases)('POST %s does not reset push', async url => {
            const res = await request(app).post(url);

            expect(res.status).toBe(404);
            expect(DB.execute).not.toHaveBeenCalled();
        });
    });

    describe('admin post sub-resources of an own post still work', () => {
        const ownPost = {
            id: 10,
            title: 't',
            description: 'd',
            priority: 'low',
            audience: 'parents',
            image: null,
            admin_id: 1,
            school_id: 1,
        };

        test('GET /:id/students returns data for own post', async () => {
            DB.query.mockImplementation(async (sql: string) => {
                if (/FROM Post\b/.test(sql) && /school_id/.test(sql)) {
                    return [ownPost];
                }
                return [];
            });

            const res = await request(app).get(
                '/admin-panel/post/10/students'
            );

            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty('students');
        });

        test('POST /:id/parents/:pid resets push for own post', async () => {
            DB.query.mockImplementation(async (sql: string) =>
                /FROM Post\b/.test(sql) ? [ownPost] : []
            );

            const res = await request(app).post(
                '/admin-panel/post/10/parents/2'
            );

            expect(res.status).toBe(200);
            expect(res.body.message).toBe('notificationReSent');
            expect(DB.execute).toHaveBeenCalledTimes(1);
        });

        test('group endpoints look the group up within the school', async () => {
            DB.query.mockImplementation(async (sql: string) =>
                /FROM Post\b/.test(sql) ? [ownPost] : []
            );

            const res = await request(app).get(
                '/admin-panel/post/10/group/20'
            );

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('Group not found');
            const groupCall = DB.query.mock.calls.find((c: any[]) =>
                /FROM StudentGroup WHERE id = \?/.test(String(c[0]))
            );
            expect(groupCall[0]).toMatch(/school_id = \?/);
            expect(groupCall[1]).toEqual([20, 1]);
        });
    });

    describe('recipients are restricted to the admin school', () => {
        test('POST /create scopes students and groups by school', async () => {
            const res = await request(app)
                .post('/admin-panel/post/create')
                .send({
                    title: 'T',
                    description: 'D',
                    priority: 'high',
                    students: [2],
                    groups: [20],
                });

            expect(res.status).toBe(200);

            const studentCall = DB.query.mock.calls.find((c: any[]) =>
                /FROM Student AS st WHERE st.id IN/.test(String(c[0]))
            );
            expect(studentCall[0]).toMatch(/st.school_id = :school_id/);
            expect(studentCall[1]).toEqual({ students: [2], school_id: 1 });

            const groupCall = DB.query.mock.calls.find((c: any[]) =>
                /FROM StudentGroup WHERE id IN \(:ids\)/.test(String(c[0]))
            );
            expect(groupCall[1]).toEqual({ ids: [20], school_id: 1 });

            // Foreign group was dropped, so no members were loaded
            const memberCall = DB.query.mock.calls.find((c: any[]) =>
                /FROM GroupMember/.test(String(c[0]))
            );
            expect(memberCall).toBeUndefined();
        });

        test('PUT /:id/sender drops students and groups of other schools', async () => {
            DB.query.mockImplementation(async (sql: string) => {
                if (/FROM Post\b/.test(sql)) {
                    return [
                        {
                            id: 5,
                            audience: 'parents',
                            school_id: 1,
                        },
                    ];
                }
                if (/SELECT id FROM Student WHERE id IN/.test(sql)) {
                    return [{ id: 1 }]; // only student 1 is in school 1
                }
                return [];
            });

            const res = await request(app)
                .put('/admin-panel/post/5/sender')
                .send({ students: [1, 2], groups: [20] });

            expect(res.status).toBe(200);

            const insert = DB.execute.mock.calls
                .map((c: any[]) => String(c[0]))
                .find((sql: string) =>
                    /INSERT IGNORE INTO PostStudent/.test(sql)
                );
            expect(insert).toMatch(/\(5, 1\)/);
            expect(insert).not.toMatch(/\(5, 2\)/);

            const groupInsert = DB.execute.mock.calls
                .map((c: any[]) => String(c[0]))
                .find((sql: string) => /INTO GroupPost/.test(sql));
            expect(groupInsert).toBeUndefined();
        });
    });

    describe('mobile GET /posts/:id marks only the caller row as viewed', () => {
        test('update is scoped by post, student and parent', async () => {
            DB.query.mockImplementation(async (sql: string) =>
                /FROM PostParent as pp/.test(sql)
                    ? [{ id: 5, post_id: 5, images: null }]
                    : []
            );

            const res = await request(app)
                .get('/mobile/posts/5')
                .send({ student_id: 1 });

            expect(res.status).toBe(200);

            const update = DB.execute.mock.calls.find((c: any[]) =>
                /UPDATE PostParent/.test(String(c[0]))
            );
            expect(update[0]).toMatch(/ps.post_id = :post_id/);
            expect(update[0]).toMatch(/pp.parent_id = :parent_id/);
            expect(update[0]).not.toMatch(/WHERE id = :post_id/);
            expect(update[1]).toEqual({
                post_id: '5',
                student_id: 1,
                parent_id: 7,
            });
        });
    });
});
