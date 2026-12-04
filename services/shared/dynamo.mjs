let connection;

export async function getDb() {
  if (!connection) {
    const [{ DynamoDBClient }, commands] = await Promise.all([
      import('@aws-sdk/client-dynamodb'),
      import('@aws-sdk/lib-dynamodb'),
    ]);
    const table = process.env.TABLE_NAME;
    if (!table) throw new Error('TABLE_NAME is required');
    connection = {
      ...commands,
      db: commands.DynamoDBDocumentClient.from(new DynamoDBClient({})),
      table,
    };
  }
  return connection;
}
