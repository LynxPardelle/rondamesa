import { AccessError } from './access.mjs';

export async function getAccessStore() {
  const [{ getDb }, commands] = await Promise.all([
    import('../shared/dynamo.mjs'),
    import('@aws-sdk/lib-dynamodb'),
  ]);
  const { db, table } = await getDb();
  return dynamoAccessStore(db, table, commands);
}

export function dynamoAccessStore(db, table, commands) {
  const { GetCommand, TransactGetCommand, TransactWriteCommand, QueryCommand } =
    commands;
  return {
    async get(Key) {
      const response = await db.send(
        new GetCommand({ TableName: table, Key, ConsistentRead: true }),
      );
      return response.Item;
    },
    async readTogether(keys) {
      const response = await db.send(
        new TransactGetCommand({
          TransactItems: keys.map((Key) => ({
            Get: { TableName: table, Key },
          })),
        }),
      );
      return response.Responses.map(({ Item }) => Item);
    },
    async write(operations) {
      const TransactItems = operations.map((operation) => {
        const [[type, item]] = Object.entries(operation);
        return { [type]: { TableName: table, ...item } };
      });
      try {
        await db.send(new TransactWriteCommand({ TransactItems }));
      } catch (error) {
        const conditions = error.CancellationReasons?.map(
          (reason) => reason.Code,
        );
        if (
          error.name === 'TransactionCanceledException' &&
          conditions?.includes('ConditionalCheckFailed')
        ) {
          const denied = new AccessError(403, 'ACCESS_DENIED');
          denied.failedOperations = conditions;
          throw denied;
        }
        if (
          error.name === 'TransactionConflictException' ||
          conditions?.includes('TransactionConflict')
        ) {
          throw new AccessError(409, 'TRY_AGAIN');
        }
        throw error;
      }
    },
    async guestSlots(sessionId) {
      // At most 24 small slot items can exist. Expired rows may still await TTL cleanup.
      const page = await db.send(
        new QueryCommand({
          TableName: table,
          ConsistentRead: true,
          KeyConditionExpression: 'pk = :session AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: {
            ':session': 'SESSION#' + sessionId,
            ':prefix': 'SLOT#',
          },
        }),
      );
      return page.Items ?? [];
    },
    async *connections(pk) {
      let cursor;
      do {
        const page = await db.send(
          new QueryCommand({
            TableName: table,
            ConsistentRead: true,
            ExclusiveStartKey: cursor,
            Limit: 16,
            KeyConditionExpression:
              'pk = :session AND begins_with(sk, :prefix)',
            ExpressionAttributeValues: {
              ':session': pk,
              ':prefix': 'CONNECTION#',
            },
          }),
        );
        yield page.Items ?? [];
        cursor = page.LastEvaluatedKey;
      } while (cursor);
    },
  };
}
