import { createHash } from 'crypto';
import {
    DeleteItemCommand,
    DeleteItemCommandInput,
    DeleteItemCommandOutput,
    DynamoDBClient,
    GetItemCommand,
    GetItemCommandInput,
    GetItemCommandOutput,
    UpdateItemCommand,
    UpdateItemCommandInput,
    UpdateItemCommandOutput,
} from '@aws-sdk/client-dynamodb';
import { ClientRateLimitInfo, Options, Store } from 'express-rate-limit';
import { config } from '../config';

export interface RateLimitDynamoDB {
    getItem(input: GetItemCommandInput): Promise<GetItemCommandOutput>;
    updateItem(input: UpdateItemCommandInput): Promise<UpdateItemCommandOutput>;
    deleteItem(input: DeleteItemCommandInput): Promise<DeleteItemCommandOutput>;
}

const dynamoDBClient = new DynamoDBClient({
    region: config.SERVICE_REGION,
});

const defaultDynamoDB: RateLimitDynamoDB = {
    getItem: input => dynamoDBClient.send(new GetItemCommand(input)),
    updateItem: input => dynamoDBClient.send(new UpdateItemCommand(input)),
    deleteItem: input => dynamoDBClient.send(new DeleteItemCommand(input)),
};

function isConditionalCheckFailure(error: unknown): boolean {
    return (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        error.name === 'ConditionalCheckFailedException'
    );
}

function getNumberAttribute(
    item: Record<string, { N?: string }> | undefined,
    name: string
): number | undefined {
    const value = item?.[name]?.N;
    if (value === undefined) return undefined;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid ${name} value in rate-limit store.`);
    }
    return parsed;
}

export class DynamoDBRateLimitStore implements Store {
    public localKeys = false;
    private windowMs = 15 * 60 * 1000;

    constructor(
        private readonly tableName: string,
        private readonly scope: string,
        private readonly dynamoDB: RateLimitDynamoDB = defaultDynamoDB
    ) {}

    init(options: Options): void {
        this.windowMs = options.windowMs;
    }

    async get(key: string): Promise<ClientRateLimitInfo | undefined> {
        const result = await this.dynamoDB.getItem({
            TableName: this.tableName,
            Key: { id: { S: this.getStorageKey(key) } },
            ConsistentRead: true,
        });
        const totalHits = getNumberAttribute(result.Item, 'totalHits');
        const resetTimeMs = getNumberAttribute(result.Item, 'resetTimeMs');

        if (
            totalHits === undefined ||
            resetTimeMs === undefined ||
            resetTimeMs <= Date.now()
        ) {
            return undefined;
        }

        return { totalHits, resetTime: new Date(resetTimeMs) };
    }

    async increment(key: string): Promise<ClientRateLimitInfo> {
        const storageKey = this.getStorageKey(key);

        for (let attempt = 0; attempt < 5; attempt += 1) {
            const now = Date.now();
            const resetTimeMs = now + this.windowMs;
            const expiresAt = Math.ceil(resetTimeMs / 1000);

            try {
                const result = await this.dynamoDB.updateItem({
                    TableName: this.tableName,
                    Key: { id: { S: storageKey } },
                    UpdateExpression:
                        'SET #totalHits = if_not_exists(#totalHits, :zero) + :one, #resetTimeMs = if_not_exists(#resetTimeMs, :resetTimeMs), #expiresAt = if_not_exists(#expiresAt, :expiresAt)',
                    ConditionExpression:
                        'attribute_not_exists(#resetTimeMs) OR #resetTimeMs > :nowMs',
                    ExpressionAttributeNames: {
                        '#totalHits': 'totalHits',
                        '#resetTimeMs': 'resetTimeMs',
                        '#expiresAt': 'expiresAt',
                    },
                    ExpressionAttributeValues: {
                        ':zero': { N: '0' },
                        ':one': { N: '1' },
                        ':resetTimeMs': { N: String(resetTimeMs) },
                        ':expiresAt': { N: String(expiresAt) },
                        ':nowMs': { N: String(now) },
                    },
                    ReturnValues: 'ALL_NEW',
                });
                const totalHits = getNumberAttribute(
                    result.Attributes,
                    'totalHits'
                );
                const storedResetTimeMs = getNumberAttribute(
                    result.Attributes,
                    'resetTimeMs'
                );

                if (
                    totalHits === undefined ||
                    storedResetTimeMs === undefined
                ) {
                    throw new Error(
                        'Rate-limit store returned an incomplete counter.'
                    );
                }

                return {
                    totalHits,
                    resetTime: new Date(storedResetTimeMs),
                };
            } catch (error) {
                if (!isConditionalCheckFailure(error)) throw error;

                try {
                    await this.dynamoDB.deleteItem({
                        TableName: this.tableName,
                        Key: { id: { S: storageKey } },
                        ConditionExpression:
                            'attribute_not_exists(#resetTimeMs) OR #resetTimeMs <= :nowMs',
                        ExpressionAttributeNames: {
                            '#resetTimeMs': 'resetTimeMs',
                        },
                        ExpressionAttributeValues: {
                            ':nowMs': { N: String(now) },
                        },
                    });
                } catch (deleteError) {
                    if (!isConditionalCheckFailure(deleteError)) {
                        throw deleteError;
                    }
                }
            }
        }

        throw new Error('Unable to reset an expired rate-limit counter.');
    }

    async decrement(key: string): Promise<void> {
        try {
            await this.dynamoDB.updateItem({
                TableName: this.tableName,
                Key: { id: { S: this.getStorageKey(key) } },
                UpdateExpression: 'ADD #totalHits :negativeOne',
                ConditionExpression:
                    'attribute_exists(#totalHits) AND #totalHits > :zero AND #resetTimeMs > :nowMs',
                ExpressionAttributeNames: {
                    '#totalHits': 'totalHits',
                    '#resetTimeMs': 'resetTimeMs',
                },
                ExpressionAttributeValues: {
                    ':negativeOne': { N: '-1' },
                    ':zero': { N: '0' },
                    ':nowMs': { N: String(Date.now()) },
                },
            });
        } catch (error) {
            if (!isConditionalCheckFailure(error)) throw error;
        }
    }

    async resetKey(key: string): Promise<void> {
        await this.dynamoDB.deleteItem({
            TableName: this.tableName,
            Key: { id: { S: this.getStorageKey(key) } },
        });
    }

    private getStorageKey(key: string): string {
        const hashedKey = createHash('sha256').update(key).digest('hex');
        return `${this.scope}#${hashedKey}`;
    }
}
