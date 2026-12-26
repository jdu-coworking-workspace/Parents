import request from 'supertest';
import createApp from '../src/createApp';
import { Parent, Student } from '../src/utils/cognito-client';
import { MockCognitoClient } from '../src/utils/mock-cognito-client';

jest.mock('../src/utils/db-client', () => ({
    __esModule: true,
    default: {
        query: jest.fn(),
        execute: jest.fn(),
    },
}));

const DB = require('../src/utils/db-client').default;

describe('mobile authentication message privacy', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('student login initiation returns the same generic response for known and unknown emails', async () => {
        let studentExists = false;
        DB.query.mockImplementation(async (sql: string) => {
            if (sql.includes('FROM Student')) {
                return studentExists
                    ? [{ id: 1, email: 'student@example.com' }]
                    : [];
            }
            return [];
        });
        jest.spyOn(Student, 'resendTemporaryPassword').mockResolvedValue({
            message: 'sent',
        });
        jest.spyOn(
            MockCognitoClient,
            'resendTemporaryPassword'
        ).mockResolvedValue({
            message: 'sent',
        });

        const app = createApp();
        const unknown = await request(app)
            .post('/mobile/student/login-initiate')
            .send({ email: 'student@example.com' });
        studentExists = true;
        const known = await request(app)
            .post('/mobile/student/login-initiate')
            .send({ email: 'student@example.com' });

        expect(unknown.status).toBe(200);
        expect(known.status).toBe(200);
        expect(known.body).toEqual(unknown.body);
        expect(known.body).not.toHaveProperty('email');
        expect(known.body.show_temporary_password_message).toBe(true);
    });

    test('parent password recovery responds generically for unknown and known phone numbers', async () => {
        let parentExists = false;
        DB.query.mockImplementation(async (sql: string) => {
            if (sql.includes('FROM Parent')) {
                return parentExists
                    ? [
                          {
                              phone_number: '998901234567',
                              email: 'parent@example.com',
                          },
                      ]
                    : [];
            }
            return [];
        });
        jest.spyOn(Parent, 'checkUserVerificationStatus').mockResolvedValue({
            phoneVerified: true,
            emailVerified: true,
        });
        jest.spyOn(Parent, 'forgotPassword').mockResolvedValue({
            message: 'sent',
        });
        jest.spyOn(
            MockCognitoClient,
            'checkUserVerificationStatus'
        ).mockResolvedValue({ phoneVerified: true, emailVerified: true });
        jest.spyOn(MockCognitoClient, 'forgotPassword').mockResolvedValue({
            message: 'sent',
        });

        const app = createApp();
        const unknown = await request(app)
            .post('/mobile/forgot-password-initiate')
            .send({ phone_number: '+998901234567' });
        parentExists = true;
        const known = await request(app)
            .post('/mobile/forgot-password-initiate')
            .send({ phone_number: '+998901234567' });

        expect(unknown.status).toBe(200);
        expect(known.status).toBe(200);
        expect(known.body).toEqual(unknown.body);
        expect(known.body).not.toHaveProperty('phone_number');
    });
});
