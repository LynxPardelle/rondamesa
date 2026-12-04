// Run only against the RondaMesa testing stack. No production argument.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionStore } from '../services/sessions/store.mjs';
import { mutateForHost } from '../services/turns/commands.mjs';

const requireServices = createRequire(
  new URL('../services/package.json', import.meta.url),
);
const sdk = requireServices('@aws-sdk/client-dynamodb');
const doc = requireServices('@aws-sdk/lib-dynamodb');
const stackName = 'rondamesa-testing';
const region = 'us-east-1';
const run = randomUUID();
const target = 'rondamesa-testing-restore-' + run;
const actor = 'qa-restauracion-' + run;
const name = 'QA RondaMesa PITR ' + run;

function cloudformation(command, ...parameters) {
  return JSON.parse(
    execFileSync(
      'aws',
      [
        'cloudformation',
        command,
        '--stack-name',
        stackName,
        '--region',
        region,
        '--no-cli-pager',
        '--output',
        'json',
        ...parameters,
      ],
      { encoding: 'utf8' },
    ),
  );
}

async function recoveryWindow(client, TableName) {
  const result = await client.send(
    new sdk.DescribeContinuousBackupsCommand({ TableName }),
  );
  return result.ContinuousBackupsDescription.PointInTimeRecoveryDescription;
}

async function awaitRestorable(client, table, point) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const window = await recoveryWindow(client, table);
    assert.equal(window.PointInTimeRecoveryStatus, 'ENABLED');
    assert.ok(
      !window.EarliestRestorableDateTime ||
        window.EarliestRestorableDateTime <= point,
      'The selected point is outside the PITR window',
    );
    if (window.LatestRestorableDateTime >= point) return;
    if (attempt % 4 === 0)
      console.log('Waiting for recoverable time', point.toISOString());
    await delay(15000);
  }
  throw new Error('PITR did not reach the fixture time in 30 minutes');
}

async function restoreAcceptance() {
  const stack = cloudformation('describe-stacks').Stacks[0];
  assert.equal(stack.StackName, stackName);
  assert.equal(
    stack.Parameters.find((p) => p.ParameterKey === 'Stage')?.ParameterValue,
    'testing',
  );
  const physical = cloudformation(
    'describe-stack-resource',
    '--logical-resource-id',
    'SessionsTable',
  ).StackResourceDetail;
  const table = stack.Outputs.find(
    (row) => row.OutputKey === 'DataTable',
  )?.OutputValue;
  assert.equal(physical.PhysicalResourceId, table);
  assert.equal(physical.ResourceType, 'AWS::DynamoDB::Table');
  assert.ok(table && target !== table);
  const client = new sdk.DynamoDBClient({ region });
  const db = doc.DynamoDBDocumentClient.from(client);
  const store = new SessionStore({ db, table, ...doc });
  const source = (
    await client.send(new sdk.DescribeTableCommand({ TableName: table }))
  ).Table;
  const tags = (
    await client.send(
      new sdk.ListTagsOfResourceCommand({ ResourceArn: source.TableArn }),
    )
  ).Tags;
  assert.equal(tags.find((t) => t.Key === 'Stage')?.Value, 'testing');
  assert.equal(tags.find((t) => t.Key === 'Product')?.Value, 'rondamesa');
  assert.equal(
    (await recoveryWindow(client, table)).PointInTimeRecoveryStatus,
    'ENABLED',
  );
  const pk = 'SESSION#' + run;
  let seeded = false;
  let restoredTableId;
  try {
    await store.create(
      {
        sessionId: run,
        name,
        turnOrder: ['Ana ficticia', 'Teo ficticio'],
        activeIndex: 0,
        round: 1,
        version: 0,
        status: 'open',
      },
      actor,
    );
    seeded = true;
    const advance = await mutateForHost(store, run, actor, 'advance', {
      expectedVersion: 0,
      idempotencyKey: 'qa-advance',
    });
    const point = new Date((Math.ceil(Date.now() / 1000) + 3) * 1000);
    await delay(point.getTime() - Date.now() + 3000);
    const close = await mutateForHost(store, run, actor, 'close', {
      expectedVersion: 1,
      idempotencyKey: 'qa-close',
    });
    assert.equal(close.state.version, 2);
    await awaitRestorable(client, table, point);
    console.log(
      'Restoring testing fixture',
      JSON.stringify({ point: point.toISOString(), target }),
    );
    const restoredTable = await client.send(
      new sdk.RestoreTableToPointInTimeCommand({
        SourceTableArn: source.TableArn,
        TargetTableName: target,
        RestoreDateTime: point,
        BillingModeOverride: 'PAY_PER_REQUEST',
      }),
    );
    // RestoreSummary is transient. DynamoDB drops it from DescribeTable once ACTIVE.
    const issued = restoredTable.TableDescription;
    assert.equal(issued.TableName, target);
    restoredTableId =
      issued.TableId ??
      (
        await client.send(
          new sdk.DescribeTableCommand({
            TableName: target,
          }),
        )
      ).Table.TableId;
    assert.ok(restoredTableId && restoredTableId !== source.TableId);
    await sdk.waitUntilTableExists(
      { client, maxWaitTime: 7200, minDelay: 15, maxDelay: 30 },
      { TableName: target },
    );
    const copy = new SessionStore({ db, table: target, ...doc });
    const [restored, live] = await Promise.all([
      copy.snapshot(run, actor, 'advance', 'qa-advance'),
      store.snapshot(run, actor, 'close', 'qa-close'),
    ]);
    assert.deepEqual(restored.state, advance.state);
    assert.deepEqual(restored.receipt, advance.receipt);
    assert.equal(live.state.version, 2);
    assert.equal(live.state.status, 'closed');
    console.log(
      'Recovered fixture and original receipt',
      JSON.stringify({
        point: point.toISOString(),
        session: run,
        restored: restored.state.version,
        source: live.state.version,
      }),
    );
  } finally {
    try {
      if (restoredTableId) {
        await sdk.waitUntilTableExists(
          { client, maxWaitTime: 7200 },
          { TableName: target },
        );
        const description = (
          await client.send(new sdk.DescribeTableCommand({ TableName: target }))
        ).Table;
        assert.equal(description.TableId, restoredTableId);
        assert.equal(description.TableName, target);
        await client.send(new sdk.DeleteTableCommand({ TableName: target }));
        await sdk.waitUntilTableNotExists(
          { client, maxWaitTime: 1800, minDelay: 5 },
          { TableName: target },
        );
        console.log('Deleted verified restore table', target);
      }
    } finally {
      if (seeded) {
        const item = (
          await db.send(
            new doc.GetCommand({
              TableName: table,
              Key: { pk, sk: 'STATE' },
              ConsistentRead: true,
            }),
          )
        ).Item;
        assert.ok(item && item.name === name && item.hostId === actor);
        const rows = await db.send(
          new doc.QueryCommand({
            TableName: table,
            KeyConditionExpression: 'pk = :pk',
            ExpressionAttributeValues: { ':pk': pk },
            ProjectionExpression: 'pk, sk',
            ConsistentRead: true,
          }),
        );
        assert.ok(rows.Items.length >= 2 && !rows.LastEvaluatedKey);
        for (const key of rows.Items)
          await db.send(new doc.DeleteCommand({ TableName: table, Key: key }));
        console.log('Deleted source fixture', run);
      }
      client.destroy();
    }
  }
}

await restoreAcceptance();
