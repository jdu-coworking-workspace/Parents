import DB from './db-client';

/**
 * Give a newly linked parent access to the existing parent-audience posts
 * of a student.
 *
 * Scoped to `schoolId`: nothing happens unless the parent, the student and
 * their link all belong to that school, and only that school's posts are
 * synchronised.
 */
export const syncronizePosts = async (
    parentId: number,
    studentId: number,
    schoolId: number | string
) => {
    const link = await DB.query(
        `SELECT sp.student_id
         FROM StudentParent AS sp
         INNER JOIN Parent AS pa ON pa.id = sp.parent_id
         INNER JOIN Student AS st ON st.id = sp.student_id
         WHERE sp.parent_id = :parent_id
           AND sp.student_id = :student_id
           AND pa.school_id = :school_id
           AND st.school_id = :school_id
         LIMIT 1`,
        {
            parent_id: parentId,
            student_id: studentId,
            school_id: schoolId,
        }
    );

    if (!link.length) return;

    const postStudents = await DB.query(
        `SELECT ps.id
         FROM PostStudent AS ps
         INNER JOIN Post AS po ON po.id = ps.post_id
         WHERE ps.student_id = :student_id
           AND po.audience = 'parents'
           AND po.school_id = :school_id`,
        {
            student_id: studentId,
            school_id: schoolId,
        }
    );

    if (!postStudents.length) return;

    const postStudentIds = postStudents.map((ps: any) => ps.id);
    const existingPostStudentIds = await DB.query(
        `SELECT post_student_id
         FROM PostParent
         WHERE parent_id = :parent_id
           AND post_student_id IN (:post_student_ids)`,
        {
            parent_id: parentId,
            post_student_ids: postStudentIds,
        }
    );
    const newPostStudentIds = postStudentIds.filter(
        (id: any) =>
            !existingPostStudentIds.find((ps: any) => ps.post_student_id === id)
    );

    if (newPostStudentIds.length) {
        const placeholders = newPostStudentIds
            .map(() => '(?, ?, 1)')
            .join(', ');
        const values = newPostStudentIds.flatMap((id: number) => [
            id,
            parentId,
        ]);
        await DB.query(
            `INSERT INTO PostParent (post_student_id, parent_id, push)
             VALUES ${placeholders}`,
            values
        );
    }
};
