/**
 * Post Repository
 *
 * Data access layer for Post entity
 * Only SQL queries - no business logic
 */

import DB from '../../utils/db-client';
// ==================== Interfaces ====================

export interface PostRow {
    id: number;
    title: string;
    description: string;
    priority: string;
    audience: 'parents' | 'students';
    image: string | null;
    admin_id: number;
    school_id: number;
    sent_at: Date;
    edited_at: Date | null;
}

export interface PostDetailRow {
    id: number;
    title: string;
    description: string;
    priority: string;
    sent_at: Date;
    edited_at: Date | null;
    image: string | null;
    admin_id: number;
    given_name: string;
    family_name: string;
    read_count: number;
    unread_count: number;
}

export interface PostListRow {
    id: number;
    title: string;
    description: string;
    priority: string;
    sent_at: Date;
    edited_at: Date | null;
    read_percent: number;
    admin_id: number;
    admin_given_name: string;
    admin_family_name: string;
    poll_id: number | null;
    poll_question: string | null;
}

export interface CreatePostData {
    title: string;
    description: string;
    priority: string;
    audience: 'parents' | 'students';
    admin_id: number;
    school_id: number;
    image?: string | null;
}

export interface UpdatePostData {
    title: string;
    description: string;
    priority: string;
    image: string | null;
    id: number;
    school_id: number;
}

export interface ListFilters {
    audience?: 'parents' | 'students';
    text?: string;
    title?: string;
    description?: string;
    priority?: string;
    sent_at_from?: string;
    sent_at_to?: string;
}

// ==================== Repository Class ====================

export class PostRepository {
    /**
     * Create a new post
     */
    async create(data: CreatePostData): Promise<number> {
        const result = await DB.execute(
            `INSERT INTO Post (title, description, priority, audience, admin_id, image, school_id)
            VALUES (:title, :description, :priority, :audience, :admin_id, :image, :school_id)`,
            {
                title: data.title,
                description: data.description,
                priority: data.priority,
                audience: data.audience,
                admin_id: data.admin_id,
                image: data.image || null,
                school_id: data.school_id,
            }
        );

        return result.insertId;
    }

    /**
     * Insert gallery images for a post. Insertion order is preserved via auto-increment id.
     */
    async insertImages(postId: number, imageUrls: string[]): Promise<void> {
        if (imageUrls.length === 0) return;

        const placeholders = imageUrls.map(() => '(?, ?)').join(', ');
        const values = imageUrls.flatMap(imageUrl => [postId, imageUrl]);

        await DB.query(
            `INSERT INTO PostImage (post_id, image_url) VALUES ${placeholders}`,
            values
        );
    }

    /**
     * Find gallery images for a post, ordered by insertion.
     */
    async findImagesByPostId(postId: number): Promise<string[]> {
        const result = await DB.query(
            `SELECT image_url FROM PostImage WHERE post_id = :post_id ORDER BY id ASC`,
            { post_id: postId }
        );

        return (result as { image_url: string }[])
            .map(row => row.image_url)
            .filter(Boolean);
    }

    /**
     * Find gallery images for many posts.
     */
    async findImagesByPostIds(
        postIds: number[]
    ): Promise<Map<number, string[]>> {
        const imagesByPostId = new Map<number, string[]>();
        if (postIds.length === 0) return imagesByPostId;

        const result = await DB.query(
            `SELECT post_id, image_url
             FROM PostImage
             WHERE post_id IN (:postIds)
             ORDER BY id ASC`,
            { postIds }
        );

        for (const row of result as { post_id: number; image_url: string }[]) {
            const existing = imagesByPostId.get(row.post_id) ?? [];
            existing.push(row.image_url);
            imagesByPostId.set(row.post_id, existing);
        }

        return imagesByPostId;
    }

    /**
     * Replace gallery images for a post.
     */
    async replaceImages(postId: number, imageUrls: string[]): Promise<void> {
        await DB.execute('DELETE FROM PostImage WHERE post_id = :post_id', {
            post_id: postId,
        });
        await this.insertImages(postId, imageUrls);
    }

    /**
     * Find post by ID with admin and read stats
     */
    async findByIdWithStats(
        id: number,
        schoolId: number
    ): Promise<PostDetailRow | null> {
        const result = await DB.query(
            `SELECT po.id, po.title, po.description, po.priority, po.sent_at, po.edited_at, po.image,
                    ad.id AS admin_id, ad.given_name, ad.family_name,
                    CASE WHEN po.audience = 'students' THEN
                        -- For student audience: count deliveries by PostStudent.id
                        COUNT(CASE WHEN ps.viewed_at IS NOT NULL THEN ps.id END)
                    ELSE
                        -- For parent audience: preserve existing distinct parent counts
                        COUNT(DISTINCT CASE WHEN pp.viewed_at IS NOT NULL THEN pp.parent_id END)
                    END AS read_count,
                    CASE WHEN po.audience = 'students' THEN
                        COUNT(CASE WHEN ps.viewed_at IS NULL THEN ps.id END)
                    ELSE
                        COUNT(DISTINCT CASE WHEN pp.viewed_at IS NULL THEN pp.parent_id END)
                    END AS unread_count
            FROM Post AS po
            INNER JOIN Admin AS ad ON po.admin_id = ad.id
            LEFT JOIN PostStudent AS ps ON ps.post_id = po.id
            LEFT JOIN PostParent AS pp ON pp.post_student_id = ps.id
            WHERE po.id = :id AND po.school_id = :school_id
            GROUP BY po.id, ad.id, ad.given_name, ad.family_name`,
            { id, school_id: schoolId }
        );

        return result.length > 0 ? result[0] : null;
    }

    /**
     * Find post by ID (simple)
     */
    async findById(id: number, schoolId: number): Promise<PostRow | null> {
        const result = await DB.query(
            `SELECT id, title, description, priority, audience, image, admin_id, school_id, sent_at, edited_at
            FROM Post
            WHERE id = :id AND school_id = :school_id`,
            { id, school_id: schoolId }
        );

        return result.length > 0 ? result[0] : null;
    }

    /**
     * Find posts with pagination and filters
     */
    async findWithPagination(
        schoolId: number,
        limit: number,
        offset: number,
        filters?: ListFilters
    ): Promise<PostListRow[]> {
        const filterClauses: string[] = ['po.school_id = :school_id'];
        const params: any = {
            school_id: schoolId,
            limit,
            offset,
        };

        if (filters?.text) {
            filterClauses.push(
                '(po.title LIKE :text OR po.description LIKE :text OR poll.question LIKE :text)'
            );
            params.text = `%${filters.text}%`;
        }
        if (filters?.audience) {
            filterClauses.push('po.audience = :audience');
            params.audience = filters.audience;
        }
        if (filters?.title) {
            filterClauses.push('po.title LIKE :title');
            params.title = `%${filters.title}%`;
        }
        if (filters?.description) {
            filterClauses.push('po.description LIKE :description');
            params.description = `%${filters.description}%`;
        }
        if (filters?.priority) {
            filterClauses.push('po.priority = :priority');
            params.priority = filters.priority;
        }
        if (filters?.sent_at_from) {
            filterClauses.push('DATE(po.sent_at) >= :sent_at_from');
            params.sent_at_from = filters.sent_at_from;
        }
        if (filters?.sent_at_to) {
            filterClauses.push('DATE(po.sent_at) <= :sent_at_to');
            params.sent_at_to = filters.sent_at_to;
        }

        const whereClause = 'WHERE ' + filterClauses.join(' AND ');

        const result = await DB.query(
            `SELECT po.id, po.title, po.description, po.priority, po.sent_at, po.edited_at,
                    poll.id AS poll_id, poll.question AS poll_question,
                    ad.id AS admin_id, ad.given_name AS admin_given_name, ad.family_name AS admin_family_name,
                    COALESCE(ROUND((
                        CASE WHEN po.audience = 'students' THEN
                            (COUNT(CASE WHEN ps.viewed_at IS NOT NULL THEN ps.id END) /
                             NULLIF(COUNT(ps.id), 0))
                        ELSE
                            (COUNT(DISTINCT CASE WHEN pp.viewed_at IS NOT NULL THEN ps.student_id END) /
                             NULLIF(COUNT(DISTINCT ps.student_id), 0))
                        END
                    ) * 100, 2), 0) AS read_percent
            FROM Post AS po
            INNER JOIN Admin AS ad ON ad.id = po.admin_id
            LEFT JOIN Poll AS poll ON poll.post_id = po.id
            LEFT JOIN PostStudent AS ps ON ps.post_id = po.id
            LEFT JOIN PostParent AS pp ON pp.post_student_id = ps.id
            ${whereClause}
            GROUP BY po.id, ad.id, ad.given_name, ad.family_name, poll.id, poll.question
            ORDER BY po.sent_at DESC
            LIMIT :limit OFFSET :offset`,
            params
        );

        return result;
    }

    /**
     * Count posts with filters
     */
    async countWithFilters(
        schoolId: number,
        filters?: ListFilters
    ): Promise<number> {
        const filterClauses: string[] = ['po.school_id = :school_id'];
        const params: any = { school_id: schoolId };

        if (filters?.text) {
            filterClauses.push(
                '(po.title LIKE :text OR po.description LIKE :text OR poll.question LIKE :text)'
            );
            params.text = `%${filters.text}%`;
        }
        if (filters?.audience) {
            filterClauses.push('po.audience = :audience');
            params.audience = filters.audience;
        }
        if (filters?.title) {
            filterClauses.push('po.title LIKE :title');
            params.title = `%${filters.title}%`;
        }
        if (filters?.description) {
            filterClauses.push('po.description LIKE :description');
            params.description = `%${filters.description}%`;
        }
        if (filters?.priority) {
            filterClauses.push('po.priority = :priority');
            params.priority = filters.priority;
        }
        if (filters?.sent_at_from) {
            filterClauses.push('DATE(po.sent_at) >= :sent_at_from');
            params.sent_at_from = filters.sent_at_from;
        }
        if (filters?.sent_at_to) {
            filterClauses.push('DATE(po.sent_at) <= :sent_at_to');
            params.sent_at_to = filters.sent_at_to;
        }

        const whereClause = 'WHERE ' + filterClauses.join(' AND ');

        const result = await DB.query(
            `SELECT COUNT(*) AS total FROM (
                SELECT DISTINCT po.id
                FROM Post AS po
                INNER JOIN Admin AS ad ON ad.id = po.admin_id
                LEFT JOIN Poll AS poll ON poll.post_id = po.id
                LEFT JOIN PostStudent AS ps ON ps.post_id = po.id
                LEFT JOIN PostParent AS pp ON pp.post_student_id = ps.id
                ${whereClause}
            ) AS subquery`,
            params
        );

        return result[0].total;
    }

    /**
     * Update post
     */
    async update(data: UpdatePostData): Promise<void> {
        await DB.execute(
            `UPDATE Post
            SET title = :title, description = :description, priority = :priority,
                image = :image, edited_at = NOW()
            WHERE id = :id AND school_id = :school_id`,
            data
        );
    }

    /**
     * Delete post
     */
    async delete(id: number, schoolId: number): Promise<void> {
        await DB.execute(
            'DELETE FROM Post WHERE id = :id AND school_id = :school_id',
            { id, school_id: schoolId }
        );
    }

    /**
     * Find posts by IDs for deletion (includes image field)
     */
    async findByIdsForDeletion(
        postIds: number[],
        schoolId: number
    ): Promise<{ id: number; image: string | null }[]> {
        if (postIds.length === 0) return [];

        const result = await DB.query(
            `SELECT id, image FROM Post WHERE school_id = :school_id AND id IN (:postIds)`,
            { school_id: schoolId, postIds }
        );

        return result;
    }

    /**
     * Collect every stored image filename for posts (Post.image + PostImage).
     */
    async findAllImageNamesByPostIds(postIds: number[]): Promise<string[]> {
        if (postIds.length === 0) return [];

        const posts = await DB.query(
            `SELECT image FROM Post WHERE id IN (:postIds)`,
            { postIds }
        );
        const gallery = await DB.query(
            `SELECT image_url FROM PostImage WHERE post_id IN (:postIds)`,
            { postIds }
        );

        const names = new Set<string>();
        for (const row of posts as { image: string | null }[]) {
            if (row.image) names.add(row.image);
        }
        for (const row of gallery as { image_url: string }[]) {
            if (row.image_url) names.add(row.image_url);
        }

        return Array.from(names);
    }

    /**
     * Delete multiple posts
     */
    async deleteMultiple(postIds: number[], schoolId: number): Promise<void> {
        if (postIds.length === 0) return;

        const placeholders = postIds.map(() => '?').join(',');
        await DB.query(
            `DELETE FROM Post WHERE school_id = ? AND id IN (${placeholders})`,
            [schoolId, ...postIds]
        );
    }

    /**
     * Reset push notifications for updated post
     */
    async resetPushNotifications(postId: number): Promise<void> {
        await DB.execute(
            `UPDATE PostParent SET push = 0
            WHERE post_student_id IN (SELECT id FROM PostStudent WHERE post_id = :post_id)
            AND viewed_at IS NULL`,
            { post_id: postId }
        );
    }

    // ==================== View Operations ====================

    /**
     * Find students for a post with pagination and filters
     */
    async findStudentsForPost(
        postId: number,
        page: number,
        perPage: number,
        filters: {
            email?: string;
            student_number?: string;
        }
    ): Promise<{ students: any[]; total: number }> {
        let query = `
            SELECT 
                s.id,
                s.email,
                s.phone_number,
                s.given_name,
                s.family_name,
                s.student_number,
                ps.id as post_student_id,
                ps.viewed_at
            FROM Student s
            INNER JOIN PostStudent ps ON s.id = ps.student_id
            WHERE ps.post_id = ?
        `;

        const params: any[] = [postId];

        if (filters.email) {
            query += ' AND s.email LIKE ?';
            params.push(`%${filters.email}%`);
        }

        if (filters.student_number) {
            query += ' AND s.student_number LIKE ?';
            params.push(`%${filters.student_number}%`);
        }

        // Get total count
        const countQuery = query
            .replace(/SELECT[\s\S]+?FROM/i, 'SELECT COUNT(*) as total FROM')
            .replace(
                /,\s*ps\.id\s+as\s+post_student_id,\s*ps\.viewed_at\s*FROM/i,
                ' FROM'
            );

        const countRows = (await DB.query(countQuery, params)) as any[];
        const total = countRows[0]?.total || 0;

        // Get paginated results
        query += ' ORDER BY s.given_name, s.family_name LIMIT ? OFFSET ?';
        params.push(perPage, (page - 1) * perPage);

        const rows = (await DB.query(query, params)) as any[];

        return { students: rows, total };
    }

    /**
     * Find parents for a student in a post
     */
    async findParentsForStudent(postStudentId: number): Promise<any[]> {
        const rows = (await DB.query(
            `
            SELECT 
                p.id,
                p.given_name,
                p.family_name,
                pp.viewed_at
            FROM Parent p
            INNER JOIN PostParent pp ON pp.parent_id = p.id
            WHERE pp.post_student_id = ?
            `,
            [postStudentId]
        )) as any[];

        return rows;
    }

    /**
     * Find student with parents by post and student ID
     */
    async findStudentWithParentsByPostStudent(
        postId: number,
        studentId: number
    ): Promise<any> {
        const studentRows = (await DB.query(
            `
            SELECT 
                s.id,
                s.email,
                s.phone_number,
                s.given_name,
                s.family_name,
                s.student_number
            FROM Student s
            INNER JOIN PostStudent ps ON s.id = ps.student_id
            WHERE ps.post_id = ? AND s.id = ?
            `,
            [postId, studentId]
        )) as any[];

        if (studentRows.length === 0) {
            return null;
        }

        const parentRows = (await DB.query(
            `
            SELECT 
                p.id,
                p.email,
                p.phone_number,
                p.given_name,
                p.family_name,
                pp.viewed_at
            FROM Parent p
            INNER JOIN PostParent pp ON pp.parent_id = p.id
            INNER JOIN PostStudent pst ON pst.id = pp.post_student_id
            WHERE pst.student_id = ? AND pst.post_id = ?
            `,
            [studentId, postId]
        )) as any[];

        return {
            student: studentRows[0],
            parents: parentRows,
        };
    }

    /**
     * Find groups for a post with pagination and filters
     */
    async findGroupsForPost(
        postId: number,
        page: number,
        perPage: number,
        filters: {
            name?: string;
        }
    ): Promise<{ groups: any[]; total: number }> {
        let query = `
            SELECT 
                g.id,
                g.name,
                CASE WHEN po.audience = 'students' THEN
                    COUNT(DISTINCT CASE WHEN pst.viewed_at IS NOT NULL THEN pst.id END)
                ELSE
                    COUNT(DISTINCT CASE WHEN pp.viewed_at IS NOT NULL THEN pp.parent_id END)
                END as viewed_count,
                CASE WHEN po.audience = 'students' THEN
                    COUNT(DISTINCT CASE WHEN pst.viewed_at IS NULL THEN pst.id END)
                ELSE
                    COUNT(DISTINCT CASE WHEN pp.viewed_at IS NULL THEN pp.parent_id END)
                END as not_viewed_count
            FROM StudentGroup g
            INNER JOIN PostStudent pst ON pst.group_id = g.id
            INNER JOIN Post po ON po.id = pst.post_id
            LEFT JOIN PostParent pp ON pp.post_student_id = pst.id
            WHERE pst.post_id = ?
        `;

        const params: any[] = [postId];

        if (filters.name) {
            query += ' AND g.name LIKE ?';
            params.push(`%${filters.name}%`);
        }

        query += ' GROUP BY g.id, g.name';

        // Get total count
        const countQuery = `SELECT COUNT(*) as total FROM (${query}) as grouped`;
        const countRows = (await DB.query(countQuery, params)) as any[];
        const total = countRows[0]?.total || 0;

        // Get paginated results
        query += ' ORDER BY g.name LIMIT ? OFFSET ?';
        params.push(perPage, (page - 1) * perPage);

        const rows = (await DB.query(query, params)) as any[];

        return { groups: rows, total };
    }

    /**
     * Find students in a group for a post
     */
    async findGroupStudents(
        postId: number,
        groupId: number,
        page: number,
        perPage: number,
        filters: {
            email?: string;
            student_number?: string;
        }
    ): Promise<{ students: any[]; total: number }> {
        let query = `
            SELECT DISTINCT
                s.id,
                s.email,
                s.phone_number,
                s.given_name,
                s.family_name,
                s.student_number,
                ps.id as post_student_id,
                ps.viewed_at
            FROM Student s
            INNER JOIN GroupMember gs ON s.id = gs.student_id
            INNER JOIN PostStudent ps ON s.id = ps.student_id
            WHERE gs.group_id = ? AND ps.post_id = ?
        `;

        const params: any[] = [groupId, postId];

        if (filters.email) {
            query += ' AND s.email LIKE ?';
            params.push(`%${filters.email}%`);
        }

        if (filters.student_number) {
            query += ' AND s.student_number LIKE ?';
            params.push(`%${filters.student_number}%`);
        }

        // Get total count
        const countQuery = query
            .replace(
                /SELECT DISTINCT[\s\S]+?FROM/i,
                'SELECT COUNT(DISTINCT s.id) as total FROM'
            )
            .replace(
                /,\s*ps\.id\s+as\s+post_student_id,\s*ps\.viewed_at\s*FROM/i,
                ' FROM'
            );

        const countRows = (await DB.query(countQuery, params)) as any[];
        const total = countRows[0]?.total || 0;

        // Get paginated results
        query += ' ORDER BY s.given_name, s.family_name LIMIT ? OFFSET ?';
        params.push(perPage, (page - 1) * perPage);

        const rows = (await DB.query(query, params)) as any[];

        return { students: rows, total };
    }

    /**
     * Find group by ID within a school
     */
    async findGroupById(groupId: number, schoolId: number): Promise<any> {
        const rows = (await DB.query(
            'SELECT id, name FROM StudentGroup WHERE id = ? AND school_id = ?',
            [groupId, schoolId]
        )) as any[];

        return rows[0] || null;
    }

    /**
     * Find group student with parents
     */
    async findGroupStudentWithParents(
        postId: number,
        groupId: number,
        studentId: number,
        schoolId: number
    ): Promise<any> {
        const groupRows = (await DB.query(
            'SELECT id, name FROM StudentGroup WHERE id = ? AND school_id = ?',
            [groupId, schoolId]
        )) as any[];

        if (groupRows.length === 0) {
            return null;
        }

        const studentRows = (await DB.query(
            `
            SELECT 
                s.id,
                s.email,
                s.phone_number,
                s.given_name,
                s.family_name,
                s.student_number
            FROM Student s
            INNER JOIN GroupMember gs ON s.id = gs.student_id
            INNER JOIN PostStudent ps ON s.id = ps.student_id
            WHERE gs.group_id = ? AND ps.post_id = ? AND s.id = ?
            `,
            [groupId, postId, studentId]
        )) as any[];

        if (studentRows.length === 0) {
            return null;
        }

        const parentRows = (await DB.query(
            `
            SELECT 
                p.id,
                p.email,
                p.phone_number,
                p.given_name,
                p.family_name,
                pp.viewed_at
            FROM Parent p
            INNER JOIN PostParent pp ON pp.parent_id = p.id
            INNER JOIN PostStudent pst ON pst.id = pp.post_student_id
            WHERE pst.student_id = ? AND pst.post_id = ? AND pst.group_id = ?
            `,
            [studentId, postId, groupId]
        )) as any[];

        return {
            group: groupRows[0],
            student: studentRows[0],
            parents: parentRows,
        };
    }

    // ==================== Retry Push Operations ====================

    /**
     * Reset push notifications for a group
     */
    async resetGroupPushNotifications(
        postId: number,
        groupId: number
    ): Promise<void> {
        await DB.execute(
            `
            UPDATE PostParent pp
            INNER JOIN PostStudent pst ON pst.id = pp.post_student_id
            INNER JOIN GroupMember gm ON gm.student_id = pst.student_id
            SET pp.push = 0
            WHERE pst.post_id = ?
              AND gm.group_id = ?
              AND pp.viewed_at IS NULL
            `,
            [postId, groupId]
        );
    }

    /**
     * Reset push notifications for a student
     */
    async resetStudentPushNotifications(
        postId: number,
        studentId: number
    ): Promise<void> {
        await DB.execute(
            `
            UPDATE PostParent pp
            INNER JOIN PostStudent pst ON pst.id = pp.post_student_id
            SET pp.push = 0
            WHERE pst.post_id = ?
              AND pst.student_id = ?
              AND pp.viewed_at IS NULL
            `,
            [postId, studentId]
        );
    }

    /**
     * Reset push notification for a parent
     */
    async resetParentPushNotification(
        postId: number,
        parentId: number
    ): Promise<void> {
        await DB.execute(
            `
            UPDATE PostParent pp
            INNER JOIN PostStudent pst ON pst.id = pp.post_student_id
            SET pp.push = 0
            WHERE pst.post_id = ?
              AND pp.parent_id = ?
              AND pp.viewed_at IS NULL
            `,
            [postId, parentId]
        );
    }

    // ==================== Update Senders ====================

    /**
     * Delete all post students
     */
    async deletePostStudents(postId: number): Promise<void> {
        await DB.execute('DELETE FROM PostStudent WHERE post_id = ?', [postId]);
    }

    /**
     * Delete all post groups
     */
    async deletePostGroups(postId: number): Promise<void> {
        await DB.execute('DELETE FROM GroupPost WHERE post_id = ?', [postId]);
    }

    /**
     * Delete post parents not in student list
     */
    async deletePostParentsNotInStudents(
        postId: number,
        studentIds: number[]
    ): Promise<void> {
        if (studentIds.length === 0) {
            await DB.execute(
                `
                DELETE pp
                FROM PostParent pp
                INNER JOIN PostStudent ps ON ps.id = pp.post_student_id
                WHERE ps.post_id = ?
                `,
                [postId]
            );
            return;
        }

        const placeholders = studentIds.map(() => '?').join(',');
        await DB.execute(
            `
            DELETE pp
            FROM PostParent pp
            INNER JOIN PostStudent ps ON ps.id = pp.post_student_id
            WHERE ps.post_id = ?
              AND ps.student_id NOT IN (${placeholders})
            `,
            [postId, ...studentIds]
        );
    }

    /**
     * Insert individual post students.
     * Only students of `schoolId` are linked, and only to a post of
     * `schoolId`.
     */
    async insertPostStudents(
        postId: number,
        studentIds: number[],
        schoolId: number
    ): Promise<void> {
        if (studentIds.length === 0) return;

        await DB.query(
            `INSERT INTO PostStudent (post_id, student_id)
            SELECT po.id, st.id
            FROM Student AS st
            INNER JOIN Post AS po
                ON po.id = :post_id AND po.school_id = :school_id
            WHERE st.id IN (:student_ids) AND st.school_id = :school_id`,
            {
                post_id: postId,
                student_ids: studentIds,
                school_id: schoolId,
            }
        );
    }

    /**
     * Insert the members of the given groups as post students (with their
     * group_id, like createPost does). Groups, members and the post must all
     * belong to `schoolId`.
     */
    async insertGroupPostStudents(
        postId: number,
        groupIds: number[],
        schoolId: number
    ): Promise<void> {
        if (groupIds.length === 0) return;

        await DB.query(
            `INSERT INTO PostStudent (post_id, student_id, group_id)
            SELECT po.id, st.id, sg.id
            FROM GroupMember AS gm
            INNER JOIN StudentGroup AS sg
                ON sg.id = gm.group_id AND sg.school_id = :school_id
            INNER JOIN Student AS st
                ON st.id = gm.student_id AND st.school_id = :school_id
            INNER JOIN Post AS po
                ON po.id = :post_id AND po.school_id = :school_id
            WHERE gm.group_id IN (:group_ids)`,
            {
                post_id: postId,
                group_ids: groupIds,
                school_id: schoolId,
            }
        );
    }

    /**
     * Insert post groups (school-scoped)
     */
    async insertPostGroups(
        postId: number,
        groupIds: number[],
        schoolId: number
    ): Promise<void> {
        if (groupIds.length === 0) return;

        await DB.query(
            `INSERT INTO GroupPost (post_id, group_id)
            SELECT po.id, sg.id
            FROM StudentGroup AS sg
            INNER JOIN Post AS po
                ON po.id = :post_id AND po.school_id = :school_id
            WHERE sg.id IN (:group_ids) AND sg.school_id = :school_id`,
            {
                post_id: postId,
                group_ids: groupIds,
                school_id: schoolId,
            }
        );
    }

    /**
     * Find parents by student IDs
     */
    async findParentsByStudents(studentIds: number[]): Promise<number[]> {
        if (studentIds.length === 0) return [];

        const placeholders = studentIds.map(() => '?').join(',');
        const [rows] = (await DB.query(
            `SELECT DISTINCT parent_id FROM StudentParent WHERE student_id IN (${placeholders})`,
            studentIds
        )) as any[];

        return rows.map((row: any) => row.parent_id);
    }

    /**
     * Insert post parents: only parents of the post's school receive it
     */
    async insertPostParents(postId: number, schoolId: number): Promise<void> {
        await DB.execute(
            `
            INSERT IGNORE INTO PostParent (post_student_id, parent_id)
            SELECT ps.id, sp.parent_id
            FROM PostStudent ps
            INNER JOIN StudentParent sp ON sp.student_id = ps.student_id
            INNER JOIN Parent pa ON pa.id = sp.parent_id
            INNER JOIN Post po ON po.id = ps.post_id
            WHERE ps.post_id = ?
              AND po.school_id = ?
              AND pa.school_id = ?
              AND po.audience = 'parents'
            `,
            [postId, schoolId, schoolId]
        );
    }
}

export const postRepository = new PostRepository();
