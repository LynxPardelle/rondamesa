import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function createFixtureTable(t, endpoint) {
  const url = new URL(endpoint);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:');
  const { DynamoDBClient, CreateTableCommand, DeleteTableCommand, waitUntilTableExists } =
    await import('@aws-sdk/client-dynamodb');
  const commands = await import('@aws-sdk/lib-dynamodb');
  const client = new DynamoDBClient({
    endpoint,
    region: 'us-east-1',
    credentials: { accessKeyId: 'localFixture', secretAccessKey: 'localFixture' },
  });
  const table = 'rondamesa-pilot-fixture-' + randomUUID();
  await client.send(
    new CreateTableCommand({
      TableName: table,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'pk', AttributeType: 'S' },
        { AttributeName: 'sk', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
    }),
  );
  t.after(async () => {
    try {
      await client.send(new DeleteTableCommand({ TableName: table }));
    } finally {
      client.destroy();
    }
  });
  await waitUntilTableExists(
    { client, maxWaitTime: 25, minDelay: 1, maxDelay: 2 },
    { TableName: table },
  );
  const db = commands.DynamoDBDocumentClient.from(client);
  return { db, table, commands };
}
