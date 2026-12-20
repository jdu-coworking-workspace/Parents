// Jest global setup for backend smoke tests.
// IMPORTANT: config is evaluated at import-time, so env must be set here.

process.env.NODE_ENV = 'test';

// Server
process.env.PORT = '0';

// CORS (used by utils/app.ts)
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.ALLOWED_FRONTEND_URLS = 'http://localhost:3000';
process.env.BACKEND_URL = 'http://localhost:3001';

// Pagination
process.env.PER_PAGE = '10';

// AWS (not used by smoke tests but required by config validation)
process.env.SERVICE_REGION = 'us-east-1';
process.env.ACCESS_KEY = 'test';
process.env.SECRET_ACCESS_KEY = 'test';
process.env.BUCKET_ACCESS_KEY = 'test';
process.env.BUCKET_SECRET_ACCESS_KEY = 'test';
process.env.BUCKET_NAME = 'test-bucket';

// Cognito
process.env.COGNITO_DOMAIN = 'https://example.invalid';
process.env.USE_MOCK_COGNITO = 'true';
process.env.PARENT_POOL_ID = 'test-parent-pool';
process.env.PARENT_CLIENT_ID = 'test-parent-client';
process.env.ADMIN_POOL_ID = 'test-admin-pool';
process.env.ADMIN_CLIENT_ID = 'test-admin-client';
process.env.STUDENT_POOL_ID = 'test-student-pool';
process.env.STUDENT_CLIENT_ID = 'test-student-client';

// Password reset tokens (dedicated secret, min 32 chars, must differ from other credentials)
process.env.FORGOT_PASSWORD_RESET_TOKEN_SECRET =
    'test-only-reset-token-secret-0123456789abcdef';

// Database (not used by smoke tests but required by config validation).
// Integration tests (INTEGRATION_DB=1) pass the real connection settings in
// the environment, so only fill in what is missing.
if (process.env.INTEGRATION_DB !== '1') {
    process.env.DB_HOST = 'localhost';
    process.env.DB_USER = 'test';
    process.env.DB_PASSWORD = 'test';
    process.env.DB_NAME = 'test';
}
