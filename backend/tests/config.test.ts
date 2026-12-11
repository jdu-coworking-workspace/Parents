describe('Config and MockCognito production guards', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        jest.resetModules();
        process.env = { ...originalEnv };
        delete process.env.AWS_LAMBDA_FUNCTION_NAME;
        delete process.env.AWS_EXECUTION_ENV;
    });

    afterAll(() => {
        process.env = originalEnv;
    });

    test.each(['true', '1', 'TRUE'])(
        'throws in production when USE_MOCK_COGNITO=%s',
        value => {
            process.env.NODE_ENV = 'production';
            process.env.USE_MOCK_COGNITO = value;

            expect(() => {
                require('../src/config');
            }).toThrow(/USE_MOCK_COGNITO=true is forbidden/);
        }
    );

    test.each(['prod', 'staging', 'PRODUCTION', ''])(
        'throws when NODE_ENV="%s" is invalid',
        invalidEnv => {
            process.env.NODE_ENV = invalidEnv;
            process.env.USE_MOCK_COGNITO = 'false';

            expect(() => {
                require('../src/config');
            }).toThrow(/Invalid NODE_ENV/);
        }
    );

    test.each(['yes', 'flase', 'on'])(
        'throws when USE_MOCK_COGNITO="%s" is not a valid boolean',
        invalidBool => {
            process.env.NODE_ENV = 'production';
            process.env.USE_MOCK_COGNITO = invalidBool;

            expect(() => {
                require('../src/config');
            }).toThrow(/not a valid boolean/);
        }
    );

    test('throws in AWS Lambda runtime when NODE_ENV is missing', () => {
        process.env.AWS_LAMBDA_FUNCTION_NAME = 'ParentsAdminAPI';
        delete process.env.NODE_ENV;
        process.env.USE_MOCK_COGNITO = 'false';

        expect(() => {
            require('../src/config');
        }).toThrow(/NODE_ENV must be explicitly set to "production"/);
    });

    test.each(['development', 'test'])(
        'throws in AWS Lambda runtime when NODE_ENV="%s"',
        nonProdEnv => {
            process.env.AWS_LAMBDA_FUNCTION_NAME = 'ParentsAdminAPI';
            process.env.NODE_ENV = nonProdEnv;
            process.env.USE_MOCK_COGNITO = 'false';

            expect(() => {
                require('../src/config');
            }).toThrow(/Unsafe NODE_ENV/);
        }
    );

    test('loads config successfully when NODE_ENV=production and USE_MOCK_COGNITO=false', () => {
        process.env.AWS_LAMBDA_FUNCTION_NAME = 'ParentsAdminAPI';
        process.env.NODE_ENV = 'production';
        process.env.USE_MOCK_COGNITO = 'false';
        process.env.RATE_LIMIT_DYNAMODB_TABLE = 'parents-api-rate-limits';

        const { config } = require('../src/config');
        expect(config.NODE_ENV).toBe('production');
        expect(config.USE_MOCK_COGNITO).toBe(false);
    });

    test('requires a shared rate-limit table in production', () => {
        process.env.NODE_ENV = 'production';
        process.env.USE_MOCK_COGNITO = 'false';
        delete process.env.RATE_LIMIT_DYNAMODB_TABLE;

        expect(() => require('../src/config')).toThrow(
            /RATE_LIMIT_DYNAMODB_TABLE must be set in production/
        );
    });

    test('caps configured PER_PAGE at 100', () => {
        process.env.NODE_ENV = 'test';
        process.env.PER_PAGE = '500';

        const { config } = require('../src/config');
        expect(config.PER_PAGE).toBe(100);
    });

    test('MockCognitoClient methods throw in production environment', async () => {
        process.env.NODE_ENV = 'production';
        process.env.USE_MOCK_COGNITO = 'false';
        process.env.RATE_LIMIT_DYNAMODB_TABLE = 'parents-api-rate-limits';

        const {
            MockCognitoClient,
        } = require('../src/utils/mock-cognito-client');

        await expect(
            MockCognitoClient.accessToken('mockAccessToken')
        ).rejects.toThrow(/MockCognitoClient cannot be used in production/);

        await expect(
            MockCognitoClient.login('user@example.com', 'password')
        ).rejects.toThrow(/MockCognitoClient cannot be used in production/);
    });
});
