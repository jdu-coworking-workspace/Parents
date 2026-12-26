import request from 'supertest';
import createApp from '../src/createApp';

jest.mock('../src/middlewares/auth', () => {
    const actual = jest.requireActual('../src/middlewares/auth');
    const { createMockVerifyToken } = require('./helpers/mockAuth');
    return {
        ...actual,
        verifyToken: createMockVerifyToken(),
    };
});

// Mock DB and S3 to avoid real infrastructure dependencies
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

describe('Post Module Logic Tests', () => {
    const app = createApp();

    describe('POST /admin-panel/post/create', () => {
        const DB = require('../src/utils/db-client').default;

        // The recipients used in these tests belong to the admin's school:
        // the school ownership check finds every requested ID.
        beforeEach(() => {
            DB.query.mockImplementation(async (sql: string, params: any) =>
                /WHERE id IN \(:ids\) AND school_id = :school_id/.test(sql)
                    ? params.ids.map((id: number) => ({ id }))
                    : []
            );
        });

        afterEach(() => {
            DB.query.mockImplementation(async () => []);
        });

        test('Should accept valid base64 image', async () => {
            const res = await request(app)
                .post('/admin-panel/post/create')
                .send({
                    title: 'Test Title',
                    description: 'Test Description',
                    priority: 'high',
                    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
                    students: [1],
                    groups: [],
                });

            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty('post');
            expect(res.body.post).toHaveProperty('id');
        });

        test('Should reject invalid image format with 400', async () => {
            const res = await request(app)
                .post('/admin-panel/post/create')
                .send({
                    title: 'Test Title',
                    description: 'Test Description',
                    priority: 'high',
                    image: 'not-a-base64-string',
                    students: [1],
                    groups: [],
                });

            expect(res.status).toBe(400);
            expect(res.body.error).toBe('invalid_image_format');
        });

        test('Should accept multiple images in images array', async () => {
            const tinyPng =
                'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
            const DB = require('../src/utils/db-client').default;

            const res = await request(app)
                .post('/admin-panel/post/create')
                .send({
                    title: 'Multi Image Title',
                    description: 'Multi Image Description',
                    priority: 'high',
                    images: [tinyPng, tinyPng],
                    students: [1],
                    groups: [],
                });

            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty('post');
            expect(DB.query).toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO PostImage'),
                expect.any(Array)
            );
        });

        test('Should reject more than 10 images', async () => {
            const tinyPng =
                'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

            const res = await request(app)
                .post('/admin-panel/post/create')
                .send({
                    title: 'Too Many Images',
                    description: 'Too Many Images Description',
                    priority: 'high',
                    images: Array(11).fill(tinyPng),
                    students: [1],
                    groups: [],
                });

            expect(res.status).toBe(400);
            expect(res.body.error).toBe('too_many_images');
        });
    });

    describe('PUT /admin-panel/post/:id', () => {
        test('Should remove image when empty string is sent', async () => {
            // Setup: mock findById to return a post with an image
            const DB = require('../src/utils/db-client').default;
            DB.query.mockResolvedValueOnce([
                {
                    id: 1,
                    title: 'Old Title',
                    image: 'existing-image.png',
                    school_id: 1,
                },
            ]);

            const res = await request(app).put('/admin-panel/post/1').send({
                title: 'Updated Title',
                description: 'Updated Description',
                priority: 'medium',
                image: '', // This should trigger removal
            });

            expect(res.status).toBe(200);
            // Verify that execute was called with null for image
            expect(DB.execute).toHaveBeenCalledWith(
                expect.stringContaining('UPDATE Post'),
                expect.objectContaining({ image: null })
            );
        });

        test('Should keep image when same filename is sent', async () => {
            const DB = require('../src/utils/db-client').default;
            DB.query.mockResolvedValueOnce([
                {
                    id: 1,
                    title: 'Old Title',
                    image: 'same-image.png',
                    school_id: 1,
                },
            ]);

            const res = await request(app).put('/admin-panel/post/1').send({
                title: 'Updated Title',
                description: 'Updated Description',
                priority: 'medium',
                image: 'same-image.png',
            });

            expect(res.status).toBe(200);
            expect(DB.execute).toHaveBeenCalledWith(
                expect.stringContaining('UPDATE Post'),
                expect.objectContaining({ image: 'same-image.png' })
            );
        });
    });

    describe('POST /admin-panel/post/image', () => {
        test('Should accept base64 image payloads larger than 1 MB', async () => {
            const largeBase64 = Buffer.alloc(1.5 * 1024 * 1024, 1).toString(
                'base64'
            );
            const res = await request(app)
                .post('/admin-panel/post/image')
                .send({
                    images: [`data:image/jpeg;base64,${largeBase64}`],
                });

            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty('image');
            expect(res.body.images).toHaveLength(1);
        });
    });
});
