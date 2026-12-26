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

            const res = await request(app).get('/admin-panel/post/10/students');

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

            const res = await request(app).get('/admin-panel/post/10/group/20');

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
        // Ownership check helper: school 1 owns only the IDs listed here
        const ownedBySchool1 =
            (owned: { student?: number[]; group?: number[] }) =>
            async (sql: string, params: any) => {
                if (/FROM Post\b/.test(sql) && /school_id/.test(sql)) {
                    return [{ id: 5, audience: 'parents', school_id: 1 }];
                }
                if (
                    /SELECT id FROM Student WHERE id IN \(:ids\) AND school_id = :school_id/.test(
                        sql
                    )
                ) {
                    return params.ids
                        .filter((id: number) => owned.student?.includes(id))
                        .map((id: number) => ({ id }));
                }
                if (
                    /SELECT id FROM StudentGroup WHERE id IN \(:ids\) AND school_id = :school_id/.test(
                        sql
                    )
                ) {
                    return params.ids
                        .filter((id: number) => owned.group?.includes(id))
                        .map((id: number) => ({ id }));
                }
                return [];
            };

        test('POST /create scopes students and groups by school', async () => {
            DB.query.mockImplementation(
                ownedBySchool1({ student: [2], group: [20] })
            );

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

            const memberCall = DB.query.mock.calls.find((c: any[]) =>
                /FROM GroupMember/.test(String(c[0]))
            );
            expect(memberCall[0]).toMatch(/st.school_id = :school_id/);
            expect(memberCall[1]).toEqual({ groups: [20], school_id: 1 });
        });

        test.each([
            ['student', { students: [2], groups: [] }, 'student_not_found'],
            ['group', { students: [], groups: [20] }, 'group_not_found'],
        ])(
            'POST /create rejects a %s of another school before writing',
            async (_kind, recipients, error) => {
                DB.query.mockImplementation(ownedBySchool1({}));

                const res = await request(app)
                    .post('/admin-panel/post/create')
                    .send({
                        title: 'T',
                        description: 'D',
                        priority: 'high',
                        ...recipients,
                    });

                expect(res.status).toBe(404);
                expect(res.body.error).toBe(error);
                expect(res.body.details).toBeUndefined();
                expect(DB.execute).not.toHaveBeenCalled();
            }
        );

        test('PUT /:id/sender rejects students of other schools before changing anything', async () => {
            DB.query.mockImplementation(ownedBySchool1({ student: [1] }));

            const res = await request(app)
                .put('/admin-panel/post/5/sender')
                .send({ students: [1, 2], groups: [] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('student_not_found');
            const writes = allSql().filter(sql =>
                /^\s*(INSERT|DELETE|START TRANSACTION)/i.test(sql)
            );
            expect(writes).toEqual([]);
        });

        test('PUT /:id/sender rejects groups of other schools', async () => {
            DB.query.mockImplementation(ownedBySchool1({ student: [1] }));

            const res = await request(app)
                .put('/admin-panel/post/5/sender')
                .send({ students: [1], groups: [20] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('group_not_found');
            expect(DB.execute).not.toHaveBeenCalled();
        });

        test('PUT /:id/sender inserts own recipients with school-scoped SQL', async () => {
            DB.query.mockImplementation(
                ownedBySchool1({ student: [1], group: [20] })
            );

            const res = await request(app)
                .put('/admin-panel/post/5/sender')
                .send({ students: [1], groups: [20] });

            expect(res.status).toBe(200);

            const find = (re: RegExp) =>
                DB.query.mock.calls.find((c: any[]) => re.test(String(c[0])));

            const studentInsert = find(
                /INSERT INTO PostStudent \(post_id, student_id\)\s+SELECT/
            );
            expect(studentInsert[0]).toMatch(/st.school_id = :school_id/);
            expect(studentInsert[0]).toMatch(/po.school_id = :school_id/);
            expect(studentInsert[1]).toEqual({
                post_id: 5,
                student_ids: [1],
                school_id: 1,
            });

            const memberInsert = find(
                /INSERT INTO PostStudent \(post_id, student_id, group_id\)/
            );
            expect(memberInsert[0]).toMatch(/sg.school_id = :school_id/);
            expect(memberInsert[0]).toMatch(/st.school_id = :school_id/);
            expect(memberInsert[1]).toEqual({
                post_id: 5,
                group_ids: [20],
                school_id: 1,
            });

            const parentInsert = DB.execute.mock.calls.find((c: any[]) =>
                /INSERT IGNORE INTO PostParent/.test(String(c[0]))
            );
            expect(parentInsert[0]).toMatch(/pa.school_id = \?/);
            expect(parentInsert[1]).toEqual([5, 1, 1]);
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
