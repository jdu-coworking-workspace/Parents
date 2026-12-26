/**
 * Issue #851: cross-tenant (school) isolation.
 *
 * The admin belongs to school 1. The mocked DB knows which IDs belong to
 * school 1; every other ID (99) belongs to another school. Relationship
 * endpoints must reject foreign IDs before anything is written, and every
 * relationship insert must be scoped by school_id in SQL.
 */
import request from 'supertest';
import createApp from '../src/createApp';

jest.mock('../src/middlewares/auth', () => {
    const actual = jest.requireActual('../src/middlewares/auth');
    const { createMockVerifyToken } = require('./helpers/mockAuth');
    return {
        ...actual,
        verifyToken: createMockVerifyToken({ id: 1, school_id: 1 }),
    };
});

jest.mock('../src/utils/db-client', () => ({
    __esModule: true,
    default: {
        query: jest.fn(),
        execute: jest.fn(),
        beginTransaction: jest.fn(async () => ({})),
        commitTransaction: jest.fn(async () => undefined),
        rollbackTransaction: jest.fn(async () => undefined),
        queryWithConnection: jest.fn(),
        executeWithConnection: jest.fn(),
    },
}));

jest.mock('../src/utils/mock-cognito-client', () => ({
    MockCognitoClient: {
        register: jest.fn(async () => ({ sub_id: 'sub-new' })),
        delete: jest.fn(async () => undefined),
        resendTemporaryPassword: jest.fn(async () => ({ message: 'ok' })),
    },
}));

jest.mock('../src/utils/s3-client', () => ({
    Images3Client: {
        uploadFile: jest.fn(async () => true),
        deleteFile: jest.fn(async () => true),
    },
}));

const DB = require('../src/utils/db-client').default;
const { MockCognitoClient } = require('../src/utils/mock-cognito-client');

const SCHOOL = 1;
const FOREIGN = 99;

// IDs owned by school 1
const OWNED: Record<string, number[]> = {
    Student: [1, 2],
    Parent: [10, 11],
    StudentGroup: [20],
};

type Call = { sql: string; params: any };

const calls = (): Call[] => [
    ...DB.query.mock.calls.map((c: any[]) => ({
        sql: String(c[0]),
        params: c[1],
    })),
    ...DB.execute.mock.calls.map((c: any[]) => ({
        sql: String(c[0]),
        params: c[1],
    })),
    ...DB.queryWithConnection.mock.calls.map((c: any[]) => ({
        sql: String(c[1]),
        params: c[2],
    })),
    ...DB.executeWithConnection.mock.calls.map((c: any[]) => ({
        sql: String(c[1]),
        params: c[2],
    })),
];

const writes = (): Call[] =>
    calls().filter(c =>
        /^\s*(INSERT|UPDATE|DELETE|START TRANSACTION)/i.test(c.sql)
    );

const findCall = (re: RegExp): Call | undefined =>
    calls().find(c => re.test(c.sql));

/**
 * Fake DB: answers ownership checks and the single-row lookups used by the
 * services. Everything else returns an empty result.
 */
const fakeQuery = async (sql: string, params: any = {}) => {
    const owned = sql.match(
        /^SELECT id FROM (Student|Parent|StudentGroup) WHERE id IN \(:ids\) AND school_id = :school_id$/
    );
    if (owned) {
        if (Number(params.school_id) !== SCHOOL) return [];
        return params.ids
            .filter((id: number) => OWNED[owned[1]].includes(id))
            .map((id: number) => ({ id }));
    }
    if (/WHERE sg.id = :id AND sg.school_id = :school_id/.test(sql)) {
        return params.id === 20 && params.school_id === SCHOOL
            ? [{ id: 20, name: 'G', sub_group_id: null }]
            : [];
    }
    if (
        /FROM Parent p\s+WHERE p.id = :id AND p.school_id = :school_id/.test(
            sql
        )
    ) {
        return Number(params.id) === 10
            ? [{ id: 10, email: null, phone_number: '998900000010' }]
            : [];
    }
    if (/FROM Student\s+WHERE id = :id AND school_id = :school_id/.test(sql)) {
        return params.id === 1 ? [{ id: 1, email: 's1@example.com' }] : [];
    }
    return [];
};

describe('Issue #851 cross-tenant isolation', () => {
    const app = createApp();

    beforeEach(() => {
        DB.query.mockReset();
        DB.execute.mockReset();
        DB.queryWithConnection.mockReset();
        DB.executeWithConnection.mockReset();
        DB.query.mockImplementation(fakeQuery);
        DB.execute.mockImplementation(async () => ({
            insertId: 500,
            affectedRows: 1,
        }));
        DB.queryWithConnection.mockImplementation(
            async (_c: any, sql: string, p: any) => fakeQuery(sql, p)
        );
        DB.executeWithConnection.mockImplementation(async () => ({
            insertId: 600,
        }));
        MockCognitoClient.register.mockClear();
        MockCognitoClient.delete.mockClear();
    });

    describe('groups', () => {
        test('school A admin cannot add a school B student to their group', async () => {
            const res = await request(app)
                .put('/admin-panel/group/20')
                .send({ name: 'G', students: [1, FOREIGN] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('student_not_found');
            expect(writes()).toEqual([]);
        });

        test('creating a group with a school B student creates nothing', async () => {
            const res = await request(app)
                .post('/admin-panel/group/create')
                .send({ name: 'New', students: [FOREIGN] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('student_not_found');
            expect(writes()).toEqual([]);
        });

        test('own students are added with a school-scoped insert', async () => {
            const res = await request(app)
                .put('/admin-panel/group/20')
                .send({ name: 'G', students: [1, 2] });

            expect(res.status).toBe(200);

            const update = findCall(/UPDATE StudentGroup/);
            expect(update!.sql).toMatch(/school_id = :school_id/);
            expect(update!.params.school_id).toBe(SCHOOL);

            const insert = findCall(/INSERT INTO GroupMember/);
            expect(insert!.sql).toMatch(/sg.school_id = :school_id/);
            expect(insert!.sql).toMatch(/st.school_id = :school_id/);
            expect(insert!.params).toEqual({
                group_id: 20,
                student_ids: [1, 2],
                school_id: SCHOOL,
            });
        });
    });

    describe('parents', () => {
        test('creating a parent with a school B student registers nothing', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/create')
                .send({ phone_number: '998901112233', students: [FOREIGN] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('student_not_found');
            expect(MockCognitoClient.register).not.toHaveBeenCalled();
            expect(writes()).toEqual([]);
        });

        test('school B student cannot be linked to a school A parent', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/10/students')
                .send({ students: [1, FOREIGN] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('student_not_found');
            expect(res.body.details).toBeUndefined();
            expect(writes()).toEqual([]);
        });

        test('a school B parent cannot be changed', async () => {
            const res = await request(app)
                .post(`/admin-panel/parent/${FOREIGN}/students`)
                .send({ students: [1] });

            expect(res.status).toBe(404);
            expect(writes()).toEqual([]);
        });

        test('own students are linked and synced within the school', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/10/students')
                .send({ students: [1] });

            expect(res.status).toBe(200);

            const insert = findCall(/INSERT INTO StudentParent/);
            expect(insert!.sql).toMatch(/pa.school_id = :school_id/);
            expect(insert!.sql).toMatch(/st.school_id = :school_id/);
            expect(insert!.params).toEqual({
                parent_id: 10,
                student_ids: [1],
                school_id: SCHOOL,
            });

            // syncronizePosts checks the link inside the school
            const sync = findCall(
                /FROM StudentParent AS sp\s+INNER JOIN Parent AS pa/
            );
            expect(sync!.sql).toMatch(/pa.school_id = :school_id/);
            expect(sync!.sql).toMatch(/st.school_id = :school_id/);
            expect(sync!.params).toEqual({
                parent_id: 10,
                student_id: 1,
                school_id: SCHOOL,
            });
        });

        test('CSV import only matches student_numbers of the own school', async () => {
            const csv =
                'email,phone_number,given_name,family_name,student_numbers\n' +
                'p@example.com,998901112244,A,B,S-100\n';

            const res = await request(app)
                .post('/admin-panel/parent/upload')
                .field('action', 'create')
                .attach('file', Buffer.from(csv), {
                    filename: 'parents.csv',
                    contentType: 'text/csv',
                });

            expect(res.status).toBe(200);
            const lookup = findCall(
                /FROM Student WHERE student_number IN \(:sns\)/
            );
            expect(lookup!.sql).toMatch(/school_id = :sid/);
            expect(lookup!.params).toEqual({ sns: ['S-100'], sid: SCHOOL });
        });

        test('Kintone import only matches student_numbers of the own school', async () => {
            const originalFetch = (global as any).fetch;
            (global as any).fetch = jest.fn(async () => ({
                ok: true,
                json: async () => ({
                    records: [
                        {
                            email: { value: 'k@example.com' },
                            phone: { value: '998901112255' },
                            sn: { value: 'S-200' },
                        },
                    ],
                }),
            }));

            try {
                const res = await request(app)
                    .post('/admin-panel/parent/kintoneUpload')
                    .send({
                        kintoneSubdomain: 'demo',
                        kintoneDomain: 'cybozu',
                        kintoneToken: 'token-1234567890',
                        email_field: 'email',
                        phone_number_field: 'phone',
                        student_number_field: 'sn',
                    });

                // The student is not found in the own school -> row error
                expect(res.status).toBe(400);
                expect(res.body.errors[0].errors.student_number).toBe(
                    'student_not_found'
                );
                const lookup = findCall(
                    /FROM Student WHERE student_number = :student_number/
                );
                expect(lookup!.sql).toMatch(/school_id = :school_id/);
                expect(lookup!.params).toEqual({
                    student_number: 'S-200',
                    school_id: SCHOOL,
                });
                expect(findCall(/INSERT INTO StudentParent/)).toBeUndefined();
            } finally {
                (global as any).fetch = originalFetch;
            }
        });
    });

    describe('students', () => {
        test('a school B parent cannot be linked to a school A student', async () => {
            const res = await request(app)
                .post('/admin-panel/student/1/parents')
                .send({ parents: [10, FOREIGN] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('parent_not_found');
            expect(res.body.details).toBeUndefined();
            expect(writes()).toEqual([]);
        });

        test('creating a student with a school B parent creates nothing', async () => {
            const res = await request(app)
                .post('/admin-panel/student/create')
                .send({
                    email: 'new@example.com',
                    phone_number: '998901113344',
                    given_name: 'New',
                    family_name: 'Student',
                    student_number: '1234',
                    parents: [FOREIGN],
                });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('parent_not_found');
            expect(writes()).toEqual([]);
        });

        test('own parents are linked with school-scoped SQL', async () => {
            const res = await request(app)
                .post('/admin-panel/student/1/parents')
                .send({ parents: [10, 11] });

            expect(res.status).toBe(200);

            const limitCheck = findCall(
                /COUNT\(sp.student_id\) as student_count/
            );
            expect(limitCheck!.sql).toMatch(/pa.school_id = :school_id/);

            const insert = findCall(/INSERT INTO StudentParent/);
            expect(insert!.sql).toMatch(/st.school_id = :school_id/);
            expect(insert!.sql).toMatch(/pa.school_id = :school_id/);
            expect(insert!.params).toEqual({
                student_id: 1,
                parent_ids: [10, 11],
                school_id: SCHOOL,
            });
        });

        test('a parent at the limit rejects the change without removing links', async () => {
            DB.query.mockImplementation(async (sql: string, params: any) => {
                if (
                    /SELECT parent_id FROM StudentParent WHERE student_id/.test(
                        sql
                    )
                ) {
                    return [{ parent_id: 11 }];
                }
                if (/COUNT\(sp.student_id\) as student_count/.test(sql)) {
                    return [{ id: 10, student_count: 5 }];
                }
                if (
                    /SELECT id, given_name, family_name, email\s+FROM Parent/.test(
                        sql
                    )
                ) {
                    return [
                        {
                            id: 10,
                            given_name: 'P',
                            family_name: 'Ten',
                            email: null,
                        },
                    ];
                }
                return fakeQuery(sql, params);
            });

            const res = await request(app)
                .post('/admin-panel/student/1/parents')
                .send({ parents: [10] });

            expect(res.status).toBe(400);
            expect(res.body.error).toBe('parent_student_limit_exceeded');
            // Only parents of the admin's school can appear in the details
            const detail = findCall(
                /SELECT id, given_name, family_name, email\s+FROM Parent/
            );
            expect(detail!.sql).toMatch(/school_id = :school_id/);
            // The old link (parent 11) was not removed
            expect(writes()).toEqual([]);
        });
    });

    describe('scheduled posts', () => {
        test('stored receivers are re-checked against the post school', async () => {
            const {
                ScheduleRepository,
            } = require('../src/modules/schedule/schedule.repository');
            const {
                ScheduleService,
            } = require('../src/modules/schedule/schedule.service');
            const repository = new ScheduleRepository();
            jest.spyOn(repository, 'findAllScheduled').mockResolvedValue([
                {
                    id: 7,
                    title: 't',
                    description: 'd',
                    priority: 'low',
                    image: null,
                    scheduled_at: new Date(
                        Date.now() - 2 * 24 * 60 * 60 * 1000
                    ),
                    admin_id: 1,
                    school_id: SCHOOL,
                    audience: 'parents',
                },
            ]);
            jest.spyOn(
                repository,
                'findReceiversByScheduledPostId'
            ).mockResolvedValue({
                students: [1, FOREIGN],
                groups: [20],
            });
            DB.query.mockImplementation(async (sql: string) => {
                if (/FROM Student AS st WHERE st.id IN/.test(sql))
                    return [{ id: 1 }];
                if (/FROM GroupMember AS gm/.test(sql)) {
                    return [{ student_id: 2, group_id: 20 }];
                }
                return [];
            });

            await new ScheduleService(repository).createPlannedMessages();

            const students = findCall(/FROM Student AS st WHERE st.id IN/);
            expect(students!.sql).toMatch(/st.school_id = :school_id/);
            expect(students!.params).toEqual({
                students: [1, FOREIGN],
                school_id: SCHOOL,
            });

            const members = findCall(/FROM GroupMember AS gm/);
            expect(members!.sql).toMatch(/sg.school_id = :school_id/);
            expect(members!.sql).toMatch(/st.school_id = :school_id/);

            const parentLookups = calls().filter(c =>
                /FROM StudentParent AS sp\s+INNER JOIN Parent AS pa/.test(c.sql)
            );
            expect(parentLookups).toHaveLength(2);
            for (const lookup of parentLookups) {
                expect(lookup.sql).toMatch(/pa.school_id = :school_id/);
                expect(lookup.params.school_id).toBe(SCHOOL);
            }
        });
    });
});

describe('tenant-guard helpers', () => {
    const { assertOwnedIds, uniqueIds } = require('../src/utils/tenant-guard');

    beforeEach(() => {
        DB.query.mockReset();
        DB.query.mockImplementation(fakeQuery);
    });

    test('uniqueIds removes duplicates and marks invalid values', () => {
        expect(uniqueIds([1, 1, '2'])).toEqual([1, 2]);
        expect(uniqueIds([0, -1, 'x'])).toEqual([NaN]);
        expect(uniqueIds(undefined)).toEqual([]);
    });

    test('empty input needs no query', async () => {
        await expect(assertOwnedIds('student', [], SCHOOL)).resolves.toEqual(
            []
        );
        expect(DB.query).not.toHaveBeenCalled();
    });

    test('duplicates of an owned ID pass', async () => {
        await expect(
            assertOwnedIds('student', [1, 1, 2], SCHOOL)
        ).resolves.toEqual([1, 2]);
    });

    test('an invalid ID fails without a query', async () => {
        await expect(
            assertOwnedIds('parent', [10, 'x'], SCHOOL)
        ).rejects.toMatchObject({
            statusCode: 404,
            message: 'parent_not_found',
        });
        expect(DB.query).not.toHaveBeenCalled();
    });

    test('an ID of another school fails like a missing one', async () => {
        await expect(assertOwnedIds('group', [20], 2)).rejects.toMatchObject({
            statusCode: 404,
            message: 'group_not_found',
        });
    });
});
