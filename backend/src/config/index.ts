// Centralized configuration with validation
// All env variables should be accessed through this module

interface Config {
    // Server
    PORT: number;
    NODE_ENV: 'development' | 'test' | 'production';

    // CORS
    FRONTEND_URL: string;
    ALLOWED_FRONTEND_URLS: string;

    // Google Login Callback URL (for testing in development)
    BACKEND_URL: string;

    // Pagination
    PER_PAGE: number;
    RATE_LIMIT_DYNAMODB_TABLE: string;

    // AWS
    SERVICE_REGION: string;
    ACCESS_KEY: string;
    SECRET_ACCESS_KEY: string;
    BUCKET_ACCESS_KEY: string;
    BUCKET_SECRET_ACCESS_KEY: string;
    BUCKET_NAME: string;

    // Cognito
    COGNITO_DOMAIN: string;
    STUDENT_COGNITO_DOMAIN?: string;
    USE_MOCK_COGNITO: boolean;

    // Parent Pool
    PARENT_POOL_ID: string;
    PARENT_CLIENT_ID: string;

    // Admin Pool
    ADMIN_POOL_ID: string;
    ADMIN_CLIENT_ID: string;

    // Student Pool
    STUDENT_POOL_ID: string;
    STUDENT_CLIENT_ID: string;

    // Password reset tokens
    FORGOT_PASSWORD_RESET_TOKEN_SECRET: string;

    // Database
    DB_HOST: string;
    DB_PORT?: number;
    DB_DATABASE?: string;
    DB_USER: string;
    DB_PASSWORD: string;
    DB_NAME: string;
}

export const MAX_RECORDS_PER_PAGE = 100;
export const MAX_REQUEST_BODY_BYTES = 12 * 1024 * 1024;

function getEnv(key: string, defaultValue?: string): string {
    const value = process.env[key] ?? defaultValue;
    if (value === undefined) {
        throw new Error(
            `Missing required environment variable: ${key}. Please set it in your environment or .env file.`
        );
    }
    return value;
}

function getEnvAsInt(key: string, defaultValue?: number): number {
    const raw = process.env[key];
    if (raw === undefined) {
        if (defaultValue === undefined) {
            throw new Error(
                `Missing required environment variable: ${key}. Please set it in your environment or .env file.`
            );
        }
        return defaultValue;
    }
    const parsed = parseInt(raw, 10);
    if (isNaN(parsed)) {
        throw new Error(
            `Environment variable ${key}="${raw}" is not a valid integer.`
        );
    }
    return parsed;
}

const VALID_NODE_ENVS = ['development', 'test', 'production'] as const;

export function isLambdaRuntime(): boolean {
    return Boolean(
        process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.AWS_EXECUTION_ENV
    );
}

function parseNodeEnv(): Config['NODE_ENV'] {
    const raw = process.env.NODE_ENV;
    if (raw === undefined) {
        if (isLambdaRuntime()) {
            throw new Error(
                'NODE_ENV must be explicitly set to "production" in AWS Lambda runtime.'
            );
        }
        return 'development';
    }
    if (!VALID_NODE_ENVS.includes(raw as Config['NODE_ENV'])) {
        throw new Error(
            `Invalid NODE_ENV="${raw}". Expected one of: ${VALID_NODE_ENVS.join(', ')}.`
        );
    }
    if (isLambdaRuntime() && raw !== 'production') {
        throw new Error(
            `Unsafe NODE_ENV="${raw}" in AWS Lambda runtime. Expected "production".`
        );
    }
    return raw as Config['NODE_ENV'];
}

function getEnvAsBool(key: string, defaultValue: boolean = false): boolean {
    const raw = process.env[key];
    if (raw === undefined) {
        return defaultValue;
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
        return true;
    }
    if (normalized === 'false' || normalized === '0') {
        return false;
    }
    throw new Error(
        `Environment variable ${key}="${raw}" is not a valid boolean.`
    );
}

const MIN_RESET_TOKEN_SECRET_LENGTH = 32;
const configuredPerPage = getEnvAsInt('PER_PAGE', 10);

if (configuredPerPage < 1) {
    throw new Error('PER_PAGE must be a positive integer.');
}

function getResetTokenSecret(): string {
    const secret = getEnv('FORGOT_PASSWORD_RESET_TOKEN_SECRET').trim();
    if (secret.length < MIN_RESET_TOKEN_SECRET_LENGTH) {
        throw new Error(
            `FORGOT_PASSWORD_RESET_TOKEN_SECRET must be at least ${MIN_RESET_TOKEN_SECRET_LENGTH} characters long.`
        );
    }
    return secret;
}

export function validateResetTokenSecret(cfg: Config): void {
    // Secret boshqa kalitlar bilan bir xil bo'lmasligi kerak
    const otherValues = [
        cfg.SECRET_ACCESS_KEY,
        cfg.BUCKET_SECRET_ACCESS_KEY,
        cfg.ACCESS_KEY,
        cfg.DB_PASSWORD,
        cfg.STUDENT_CLIENT_ID,
        cfg.PARENT_CLIENT_ID,
        cfg.ADMIN_CLIENT_ID,
    ];
    if (otherValues.includes(cfg.FORGOT_PASSWORD_RESET_TOKEN_SECRET)) {
        throw new Error(
            'FATAL: FORGOT_PASSWORD_RESET_TOKEN_SECRET must be a dedicated secret and must not reuse other credentials.'
        );
    }
}

export function validateProductionConfig(cfg: Config): void {
    if (cfg.NODE_ENV === 'production' && cfg.USE_MOCK_COGNITO) {
        throw new Error(
            'FATAL: USE_MOCK_COGNITO=true is forbidden when NODE_ENV=production.'
        );
    }
    if (
        cfg.NODE_ENV === 'production' &&
        !cfg.RATE_LIMIT_DYNAMODB_TABLE.trim()
    ) {
        throw new Error(
            'FATAL: RATE_LIMIT_DYNAMODB_TABLE must be set in production so rate limits are shared across Lambda instances.'
        );
    }
}

// Load and validate all config at startup
export const config: Config = {
    // Server
    PORT: getEnvAsInt('PORT', 3001),
    NODE_ENV: parseNodeEnv(),

    // CORS
    FRONTEND_URL: getEnv('FRONTEND_URL'),
    ALLOWED_FRONTEND_URLS: getEnv('ALLOWED_FRONTEND_URLS', ''),
    BACKEND_URL: getEnv('BACKEND_URL'),
    // Pagination
    PER_PAGE: Math.min(configuredPerPage, MAX_RECORDS_PER_PAGE),
    RATE_LIMIT_DYNAMODB_TABLE: getEnv('RATE_LIMIT_DYNAMODB_TABLE', ''),

    // AWS
    SERVICE_REGION: getEnv('SERVICE_REGION'),
    ACCESS_KEY: getEnv('ACCESS_KEY'),
    SECRET_ACCESS_KEY: getEnv('SECRET_ACCESS_KEY'),
    BUCKET_ACCESS_KEY: getEnv('BUCKET_ACCESS_KEY'),
    BUCKET_SECRET_ACCESS_KEY: getEnv('BUCKET_SECRET_ACCESS_KEY'),
    BUCKET_NAME: getEnv('BUCKET_NAME'),

    // Cognito
    COGNITO_DOMAIN: getEnv('COGNITO_DOMAIN'),
    STUDENT_COGNITO_DOMAIN: process.env.STUDENT_COGNITO_DOMAIN,
    USE_MOCK_COGNITO: getEnvAsBool('USE_MOCK_COGNITO', false),

    // Parent Pool
    PARENT_POOL_ID: getEnv('PARENT_POOL_ID'),
    PARENT_CLIENT_ID: getEnv('PARENT_CLIENT_ID'),

    // Admin Pool
    ADMIN_POOL_ID: getEnv('ADMIN_POOL_ID'),
    ADMIN_CLIENT_ID: getEnv('ADMIN_CLIENT_ID'),

    // Student Pool
    STUDENT_POOL_ID: getEnv('STUDENT_POOL_ID'),
    STUDENT_CLIENT_ID: getEnv('STUDENT_CLIENT_ID'),

    // Password reset tokens
    FORGOT_PASSWORD_RESET_TOKEN_SECRET: getResetTokenSecret(),

    // Database
    DB_HOST: getEnv('DB_HOST'),
    DB_PORT: getEnvAsInt('DB_PORT', 3306),
    DB_DATABASE: process.env.DB_DATABASE, // Optional, can be included in DB_NAME
    DB_USER: getEnv('DB_USER'),
    DB_PASSWORD: getEnv('DB_PASSWORD'),
    DB_NAME: getEnv('DB_NAME', process.env.DB_DATABASE),
};

validateProductionConfig(config);
validateResetTokenSecret(config);

// Helper for logging config (masks sensitive values)
export function getConfigSummary(): Record<string, string | number | boolean> {
    return {
        PORT: config.PORT,
        NODE_ENV: config.NODE_ENV,
        FRONTEND_URL: config.FRONTEND_URL,
        BACKEND_URL: config.BACKEND_URL,
        ALLOWED_FRONTEND_URLS: config.ALLOWED_FRONTEND_URLS,
        PER_PAGE: config.PER_PAGE,
        RATE_LIMIT_DYNAMODB_TABLE: config.RATE_LIMIT_DYNAMODB_TABLE || '***',
        SERVICE_REGION: config.SERVICE_REGION,
        BUCKET_NAME: config.BUCKET_NAME,
        COGNITO_DOMAIN: config.COGNITO_DOMAIN,
        STUDENT_COGNITO_DOMAIN: config.STUDENT_COGNITO_DOMAIN ?? '***',
        USE_MOCK_COGNITO: config.USE_MOCK_COGNITO,
        DB_HOST: config.DB_HOST,
        DB_NAME: config.DB_NAME,
        // Sensitive values masked
        DB_PORT: '***',
        DB_DATABASE: '***',
        ACCESS_KEY: '***',
        SECRET_ACCESS_KEY: '***',
        BUCKET_ACCESS_KEY: '***',
        BUCKET_SECRET_ACCESS_KEY: '***',
        DB_USER: '***',
        DB_PASSWORD: '***',
        PARENT_POOL_ID: '***',
        PARENT_CLIENT_ID: '***',
        ADMIN_POOL_ID: '***',
        ADMIN_CLIENT_ID: '***',
        STUDENT_POOL_ID: '***',
        STUDENT_CLIENT_ID: '***',
        FORGOT_PASSWORD_RESET_TOKEN_SECRET: '***',
    };
}
