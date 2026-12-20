/**
 * Post Service
 *
 * Business logic layer for Post operations
 * Coordinates repository calls, validates data, transforms responses
 */

import { postRepository } from './post.repository';
import { ApiError } from '../../errors/ApiError';
import { generatePaginationLinks } from '../../utils/helper';
import { Images3Client } from '../../utils/s3-client';
import DB from '../../utils/db-client';
import { pollRepository } from '../poll/poll.repository';
import { pollService } from '../poll/poll.service';
import { normalizePostContent } from '../poll/poll.validation';
import type {
    CreatePostRequest,
    CreatePostResponse,
    ListPostsRequest,
    ListPostsResponse,
    ViewPostResponse,
    UpdatePostRequest,
    UpdatePostResponse,
    DeletePostResponse,
    DeleteMultiplePostsRequest,
    DeleteMultiplePostsResponse,
} from './types/post.dto';
import { getPageSize } from '../../utils/pagination';
import { assertOwnedIds } from '../../utils/tenant-guard';
import {
    collectImageInputs,
    isSafeUploadedImageName,
    mergePostImageList,
    resolveImageInput,
    resolveImageInputs,
} from './image-utils';

// Helper: Get all descendant group IDs
async function getAllDescendantGroupIds(
    initialGroupIds: number[],
    schoolId: number
): Promise<number[]> {
    if (!initialGroupIds || initialGroupIds.length === 0) {
        return [];
    }

    // Only start from groups that belong to this school; IDs from other
    // schools are dropped so their members can never become recipients.
    const ownGroups = (await DB.query(
        `SELECT id FROM StudentGroup WHERE id IN (:ids) AND school_id = :school_id`,
        { ids: initialGroupIds, school_id: schoolId }
    )) as any[];
    const ownGroupIds = ownGroups
        .map((g: any) => parseInt(g.id))
        .filter((id: number) => !isNaN(id));

    if (ownGroupIds.length === 0) {
        return [];
    }

    const allGroupIds = new Set<number>(ownGroupIds);
    let currentIds = [...ownGroupIds];

    while (currentIds.length > 0) {
        const childGroups = (await DB.query(
            `SELECT id FROM StudentGroup WHERE sub_group_id IN (:parentIds) AND school_id = :school_id`,
            { parentIds: currentIds, school_id: schoolId }
        )) as any[];

        if (childGroups.length === 0) {
            break;
        }

        const newChildIds = childGroups
            .map((g: any) => parseInt(g.id))
            .filter((id: number) => !allGroupIds.has(id) && !isNaN(id));

        if (newChildIds.length === 0) {
            break;
        }

        newChildIds.forEach((id: number) => allGroupIds.add(id));
        currentIds = newChildIds;
    }

    return Array.from(allGroupIds);
}

export class PostService {
    private async deleteStoredImages(imageNames: string[]): Promise<void> {
        const uniqueNames = Array.from(new Set(imageNames.filter(Boolean)));
        await Promise.all(
            uniqueNames.map(name => Images3Client.deleteFile('images/' + name))
        );
    }

    /**
     * Create new post
     */
    async createPost(
        request: CreatePostRequest,
        adminId: number,
        schoolId: number
    ): Promise<CreatePostResponse> {
        const {
            title,
            description,
            priority,
            audience = 'parents',
            students,
            groups,
            image,
            images,
            poll,
        } = request;

        const shouldAttachParents = audience === 'parents';

        // Every recipient must belong to the admin's school. Checked before
        // any image is stored or any row is written.
        const studentIds = await assertOwnedIds(
            'student',
            Array.isArray(students) ? students : [],
            schoolId
        );
        const groupIds = await assertOwnedIds(
            'group',
            Array.isArray(groups) ? groups : [],
            schoolId
        );

        const imageNames = await resolveImageInputs(
            collectImageInputs(image, images)
        );
        const imageName = imageNames[0] ?? null;
        const content = normalizePostContent({
            title,
            description,
            allowEmpty: Boolean(poll?.question && poll.options?.length),
        });

        // Create post
        const postId = await postRepository.create({
            title: content.title,
            description: content.description,
            priority,
            audience,
            admin_id: adminId,
            school_id: schoolId,
            image: imageName,
        });

        if (poll?.question && poll.options?.length) {
            try {
                await pollRepository.create(
                    postId,
                    poll.question,
                    poll.options
                );
            } catch (error) {
                await postRepository.delete(postId, schoolId);
                throw error;
            }
        }

        await postRepository.insertImages(postId, imageNames);

        // Link individual students
        if (studentIds.length > 0) {
            const studentList = (await DB.query(
                `SELECT st.id FROM Student AS st WHERE st.id IN (:students) AND st.school_id = :school_id`,
                { students: studentIds, school_id: schoolId }
            )) as { id: number }[];

            if (studentList.length > 0) {
                for (const student of studentList) {
                    const postStudent = await DB.execute(
                        `INSERT INTO PostStudent (post_id, student_id) VALUES (:post_id, :student_id)`,
                        { post_id: postId, student_id: student.id }
                    );

                    if (shouldAttachParents) {
                        const studentParents = (await DB.query(
                            `SELECT sp.parent_id
                             FROM StudentParent AS sp
                             INNER JOIN Parent AS pa ON pa.id = sp.parent_id
                             WHERE sp.student_id = :student_id
                               AND pa.school_id = :school_id`,
                            { student_id: student.id, school_id: schoolId }
                        )) as { parent_id: number }[];

                        if (studentParents.length > 0) {
                            const parentInsertData = studentParents.map(
                                (parent: { parent_id: number }) => [
                                    postStudent.insertId,
                                    parent.parent_id,
                                ]
                            );
                            const placeholders = parentInsertData
                                .map(() => '(?, ?)')
                                .join(', ');
                            const flatValues = parentInsertData.flat();
                            await DB.execute(
                                `INSERT INTO PostParent (post_student_id, parent_id) VALUES ${placeholders}`,
                                flatValues
                            );
                        }
                    }
                }
            }
        }

        // Link groups (and descendants)
        if (groupIds.length > 0) {
            const allGroupIds = await getAllDescendantGroupIds(
                groupIds,
                schoolId
            );

            if (allGroupIds.length > 0) {
                const studentList = (await DB.query(
                    `SELECT gm.student_id, gm.group_id
                     FROM GroupMember AS gm
                     INNER JOIN Student AS st ON st.id = gm.student_id
                     WHERE gm.group_id IN (:groups)
                       AND st.school_id = :school_id`,
                    { groups: allGroupIds, school_id: schoolId }
                )) as { student_id: number; group_id: number }[];

                if (studentList.length > 0) {
                    const postStudentInsertData = studentList.map(student => [
                        postId,
                        student.student_id,
                        student.group_id,
                    ]);
                    const placeholders = postStudentInsertData
                        .map(() => '(?, ?, ?)')
                        .join(', ');
                    const flatValues = postStudentInsertData.flat();

                    await DB.query(
                        `INSERT INTO PostStudent (post_id, student_id, group_id) VALUES ${placeholders}`,
                        flatValues
                    );

                    if (shouldAttachParents) {
                        const newPostStudents = (await DB.query(
                            `SELECT id, student_id FROM PostStudent WHERE post_id = :postId AND group_id IS NOT NULL`,
                            { postId }
                        )) as { id: number; student_id: number }[];

                        const studentIdsForParentQuery = newPostStudents.map(
                            ps => ps.student_id
                        );

                        if (studentIdsForParentQuery.length > 0) {
                            const allParents = (await DB.query(
                                `SELECT sp.student_id, sp.parent_id
                                 FROM StudentParent AS sp
                                 INNER JOIN Parent AS pa ON pa.id = sp.parent_id
                                 WHERE sp.student_id IN (:studentIds)
                                   AND pa.school_id = :school_id`,
                                {
                                    studentIds: studentIdsForParentQuery,
                                    school_id: schoolId,
                                }
                            )) as { student_id: number; parent_id: number }[];

                            if (allParents.length > 0) {
                                const postStudentIdMap = new Map(
                                    newPostStudents.map(ps => [
                                        ps.student_id,
                                        ps.id,
                                    ])
                                );

                                const allParentInsertData = allParents
                                    .map(parent => {
                                        const postStudentId =
                                            postStudentIdMap.get(
                                                parent.student_id
                                            );
                                        if (postStudentId) {
                                            return [
                                                postStudentId,
                                                parent.parent_id,
                                            ];
                                        }
                                        return null;
                                    })
                                    .filter(Boolean);

                                if (allParentInsertData.length > 0) {
                                    const parentPlaceholders =
                                        allParentInsertData
                                            .map(() => '(?, ?)')
                                            .join(', ');
                                    const flatParentValues =
                                        allParentInsertData.flat();

                                    await DB.query(
                                        `INSERT INTO PostParent (post_student_id, parent_id) VALUES ${parentPlaceholders}`,
                                        flatParentValues
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }

        return {
            post: {
                id: postId,
                title: content.title,
                description: content.description,
                priority,
            },
        };
    }

    /**
     * Get post list with pagination and filters
     */
    async getPostList(
        request: ListPostsRequest,
        schoolId: number
    ): Promise<ListPostsResponse> {
        const page = request.page || 1;
        const limit = getPageSize(request.perPage);
        const offset = (page - 1) * limit;

        const filters = {
            audience: request.audience || 'parents',
            text: request.text,
            title: request.title,
            description: request.description,
            priority: request.priority,
            sent_at_from: request.sent_at_from,
            sent_at_to: request.sent_at_to,
        };

        const posts = await postRepository.findWithPagination(
            schoolId,
            limit,
            offset,
            filters
        );
        const totalPosts = await postRepository.countWithFilters(
            schoolId,
            filters
        );
        const totalPages = Math.ceil(totalPosts / limit);

        if (page > totalPages && totalPages !== 0) {
            throw new ApiError(400, 'invalid_page');
        }

        const formattedPosts = posts.map(post => ({
            id: post.id,
            title: post.title,
            description: post.description,
            priority: post.priority,
            sent_at: post.sent_at,
            edited_at: post.edited_at,
            read_percent: post.read_percent,
            admin: {
                id: post.admin_id,
                given_name: post.admin_given_name,
                family_name: post.admin_family_name,
            },
            poll: post.poll_id
                ? {
                      id: Number(post.poll_id),
                      question: post.poll_question ?? '',
                  }
                : null,
        }));

        return {
            posts: formattedPosts,
            pagination: {
                current_page: page,
                per_page: limit,
                total_pages: totalPages,
                total_posts: totalPosts,
                next_page: page < totalPages ? page + 1 : null,
                prev_page: page > 1 ? page - 1 : null,
                links: generatePaginationLinks(page, totalPages),
            },
        };
    }

    /**
     * Get post detail by ID
     */
    async getPostDetail(
        postId: number,
        schoolId: number
    ): Promise<ViewPostResponse> {
        const post = await postRepository.findByIdWithStats(postId, schoolId);

        if (!post) {
            throw new ApiError(404, 'post_not_found');
        }

        const galleryImages = await postRepository.findImagesByPostId(postId);
        const images = mergePostImageList(post.image, galleryImages);
        const polls = await pollService.getForPosts([postId]);

        return {
            post: {
                id: post.id,
                title: post.title,
                description: post.description,
                image: images[0] ?? post.image,
                images,
                priority: post.priority,
                sent_at: post.sent_at,
                edited_at: post.edited_at,
                read_count: post.read_count,
                unread_count: post.unread_count,
            },
            admin: {
                id: post.admin_id,
                given_name: post.given_name,
                family_name: post.family_name,
            },
            poll: polls.get(postId) ?? null,
        };
    }

    /**
     * Update post
     */
    async updatePost(
        postId: number,
        request: UpdatePostRequest,
        schoolId: number
    ): Promise<UpdatePostResponse> {
        const { title, description, priority, image, images } = request;

        const post = await postRepository.findById(postId, schoolId);
        if (!post) {
            throw new ApiError(404, 'post_not_found');
        }

        const existingPoll = await pollRepository.findByPostId(postId);
        const content = normalizePostContent({
            title,
            description,
            allowEmpty: Boolean(existingPoll),
        });

        const existingImages = mergePostImageList(
            post.image,
            await postRepository.findImagesByPostId(postId)
        );

        let imageNames = existingImages;
        const hasImagesArray = Array.isArray(images);
        const hasLegacyImage = image !== undefined;

        if (hasImagesArray) {
            imageNames = await resolveImageInputs(
                collectImageInputs(undefined, images)
            );
        } else if (hasLegacyImage) {
            if (image === null) {
                imageNames = [];
            } else if (typeof image === 'string') {
                const trimmed = image.trim();

                if (trimmed === '') {
                    imageNames = [];
                } else if (
                    trimmed === post.image ||
                    (post.image && trimmed.includes(post.image)) ||
                    existingImages.includes(trimmed)
                ) {
                    // no-op: keep current gallery
                } else if (isSafeUploadedImageName(trimmed)) {
                    imageNames = [trimmed];
                } else if (trimmed.startsWith('data:')) {
                    imageNames = [await resolveImageInput(trimmed)];
                } else {
                    throw new ApiError(400, 'invalid_image_format');
                }
            } else {
                throw new ApiError(400, 'invalid_image_format');
            }
        }

        const imageName = imageNames[0] ?? null;

        if (hasImagesArray || hasLegacyImage) {
            const removedImages = existingImages.filter(
                name => !imageNames.includes(name)
            );
            await this.deleteStoredImages(removedImages);
            await postRepository.replaceImages(postId, imageNames);
        }

        await postRepository.update({
            title: content.title,
            description: content.description,
            priority,
            image: imageName,
            id: postId,
            school_id: schoolId,
        });

        await postRepository.resetPushNotifications(postId);

        return {
            message: 'postUpdated',
        };
    }

    /**
     * Delete post
     */
    async deletePost(
        postId: number,
        schoolId: number
    ): Promise<DeletePostResponse> {
        const post = await postRepository.findById(postId, schoolId);

        if (!post) {
            throw new ApiError(404, 'Post not found');
        }

        const storedImages = await postRepository.findAllImageNamesByPostIds([
            postId,
        ]);
        await this.deleteStoredImages(storedImages);

        await postRepository.delete(postId, schoolId);

        return {
            message: 'postDeleted',
        };
    }

    /**
     * Delete multiple posts
     */
    async deleteMultiplePosts(
        request: DeleteMultiplePostsRequest,
        schoolId: number
    ): Promise<DeleteMultiplePostsResponse> {
        const { postIds } = request;

        if (!postIds || !Array.isArray(postIds) || postIds.length === 0) {
            throw new ApiError(400, 'invalid_or_missing_post_ids');
        }

        const postsInfo = await postRepository.findByIdsForDeletion(
            postIds,
            schoolId
        );

        if (postsInfo.length === 0) {
            throw new ApiError(404, 'No posts found');
        }

        const storedImages = await postRepository.findAllImageNamesByPostIds(
            postsInfo.map(post => post.id)
        );
        await this.deleteStoredImages(storedImages);

        await postRepository.deleteMultiple(postIds, schoolId);

        return {
            message: 'postsDeleted',
            deletedCount: postsInfo.length,
        };
    }

    // ==================== View Operations ====================

    /**
     * Ensure the post exists and belongs to the admin's school.
     * Every post sub-resource (students, groups, parents, push) is reached
     * through the post, so this single check prevents cross-school access.
     */
    private async assertPostInSchool(
        postId: number,
        schoolId: number
    ): Promise<void> {
        const post = await postRepository.findById(postId, schoolId);
        if (!post) {
            throw new ApiError(404, 'post_not_found');
        }
    }

    /**
     * Get students for a post with pagination
     */
    async getPostStudents(
        postId: number,
        page: number,
        filters: {
            email?: string;
            student_number?: string;
        },
        schoolId: number
    ) {
        const perPage = 10;

        await this.assertPostInSchool(postId, schoolId);

        const { students, total } = await postRepository.findStudentsForPost(
            postId,
            page,
            perPage,
            filters
        );

        // Get parents for each student
        const studentsWithParents = await Promise.all(
            students.map(async student => {
                const parents = await postRepository.findParentsForStudent(
                    student.post_student_id
                );

                return {
                    id: student.id,
                    email: student.email,
                    phone_number: student.phone_number,
                    given_name: student.given_name,
                    family_name: student.family_name,
                    student_number: student.student_number,
                    post_student_id: student.post_student_id,
                    viewed_at: student.viewed_at ?? null,
                    parents: parents.map(parent => ({
                        id: parent.id,
                        given_name: parent.given_name,
                        family_name: parent.family_name,
                        viewed_at: parent.viewed_at || false,
                    })),
                };
            })
        );

        const totalPages = Math.ceil(total / perPage);
        const prevPage = page > 1 ? page - 1 : null;
        const nextPage = page < totalPages ? page + 1 : null;

        return {
            students: studentsWithParents,
            pagination: {
                current_page: page,
                per_page: perPage,
                total_pages: totalPages,
                total_students: total,
                next_page: nextPage,
                prev_page: prevPage,
                links: generatePaginationLinks(page, totalPages),
            },
        };
    }

    /**
     * Get student parents for a post
     */
    async getPostStudentParents(
        postId: number,
        studentId: number,
        schoolId: number
    ) {
        await this.assertPostInSchool(postId, schoolId);

        const result = await postRepository.findStudentWithParentsByPostStudent(
            postId,
            studentId
        );

        if (!result) {
            throw new ApiError(404, 'Student not found in this post');
        }

        return {
            student: result.student,
            parents: result.parents,
        };
    }

    /**
     * Get groups for a post with pagination
     */
    async getPostGroups(
        postId: number,
        page: number,
        filters: { name?: string },
        schoolId: number
    ) {
        const perPage = 10;

        await this.assertPostInSchool(postId, schoolId);

        // Get groups with pagination
        const { groups, total } = await postRepository.findGroupsForPost(
            postId,
            page,
            perPage,
            filters
        );

        const totalPages = Math.ceil(total / perPage);
        const prevPage = page > 1 ? page - 1 : null;
        const nextPage = page < totalPages ? page + 1 : null;

        return {
            groups,
            pagination: {
                current_page: page,
                per_page: perPage,
                total_pages: totalPages,
                total_groups: total,
                next_page: nextPage,
                prev_page: prevPage,
                links: generatePaginationLinks(page, totalPages),
            },
        };
    }

    /**
     * Get group students for a post
     */
    async getGroupStudents(
        postId: number,
        groupId: number,
        page: number,
        filters: { email?: string; student_number?: string },
        schoolId: number
    ) {
        const perPage = 10;

        await this.assertPostInSchool(postId, schoolId);

        // Verify group exists in this school
        const group = await postRepository.findGroupById(groupId, schoolId);
        if (!group) {
            throw new ApiError(404, 'Group not found');
        }

        // Get students with pagination
        const { students, total } = await postRepository.findGroupStudents(
            postId,
            groupId,
            page,
            perPage,
            filters
        );

        // Get parents for each student
        const studentsWithParents = await Promise.all(
            students.map(async student => {
                const parents = await postRepository.findParentsForStudent(
                    student.post_student_id
                );

                return {
                    id: student.id,
                    email: student.email,
                    phone_number: student.phone_number,
                    given_name: student.given_name,
                    family_name: student.family_name,
                    student_number: student.student_number,
                    post_student_id: student.post_student_id,
                    viewed_at: student.viewed_at ?? null,
                    parents: parents.map(parent => ({
                        id: parent.id,
                        given_name: parent.given_name,
                        family_name: parent.family_name,
                        viewed_at: parent.viewed_at || false,
                    })),
                };
            })
        );

        const totalPages = Math.ceil(total / perPage);
        const prevPage = page > 1 ? page - 1 : null;
        const nextPage = page < totalPages ? page + 1 : null;

        return {
            group,
            students: studentsWithParents,
            pagination: {
                current_page: page,
                per_page: perPage,
                total_pages: totalPages,
                total_students: total,
                next_page: nextPage,
                prev_page: prevPage,
                links: generatePaginationLinks(page, totalPages),
            },
        };
    }

    /**
     * Get group student parent for a post
     */
    async getGroupStudentParent(
        postId: number,
        groupId: number,
        studentId: number,
        schoolId: number
    ) {
        await this.assertPostInSchool(postId, schoolId);

        const result = await postRepository.findGroupStudentWithParents(
            postId,
            groupId,
            studentId,
            schoolId
        );

        if (!result) {
            throw new ApiError(404, 'Student not found in this group or post');
        }

        return result;
    }

    // ==================== Retry Push Operations ====================

    /**
     * Retry push notification for a group
     */
    async retryGroupPush(postId: number, groupId: number, schoolId: number) {
        await this.assertPostInSchool(postId, schoolId);

        // Verify group exists in this school
        const group = await postRepository.findGroupById(groupId, schoolId);
        if (!group) {
            throw new ApiError(404, 'Group not found');
        }

        await postRepository.resetGroupPushNotifications(postId, groupId);

        return { message: 'notificationReSent' };
    }

    /**
     * Retry push notification for a student
     */
    async retryStudentPush(
        postId: number,
        studentId: number,
        schoolId: number
    ) {
        await this.assertPostInSchool(postId, schoolId);

        await postRepository.resetStudentPushNotifications(postId, studentId);

        return { message: 'notificationReSent' };
    }

    /**
     * Retry push notification for a parent
     */
    async retryParentPush(postId: number, parentId: number, schoolId: number) {
        await this.assertPostInSchool(postId, schoolId);

        await postRepository.resetParentPushNotification(postId, parentId);

        return { message: 'notificationReSent' };
    }

    // ==================== Update Senders ====================

    /**
     * Update post senders (students and groups)
     */
    async updatePostSenders(
        postId: number,
        schoolId: number,
        studentIds: number[],
        groupIds: number[]
    ) {
        // Verify post exists and belongs to school
        const post = await postRepository.findById(postId, schoolId);
        if (!post) {
            throw new ApiError(404, 'Post not found');
        }
        if (post.school_id !== schoolId) {
            throw new ApiError(403, 'Forbidden');
        }

        // Every recipient must belong to the admin's school. Checked before
        // the existing recipients are removed.
        const ownStudentIds = await assertOwnedIds(
            'student',
            studentIds,
            schoolId
        );
        const ownGroupIds = await assertOwnedIds('group', groupIds, schoolId);

        try {
            // Start transaction
            await DB.query('START TRANSACTION');

            // Delete existing relationships
            await postRepository.deletePostStudents(postId);
            await postRepository.deletePostGroups(postId);

            // Individual students
            await postRepository.insertPostStudents(
                postId,
                ownStudentIds,
                schoolId
            );

            // Group members (including descendant groups), same layout as
            // createPost: one PostStudent row per member with its group_id
            const allGroupIds = await getAllDescendantGroupIds(
                ownGroupIds,
                schoolId
            );
            await postRepository.insertGroupPostStudents(
                postId,
                allGroupIds,
                schoolId
            );
            await postRepository.insertPostGroups(
                postId,
                ownGroupIds,
                schoolId
            );

            // Rebuild post parents only for parent audience
            if (post.audience === 'parents') {
                await postRepository.insertPostParents(postId, schoolId);
            }

            // Commit transaction
            await DB.query('COMMIT');

            return { message: 'post_sender_updated_successfully' };
        } catch (error) {
            // Rollback on error
            await DB.query('ROLLBACK');
            throw error;
        }
    }
}

export const postService = new PostService();
