import express from 'express';
import request from 'supertest';
import {
    createOtpIdentifierKey,
    createOtpSendLimiter,
    OTP_SEND_MAX,
} from '../src/middlewares/otpSendLimiter';

describe('OTP message send rate limit', () => {
    test('shares a phone bucket across send routes and client IPs', async () => {
        const limiter = createOtpSendLimiter({
            scope: 'phone-send-test',
            identifierField: 'phone_number',
            identifierType: 'phone',
        });
        const app = express();
        app.set('trust proxy', true);
        app.use(express.json());
        let sendCount = 0;
        const send = (_req: express.Request, res: express.Response) => {
            sendCount++;
            res.sendStatus(200);
        };
        app.post('/login', limiter, send);
        app.post('/recovery', limiter, send);

        for (let i = 0; i < OTP_SEND_MAX; i++) {
            const route = i % 2 === 0 ? '/login' : '/recovery';
            await request(app)
                .post(route)
                .set('X-Forwarded-For', `198.51.100.${i + 1}`)
                .send({ phone_number: '+998 (90) 123-45-67' })
                .expect(200);
        }

        const blocked = await request(app)
            .post('/login')
            .set('X-Forwarded-For', '203.0.113.99')
            .send({ phone_number: '998901234567' });

        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toBe('too_many_otp_send_requests');
        expect(blocked.body.message_key).toBe('tooManyAttempts');
        expect(sendCount).toBe(OTP_SEND_MAX);

        await request(app)
            .post('/login')
            .send({ phone_number: '+998901234568' })
            .expect(200);
        expect(sendCount).toBe(OTP_SEND_MAX + 1);
    });

    test('normalizes email identifiers and hides PII in the rate-limit key', async () => {
        const limiter = createOtpSendLimiter({
            scope: 'email-send-test',
            identifierField: 'email',
            identifierType: 'email',
        });
        const app = express();
        app.use(express.json());
        let sendCount = 0;
        const send = (_req: express.Request, res: express.Response) => {
            sendCount++;
            res.sendStatus(200);
        };
        app.post('/login-initiate', limiter, send);
        app.post('/recovery', limiter, send);

        for (let i = 0; i < OTP_SEND_MAX; i++) {
            const route = i % 2 === 0 ? '/login-initiate' : '/recovery';
            await request(app)
                .post(route)
                .send({ email: '  Parent@Example.com ' })
                .expect(200);
        }
        const blocked = await request(app)
            .post('/login-initiate')
            .send({ email: 'parent@example.COM' });

        expect(blocked.status).toBe(429);
        expect(sendCount).toBe(OTP_SEND_MAX);
        await request(app)
            .post('/recovery')
            .send({ email: 'different@example.com' })
            .expect(200);

        const key = createOtpIdentifierKey(
            'email-send-test',
            'email',
            'parent@example.com'
        );
        expect(key).not.toContain('parent@example.com');
        expect(key).toMatch(/^email-send-test:[a-f0-9]{64}$/);
    });
});
