import { createHash } from 'node:crypto';
import { getDb } from '../shared/dynamo.mjs';

const day = 86400;
const partition = (id) => 'SESSION#' + id;
const memberKey = (actor) => 'MEMBER#' + actor;
const eventKey = (version) => 'EVENT#' + String(version).padStart(16, '0');
const receiptKey = (actor, op, key) =>
  'IDEMP#' + actor + '#' + op + '#' + createHash('sha256').update(key).digest('hex');

export async function getSessionStore() {
  return new SessionStore(await getDb());
}

export class SessionStore {
  constructor({ db, table, TransactWriteCommand, TransactGetCommand }) {
    Object.assign(this, { db, table, TransactWriteCommand, TransactGetCommand });
  }

  async create(state, actor) {
    const pk = partition(state.sessionId);
    const items = [
      { ...state, pk, sk: 'STATE', hostId: actor },
      { pk, sk: memberKey(actor), role: 'host', active: true },
    ];
    await this.db.send(
      new this.TransactWriteCommand({
        TransactItems: items.map((Item) => ({
          Put: { TableName: this.table, Item, ConditionExpression: 'attribute_not_exists(pk)' },
        })),
      }),
    );
  }

  async snapshot(id, actor, operation, key) {
    const pk = partition(id);
    const keys = ['STATE', memberKey(actor)];
    if (key) keys.push(receiptKey(actor, operation, key));
    const request = new this.TransactGetCommand({
      TransactItems: keys.map((sk) => ({
        Get: { TableName: this.table, Key: { pk, sk } },
      })),
    });
    const { Responses } = await this.db.send(request);
    const [row, member, receipt] = Responses.map((record) => record.Item);
    const now = Math.floor(Date.now() / 1000);
    if (
      !row ||
      row.hostId !== actor ||
      member?.role !== 'host' ||
      member.active !== true ||
      (member.expiresAt !== undefined && member.expiresAt <= now) ||
      (row.expiresAt !== undefined && row.expiresAt <= now)
    )
      return { state: null };
    const { sessionId, name, turnOrder, activeIndex, round, version, status, closedAt, expiresAt } =
      row;
    const state = { sessionId, name, turnOrder, activeIndex, round, version, status };
    if (status === 'closed') Object.assign(state, { closedAt, expiresAt });
    return { state, receipt: receipt?.expiresAt > now ? receipt.receipt : undefined };
  }

  async commit(actor, operation, { state, receipt }) {
    const TableName = this.table;
    const pk = partition(state.sessionId);
    const now = Math.floor(Date.now() / 1000);
    const member = {
      TableName,
      Key: { pk, sk: memberKey(actor) },
      ConditionExpression:
        '#role = :host AND #active = :yes AND (attribute_not_exists(expiresAt) OR expiresAt > :now)',
      ExpressionAttributeNames: { '#role': 'role', '#active': 'active' },
      ExpressionAttributeValues: { ':host': 'host', ':yes': true, ':now': now },
    };
    const membership =
      operation === 'close'
        ? {
            Update: {
              ...member,
              UpdateExpression: 'SET expiresAt = :retire',
              ExpressionAttributeValues: {
                ...member.ExpressionAttributeValues,
                ':retire': state.expiresAt,
              },
            },
          }
        : { ConditionCheck: member };
    const closing = state.status === 'closed';
    const Update = {
      TableName,
      Key: { pk, sk: 'STATE' },
      ConditionExpression: 'hostId = :actor AND #version = :previous AND #status = :open',
      UpdateExpression:
        'SET #version = :next, activeIndex = :index, #round = :round' +
        (closing ? ', #status = :closed, closedAt = :closedAt, expiresAt = :retire' : ''),
      ExpressionAttributeNames: { '#version': 'version', '#status': 'status', '#round': 'round' },
      ExpressionAttributeValues: {
        ':actor': actor,
        ':previous': state.version - 1,
        ':open': 'open',
        ':next': state.version,
        ':index': state.activeIndex,
        ':round': state.round,
        ...(closing
          ? { ':closed': 'closed', ':closedAt': state.closedAt, ':retire': state.expiresAt }
          : {}),
      },
    };
    const receiptItem = {
      pk,
      sk: receiptKey(actor, operation, receipt.idempotencyKey),
      receipt,
      expiresAt: now + day,
    };
    const eventItem = { pk, sk: eventKey(state.version), state, expiresAt: now + day };
    try {
      await this.db.send(
        new this.TransactWriteCommand({
          TransactItems: [
            membership,
            { Update },
            {
              Put: {
                TableName,
                Item: receiptItem,
                ConditionExpression: 'attribute_not_exists(pk) OR expiresAt <= :now',
                ExpressionAttributeValues: { ':now': now },
              },
            },
            {
              Put: { TableName, Item: eventItem, ConditionExpression: 'attribute_not_exists(pk)' },
            },
          ],
        }),
      );
      return true;
    } catch (error) {
      if (isContention(error)) return false;
      throw error;
    }
  }
}

export function isContention(error) {
  return (
    error.name === 'TransactionConflictException' ||
    (error.name === 'TransactionCanceledException' &&
      error.CancellationReasons?.some((reason) =>
        ['ConditionalCheckFailed', 'TransactionConflict'].includes(reason.Code),
      ))
  );
}
