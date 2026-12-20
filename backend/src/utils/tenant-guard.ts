/**
 * Cross-tenant (school) isolation helpers.
 *
 * Every Student, Parent and StudentGroup row belongs to exactly one school.
 * IDs that arrive from a request must be checked against the caller's
 * school before they are used to create relationships, otherwise an admin
 * of school A could link records of school B into their own school.
 *
 * Failures never reveal which IDs belong to another school: a foreign ID
 * is reported exactly like an ID that does not exist.
 */

import { Connection } from 'mysql2/promise';
import DB from './db-client';
import { ApiError } from '../errors/ApiError';

export type TenantEntity = 'student' | 'parent' | 'group';

// Fixed table names (never taken from input) so the query stays static.
const ENTITY_TABLE: Record<TenantEntity, string> = {
    student: 'Student',
    parent: 'Parent',
    group: 'StudentGroup',
};

const ENTITY_NOT_FOUND: Record<TenantEntity, string> = {
    student: 'student_not_found',
    parent: 'parent_not_found',
    group: 'group_not_found',
};

/**
 * Normalise a list of IDs to unique positive integers.
 * Non-numeric or non-positive values are kept as NaN so that the caller's
 * ownership check fails for them instead of silently dropping them.
 */
export function uniqueIds(
    ids: readonly unknown[] | null | undefined
): number[] {
    if (!ids || !Array.isArray(ids)) return [];
    const result = new Set<number>();
    for (const raw of ids) {
        const id = typeof raw === 'number' ? raw : Number(raw);
        result.add(Number.isInteger(id) && id > 0 ? id : NaN);
    }
    return Array.from(result);
}

/**
 * Return the subset of `ids` that belongs to `schoolId`.
 */
export async function findOwnedIds(
    entity: TenantEntity,
    ids: readonly unknown[],
    schoolId: number | string,
    connection?: Connection
): Promise<number[]> {
    const requested = uniqueIds(ids).filter(id => !Number.isNaN(id));
    if (requested.length === 0) return [];

    const sql = `SELECT id FROM ${ENTITY_TABLE[entity]} WHERE id IN (:ids) AND school_id = :school_id`;
    const params = { ids: requested, school_id: schoolId };
    const rows = (
        connection
            ? await DB.queryWithConnection(connection, sql, params)
            : await DB.query(sql, params)
    ) as Array<{ id: number }>;

    return rows.map(row => Number(row.id));
}

/**
 * Throw a 404 unless every ID in `ids` belongs to `schoolId`.
 * Returns the de-duplicated list of IDs on success.
 */
export async function assertOwnedIds(
    entity: TenantEntity,
    ids: readonly unknown[] | null | undefined,
    schoolId: number | string,
    connection?: Connection
): Promise<number[]> {
    const requested = uniqueIds(ids);
    if (requested.length === 0) return [];

    if (requested.some(id => Number.isNaN(id))) {
        throw new ApiError(404, ENTITY_NOT_FOUND[entity]);
    }

    const owned = new Set(
        await findOwnedIds(entity, requested, schoolId, connection)
    );
    if (requested.some(id => !owned.has(id))) {
        throw new ApiError(404, ENTITY_NOT_FOUND[entity]);
    }

    return requested;
}
