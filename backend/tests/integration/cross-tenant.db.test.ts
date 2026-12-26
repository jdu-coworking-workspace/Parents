/**
 * Issue #851: cross-tenant isolation against a real MySQL/MariaDB database.
 *
 * Skipped unless INTEGRATION_DB=1. The database must already hold the schema
 * from database.sql, and its name must end in `_test` or `_it` because every
 * test wipes and re-seeds the tables. See README "Integration tests".
 *
 * Seed: school 1 (the admin's) and school 2 (another tenant).
 *   Students  101 A-1, 102 A-2, 103 SHARED (school 1) | 201 B-1, 202 SHARED (school 2)
 *   Parents   11, 12 (school 1)                        | 21 (school 2)
 *   Groups    31 (school 1, member 102)                | 41 (school 2, member 201)
 *   Links     11-101, 12-102, and a legacy bad link 21-101 (school 2 parent
 *             on a school 1 student) that must never be used.
 */
import request from 'supertest';

const runIntegration = process.env.INTEGRATION_DB === '1';
const describeDb = runIntegration ? describe : describe.skip;

jest.mock('../../src/middlewares/auth', () => {
    const actual = jest.requireActual('../../src/middlewares/auth');
    const { createMockVerifyToken } = require('../helpers/mockAuth');
    return {
        ...actual,
        verifyToken: createMockVerifyToken({ id: 1, school_id: 1 }),
    };
});

let mockCognitoSeq = 0;
jest.mock('../../src/utils/mock-cognito-client', () => ({
    MockCognitoClient: {
        register: jest.fn(async () => ({
            sub_id: `it-sub-${++mockCognitoSeq}`,
        })),
        delete: jest.fn(async () => undefined),
        resendTemporaryPassword: jest.fn(async () => ({ message: 'ok' })),
    },
}));

jest.mock('../../src/utils/s3-client', () => ({
    Images3Client: {
        uploadFile: jest.fn(async () => true),
        deleteFile: jest.fn(async () => true),
    },
}));

describeDb('Issue #851 cross-tenant isolation (real database)', () => {
    // Loaded lazily so the skipped suite never opens a connection
    let app: any;
    let DB: any;
    let MockCognitoClient: any;

    const rows = async (sql: string, params?: any): Promise<any[]> =>
        (await DB.query(sql, params)) as any[];

    const links = async (table: string, where: string, params: any) =>
        rows(`SELECT * FROM ${table} WHERE ${where} ORDER BY id`, params);

    const seed = async () => {
        await DB.query('SET FOREIGN_KEY_CHECKS = 0');
        for (const table of [
            'PostParent',
            'PostStudent',
            'GroupPost',
            'PostImage',
            'Post',
            'scheduledPostRecievers',
            'scheduledPost',
            'GroupMember',
            'StudentGroup',
            'StudentParent',
            'Parent',
            'Student',
            'Admin',
            'School',
        ]) {
            await DB.query(`DELETE FROM ${table}`);
        }
        await DB.query('SET FOREIGN_KEY_CHECKS = 1');

        await DB.query(
            `INSERT INTO School (id, name, contact_email) VALUES
             (1, 'School A', 'a@example.com'), (2, 'School B', 'b@example.com')`
        );
        await DB.query(
            `INSERT INTO Admin (id, cognito_sub_id, email, phone_number, given_name, family_name, permissions, school_id) VALUES
             (1, 'admin-a', 'admin-a@example.com', '100', 'A', 'Admin', JSON_OBJECT(), 1),
             (2, 'admin-b', 'admin-b@example.com', '200', 'B', 'Admin', JSON_OBJECT(), 2)`
        );
        await DB.query(
            `INSERT INTO Student (id, email, phone_number, given_name, family_name, student_number, school_id) VALUES
             (101, 's101@a.example', '9101', 'S', '101', 'A-1', 1),
             (102, 's102@a.example', '9102', 'S', '102', 'A-2', 1),
             (103, 's103@a.example', '9103', 'S', '103', 'SHARED', 1),
             (201, 's201@b.example', '9201', 'S', '201', 'B-1', 2),
             (202, 's202@b.example', '9202', 'S', '202', 'SHARED', 2)`
        );
        await DB.query(
            `INSERT INTO Parent (id, cognito_sub_id, email, phone_number, given_name, family_name, school_id) VALUES
             (11, 'p11', 'p11@a.example', '998900000011', 'P', '11', 1),
             (12, 'p12', 'p12@a.example', '998900000012', 'P', '12', 1),
             (21, 'p21', 'p21@b.example', '998900000021', 'P', '21', 2)`
        );
        await DB.query(
            `INSERT INTO StudentGroup (id, name, school_id) VALUES
             (31, 'Group A', 1), (41, 'Group B', 2)`
        );
        await DB.query(
            `INSERT INTO GroupMember (group_id, student_id) VALUES (31, 102), (41, 201)`
        );
        await DB.query(
            `INSERT INTO StudentParent (parent_id, student_id) VALUES
             (11, 101), (12, 102), (21, 101)`
        );
    };

    beforeAll(async () => {
        const dbName = String(
            process.env.DB_DATABASE || process.env.DB_NAME || ''
        );
        if (!/(_test|_it)$/.test(dbName)) {
            throw new Error(
                `Refusing to wipe database "${dbName}": integration DB name must end in _test or _it`
            );
        }

        DB = require('../../src/utils/db-client').default;
        app = require('../../src/createApp').default();
        MockCognitoClient =
            require('../../src/utils/mock-cognito-client').MockCognitoClient;

        await DB.query(
            `CREATE TABLE IF NOT EXISTS scheduledPost (
                id int NOT NULL AUTO_INCREMENT,
                title varchar(255) NOT NULL,
                description text NOT NULL,
                priority enum('low','medium','high') NOT NULL DEFAULT 'low',
                audience enum('parents','students') NOT NULL DEFAULT 'parents',
                image varchar(255) DEFAULT NULL,
                admin_id int NOT NULL,
                school_id int NOT NULL,
                scheduled_at datetime NOT NULL,
                created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
                edited_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id)
            )`
        );
        await DB.query(
            `CREATE TABLE IF NOT EXISTS scheduledPostRecievers (
                id int NOT NULL AUTO_INCREMENT,
                scheduled_post_id int NOT NULL,
                group_id int DEFAULT NULL,
                student_id int DEFAULT NULL,
                PRIMARY KEY (id)
            )`
        );
    });

    beforeAll(async () => {
        // database.sql lags behind the code: the code reads
        // Student.last_login_at, which the schema file does not create
        const [column] = await rows(
            `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_NAME = 'Student'
               AND COLUMN_NAME = 'last_login_at'`
        );
        if (!Number(column.n)) {
            await DB.query(
                'ALTER TABLE Student ADD COLUMN last_login_at datetime NULL'
            );
        }
    });

    beforeEach(async () => {
        await seed();
        MockCognitoClient.register.mockClear();
    });

    afterAll(async () => {
        if (DB) await DB.closeConnection();
    });

    // ==================== Groups ====================

    describe('groups', () => {
        test('school A admin cannot add a school B student to their group', async () => {
            const res = await request(app)
                .put('/admin-panel/group/31')
                .send({ name: 'Renamed', students: [101, 201] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('student_not_found');
            expect(JSON.stringify(res.body)).not.toContain('s201@b.example');

            const members = await links('GroupMember', 'group_id = :g', {
                g: 31,
            });
            expect(members.map(m => m.student_id)).toEqual([102]);
            const [group] = await rows(
                'SELECT name FROM StudentGroup WHERE id = 31'
            );
            expect(group.name).toBe('Group A');
        });

        test('own students replace the group members', async () => {
            const res = await request(app)
                .put('/admin-panel/group/31')
                .send({ name: 'Group A', students: [101, 103] });

            expect(res.status).toBe(200);
            const members = await links('GroupMember', 'group_id = :g', {
                g: 31,
            });
            expect(members.map(m => m.student_id).sort()).toEqual([101, 103]);
        });

        test('a group cannot be created with a school B student', async () => {
            const res = await request(app)
                .post('/admin-panel/group/create')
                .send({ name: 'New group', students: [201] });

            expect(res.status).toBe(404);
            expect(
                await rows(
                    "SELECT id FROM StudentGroup WHERE name = 'New group'"
                )
            ).toEqual([]);
        });

        test('a school B group is not visible', async () => {
            const res = await request(app).get('/admin-panel/group/41');
            expect(res.status).toBe(404);
        });
    });

    // ==================== Parents ====================

    describe('parents', () => {
        test('a school B student cannot be linked to a school A parent', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/12/students')
                .send({ students: [102, 201] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('student_not_found');
            const current = await links('StudentParent', 'parent_id = :p', {
                p: 12,
            });
            expect(current.map(l => l.student_id)).toEqual([102]);
        });

        test('own students are linked to the parent', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/12/students')
                .send({ students: [102, 103] });

            expect(res.status).toBe(200);
            const current = await links('StudentParent', 'parent_id = :p', {
                p: 12,
            });
            expect(current.map(l => l.student_id).sort()).toEqual([102, 103]);
        });

        test('a school B parent cannot be changed', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/21/students')
                .send({ students: [101] });

            expect(res.status).toBe(404);
        });

        test('creating a parent with a school B student creates nothing', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/create')
                .send({ phone_number: '998900000099', students: [201] });

            expect(res.status).toBe(404);
            expect(MockCognitoClient.register).not.toHaveBeenCalled();
            expect(
                await rows(
                    "SELECT id FROM Parent WHERE phone_number = '998900000099'"
                )
            ).toEqual([]);
        });

        test('creating a parent with own students links them', async () => {
            const res = await request(app)
                .post('/admin-panel/parent/create')
                .send({ phone_number: '998900000098', students: [103] });

            expect(res.status).toBe(200);
            const parentId = res.body.parent.id;
            const [parent] = await rows(
                'SELECT school_id FROM Parent WHERE id = :id',
                { id: parentId }
            );
            expect(parent.school_id).toBe(1);
            const current = await links('StudentParent', 'parent_id = :p', {
                p: parentId,
            });
            expect(current.map(l => l.student_id)).toEqual([103]);
        });

        test('parent detail never lists students of another school', async () => {
            // Legacy bad link inside the parent's list: parent 11 -> student 201
            await DB.query(
                'INSERT INTO StudentParent (parent_id, student_id) VALUES (11, 201)'
            );

            const res = await request(app).get('/admin-panel/parent/11');

            expect(res.status).toBe(200);
            expect(JSON.stringify(res.body)).not.toContain('s201@b.example');
        });

        test('CSV create links only student_numbers of the own school', async () => {
            const csv =
                'email,phone_number,given_name,family_name,student_numbers\n' +
                'csv@a.example,998900000097,C,Sv,"B-1,SHARED"\n';

            const res = await request(app)
                .post('/admin-panel/parent/upload')
                .field('action', 'create')
                .attach('file', Buffer.from(csv), {
                    filename: 'parents.csv',
                    contentType: 'text/csv',
                });

            expect(res.status).toBe(200);
            const [parent] = await rows(
                "SELECT id, school_id FROM Parent WHERE phone_number = '998900000097'"
            );
            expect(parent.school_id).toBe(1);
            const current = await links('StudentParent', 'parent_id = :p', {
                p: parent.id,
            });
            // B-1 is school 2 only; SHARED resolves to the school 1 student
            expect(current.map(l => l.student_id)).toEqual([103]);
        });

        test('CSV update replaces links within the own school', async () => {
            const csv =
                'email,phone_number,given_name,family_name,student_numbers\n' +
                'p11@a.example,998900000011,P,11,"A-2,B-1"\n';

            const res = await request(app)
                .post('/admin-panel/parent/upload')
                .field('action', 'update')
                .attach('file', Buffer.from(csv), {
                    filename: 'parents.csv',
                    contentType: 'text/csv',
                });

            expect(res.status).toBe(200);
            const current = await links('StudentParent', 'parent_id = :p', {
                p: 11,
            });
            expect(current.map(l => l.student_id)).toEqual([102]);
        });
    });

    // ==================== Students ====================

    describe('students', () => {
        test('a school B parent cannot be linked to a school A student', async () => {
            const res = await request(app)
                .post('/admin-panel/student/102/parents')
                .send({ parents: [12, 21] });

            expect(res.status).toBe(404);
            expect(res.body.error).toBe('parent_not_found');
            const current = await links('StudentParent', 'student_id = :s', {
                s: 102,
            });
            expect(current.map(l => l.parent_id)).toEqual([12]);
        });

        test('own parents replace the links and drop the legacy foreign one', async () => {
            const res = await request(app)
                .post('/admin-panel/student/101/parents')
                .send({ parents: [11, 12] });

            expect(res.status).toBe(200);
            const current = await links('StudentParent', 'student_id = :s', {
                s: 101,
            });
            expect(current.map(l => l.parent_id).sort()).toEqual([11, 12]);
        });

        test('student detail never lists parents of another school', async () => {
            const res = await request(app).get('/admin-panel/student/101');

            expect(res.status).toBe(200);
            const parentIds = res.body.parents.map((p: any) => p.id);
            expect(parentIds).toEqual([11]);
            expect(JSON.stringify(res.body)).not.toContain('p21@b.example');
        });

        test('creating a student with a school B parent creates nothing', async () => {
            const res = await request(app)
                .post('/admin-panel/student/create')
                .send({
                    email: 'new@a.example',
                    phone_number: '9199',
                    given_name: 'New',
                    family_name: 'Student',
                    student_number: '777',
                    parents: [21],
                });

            expect(res.status).toBe(404);
            expect(
                await rows(
                    "SELECT id FROM Student WHERE email = 'new@a.example'"
                )
            ).toEqual([]);
        });
    });

    // ==================== Posts ====================

    describe('posts', () => {
        const createPost = (body: object) =>
            request(app)
                .post('/admin-panel/post/create')
                .send({
                    title: 'T',
                    description: 'D',
                    priority: 'low',
                    ...body,
                });

        test.each([
            ['student', { students: [201] }],
            ['group', { groups: [41] }],
        ])(
            'a post to a school B %s is rejected and nothing is stored',
            async (_kind, body) => {
                const res = await createPost(body);

                expect(res.status).toBe(404);
                expect(await rows('SELECT id FROM Post')).toEqual([]);
            }
        );

        test('recipients and their parents stay inside the school', async () => {
            const res = await createPost({ students: [101], groups: [31] });

            expect(res.status).toBe(200);
            const postId = res.body.post.id;

            const students = await rows(
                'SELECT student_id, group_id FROM PostStudent WHERE post_id = :p ORDER BY student_id',
                { p: postId }
            );
            expect(students).toEqual([
                { student_id: 101, group_id: null },
                { student_id: 102, group_id: 31 },
            ]);

            const parents = await rows(
                `SELECT pp.parent_id FROM PostParent pp
                 INNER JOIN PostStudent ps ON ps.id = pp.post_student_id
                 WHERE ps.post_id = :p ORDER BY pp.parent_id`,
                { p: postId }
            );
            // Legacy link 21-101 is ignored
            expect(parents.map(p => p.parent_id)).toEqual([11, 12]);
        });

        test('updating senders rejects a school B student and keeps the old ones', async () => {
            const created = await createPost({ students: [101] });
            const postId = created.body.post.id;

            const res = await request(app)
                .put(`/admin-panel/post/${postId}/sender`)
                .send({ students: [102, 201], groups: [] });

            expect(res.status).toBe(404);
            const students = await rows(
                'SELECT student_id FROM PostStudent WHERE post_id = :p',
                { p: postId }
            );
            expect(students.map(s => s.student_id)).toEqual([101]);
        });

        test('updating senders stores own students, group members and parents', async () => {
            const created = await createPost({ students: [103] });
            const postId = created.body.post.id;

            const res = await request(app)
                .put(`/admin-panel/post/${postId}/sender`)
                .send({ students: [101], groups: [31] });

            expect(res.status).toBe(200);
            const students = await rows(
                'SELECT student_id, group_id FROM PostStudent WHERE post_id = :p ORDER BY student_id',
                { p: postId }
            );
            expect(students).toEqual([
                { student_id: 101, group_id: null },
                { student_id: 102, group_id: 31 },
            ]);
            const groups = await rows(
                'SELECT group_id FROM GroupPost WHERE post_id = :p',
                { p: postId }
            );
            expect(groups.map(g => g.group_id)).toEqual([31]);
            const parents = await rows(
                `SELECT pp.parent_id FROM PostParent pp
                 INNER JOIN PostStudent ps ON ps.id = pp.post_student_id
                 WHERE ps.post_id = :p ORDER BY pp.parent_id`,
                { p: postId }
            );
            expect(parents.map(p => p.parent_id)).toEqual([11, 12]);
        });

        test('linking a parent syncs only own posts and own parents', async () => {
            const {
                syncronizePosts,
            } = require('../../src/utils/messageHelper');
            const created = await createPost({ students: [103] });
            const postId = created.body.post.id;
            await DB.query(
                'INSERT INTO StudentParent (parent_id, student_id) VALUES (21, 103), (12, 103)'
            );

            await syncronizePosts(21, 103, 1); // foreign parent: no effect
            await syncronizePosts(12, 103, 1);

            const parents = await rows(
                `SELECT pp.parent_id FROM PostParent pp
                 INNER JOIN PostStudent ps ON ps.id = pp.post_student_id
                 WHERE ps.post_id = :p`,
                { p: postId }
            );
            expect(parents.map(p => p.parent_id)).toEqual([12]);
        });
    });

    // ==================== Scheduled posts ====================

    describe('scheduled posts', () => {
        test('stored foreign receivers are never delivered', async () => {
            await DB.query(
                `INSERT INTO scheduledPost (id, title, description, priority, audience, admin_id, school_id, scheduled_at)
                 VALUES (1, 'S', 'D', 'low', 'parents', 1, 1, '2020-01-01 00:00:00')`
            );
            // Receivers saved before the fix may point to another school
            await DB.query(
                `INSERT INTO scheduledPostRecievers (scheduled_post_id, group_id, student_id) VALUES
                 (1, NULL, 101), (1, NULL, 201), (1, 31, NULL), (1, 41, NULL)`
            );

            const {
                ScheduleRepository,
            } = require('../../src/modules/schedule/schedule.repository');
            const {
                ScheduleService,
            } = require('../../src/modules/schedule/schedule.service');
            await new ScheduleService(
                new ScheduleRepository()
            ).createPlannedMessages();

            const [post] = await rows('SELECT id, school_id FROM Post');
            expect(post.school_id).toBe(1);
            const students = await rows(
                'SELECT student_id FROM PostStudent WHERE post_id = :p ORDER BY student_id',
                { p: post.id }
            );
            expect(students.map(s => s.student_id)).toEqual([101, 102]);
            const parents = await rows(
                `SELECT pp.parent_id FROM PostParent pp
                 INNER JOIN PostStudent ps ON ps.id = pp.post_student_id
                 WHERE ps.post_id = :p ORDER BY pp.parent_id`,
                { p: post.id }
            );
            expect(parents.map(p => p.parent_id)).toEqual([11, 12]);
        });
    });

    // ==================== Repository guards ====================

    describe('repository relationship methods require the school', () => {
        test('foreign IDs are never inserted, whatever the caller passes', async () => {
            const {
                groupRepository,
            } = require('../../src/modules/group/group.repository');
            const {
                parentRepository,
            } = require('../../src/modules/parent/parent.repository');
            const {
                studentRepository,
            } = require('../../src/modules/student/student.repository');

            await groupRepository.attachStudents(31, [201], 1);
            await groupRepository.attachStudents(41, [101], 1);
            await parentRepository.attachStudents(21, [103], 1);
            await parentRepository.attachStudents(12, [201], 1);
            await studentRepository.attachParents(103, [21], 1);
            await studentRepository.attachParents(201, [12], 1);

            expect(
                await links(
                    'GroupMember',
                    'group_id = 31 AND student_id = 201',
                    {}
                )
            ).toEqual([]);
            expect(
                await links(
                    'GroupMember',
                    'group_id = 41 AND student_id = 101',
                    {}
                )
            ).toEqual([]);
            expect(
                await links(
                    'StudentParent',
                    '(parent_id = 21 AND student_id = 103) OR (parent_id = 12 AND student_id = 201)',
                    {}
                )
            ).toEqual([]);
        });

        test('update and delete do not touch another school', async () => {
            const {
                parentRepository,
            } = require('../../src/modules/parent/parent.repository');
            const {
                groupRepository,
            } = require('../../src/modules/group/group.repository');

            await parentRepository.update(21, 1, {
                email: 'hacked@example.com',
                given_name: 'X',
                family_name: 'X',
            });
            await parentRepository.delete(21, 1);
            await groupRepository.update({
                id: 41,
                school_id: 1,
                name: 'Hacked',
                sub_group_id: null,
            });
            await groupRepository.delete(41, 1);

            const [parent] = await rows(
                'SELECT email FROM Parent WHERE id = 21'
            );
            expect(parent.email).toBe('p21@b.example');
            const [group] = await rows(
                'SELECT name FROM StudentGroup WHERE id = 41'
            );
            expect(group.name).toBe('Group B');
            expect(
                await links('GroupMember', 'group_id = 41', {})
            ).toHaveLength(1);
        });
    });
});
