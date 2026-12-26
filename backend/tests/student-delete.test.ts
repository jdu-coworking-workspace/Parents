import { StudentService } from '../src/modules/student/student.service';
import { studentRepository } from '../src/modules/student/student.repository';

describe('StudentService.deleteStudent', () => {
    const sampleStudent = {
        id: 42,
        email: 'student@example.com',
        given_name: 'Test',
        family_name: 'Student',
        phone_number: '998901234567',
        student_number: 'S001',
        cohort: 2026,
    };

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('deletes student from DB when Cognito user does not exist (404)', async () => {
        jest.spyOn(studentRepository, 'findById').mockResolvedValue(
            sampleStudent as any
        );
        const deleteRepoSpy = jest
            .spyOn(studentRepository, 'delete')
            .mockResolvedValue();
        const cognitoClient = {
            delete: jest.fn().mockRejectedValue({
                status: 404,
                message: 'User Not Found',
            }),
        };

        const service = new StudentService(cognitoClient);
        const result = await service.deleteStudent(42, 1);

        expect(cognitoClient.delete).toHaveBeenCalledWith(sampleStudent.email);
        expect(deleteRepoSpy).toHaveBeenCalledWith(42, 1);
        expect(result).toEqual({ message: 'studentDeleted' });
    });

    test('deletes student from Cognito and DB when Cognito user exists', async () => {
        jest.spyOn(studentRepository, 'findById').mockResolvedValue(
            sampleStudent as any
        );
        const deleteRepoSpy = jest
            .spyOn(studentRepository, 'delete')
            .mockResolvedValue();
        const cognitoClient = {
            delete: jest
                .fn()
                .mockResolvedValue({ message: 'user deleted successfully' }),
        };

        const service = new StudentService(cognitoClient);
        const result = await service.deleteStudent(42, 1);

        expect(cognitoClient.delete).toHaveBeenCalledWith(sampleStudent.email);
        expect(deleteRepoSpy).toHaveBeenCalledWith(42, 1);
        expect(result).toEqual({ message: 'studentDeleted' });
    });

    test('does not delete DB record when Cognito fails with non-404 error', async () => {
        jest.spyOn(studentRepository, 'findById').mockResolvedValue(
            sampleStudent as any
        );
        const deleteRepoSpy = jest
            .spyOn(studentRepository, 'delete')
            .mockResolvedValue();
        const cognitoClient = {
            delete: jest.fn().mockRejectedValue({
                status: 500,
                message: 'Internal server error',
            }),
        };

        const service = new StudentService(cognitoClient);

        await expect(service.deleteStudent(42, 1)).rejects.toEqual({
            status: 500,
            message: 'Internal server error',
        });
        expect(deleteRepoSpy).not.toHaveBeenCalled();
    });
});
