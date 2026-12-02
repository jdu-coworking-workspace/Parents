export const defaultTestAdminUser = {
    id: 'test-user',
    email: 'test@example.com',
    school_id: 1,
};

export const createMockVerifyToken = (
    overrides: Record<string, unknown> = {}
) =>
    jest.fn((req: any, _res: any, next: any) => {
        req.user = { ...defaultTestAdminUser, ...overrides };
        req.token = 'test-token';
        next();
    });
