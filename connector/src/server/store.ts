// The one table. Every item has a partition key `pk` and a sort key `sk`; `expiresAt` (epoch seconds)
// lets DynamoDB's TTL delete expired items for free.
//
//   USER#<userId> / PROFILE              the user's record (time zone, settings, last sync)
//   USER#<userId> / SNAP#<name>          latest snapshot of one kind (habits, before/after, practice)
//   USER#<userId> / RECAP#<endedAt>#<id> one recap
//   USER#<userId> / DRILL#<id>           one drill card
//   USER#<userId> / PACKET#<date>#<id>   one lesson packet
//   USER#<userId> / TOKREF#<hash>        pointer to one of the user's tokens (for delete-my-data)
//   TOKEN#<hash>  / TOKEN                an access or refresh token (hash only)
//   CODE#<hash>   / CODE                 a one-time authorization code (hash only)
//   TXN#<id>      / TXN                  a sign-in in progress
//   CLIENT#<id>   / CLIENT               a dynamically registered client (only with DCR on)
//   RATE#<who>#<minute> / RATE           a rate-limit counter
//
// Per-user isolation: user data is only ever addressed through userPk(userId), and userId only ever
// comes from a verified token (see app.ts). There is no scan anywhere.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchWriteCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

export type Item = { pk: string; sk: string; expiresAt?: number; [k: string]: unknown };

export interface Store {
  get(pk: string, sk: string): Promise<Item | null>;
  put(item: Item): Promise<void>;
  delete(pk: string, sk: string): Promise<void>;
  /** Delete and return the item in one step: a one-time code or a rotated refresh token can be used once. */
  take(pk: string, sk: string): Promise<Item | null>;
  query(pk: string, skPrefix: string): Promise<Item[]>;
  putMany(items: Item[]): Promise<void>;
  deleteMany(keys: { pk: string; sk: string }[]): Promise<void>;
  /** Add 1 to a counter that expires at `expiresAt`; returns the new value. */
  incr(pk: string, sk: string, expiresAt: number): Promise<number>;
}

export const userPk = (userId: string) => {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(userId)) throw new Error("bad user id");
  return `USER#${userId}`;
};

const nowSec = () => Math.floor(Date.now() / 1000);
const live = (i: Item | null | undefined, now = nowSec()): Item | null => (i && (i.expiresAt === undefined || i.expiresAt > now) ? i : null);

export class DynamoStore implements Store {
  private doc: DynamoDBDocumentClient;
  constructor(
    private table: string,
    client = new DynamoDBClient({}),
  ) {
    this.doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }
  async get(pk: string, sk: string) {
    const r = await this.doc.send(new GetCommand({ TableName: this.table, Key: { pk, sk }, ConsistentRead: true }));
    return live(r.Item as Item | undefined);
  }
  async put(item: Item) {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: item }));
  }
  async delete(pk: string, sk: string) {
    await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { pk, sk } }));
  }
  async take(pk: string, sk: string) {
    const r = await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { pk, sk }, ReturnValues: "ALL_OLD" }));
    return live(r.Attributes as Item | undefined);
  }
  async query(pk: string, skPrefix: string) {
    const out: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.doc.send(
        new QueryCommand({
          TableName: this.table,
          // DynamoDB refuses begins_with with an empty string, so "" means the whole partition.
          KeyConditionExpression: skPrefix ? "pk = :pk AND begins_with(sk, :p)" : "pk = :pk",
          ExpressionAttributeValues: skPrefix ? { ":pk": pk, ":p": skPrefix } : { ":pk": pk },
          ExclusiveStartKey: start,
          ConsistentRead: true,
        }),
      );
      for (const i of r.Items ?? []) if (live(i as Item)) out.push(i as Item);
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }
  private async batch(reqs: Record<string, unknown>[]) {
    for (let i = 0; i < reqs.length; i += 25) {
      let pending: Record<string, unknown>[] | undefined = reqs.slice(i, i + 25);
      for (let attempt = 0; pending?.length && attempt < 6; attempt++) {
        const r = await this.doc.send(new BatchWriteCommand({ RequestItems: { [this.table]: pending as never } }));
        pending = r.UnprocessedItems?.[this.table] as Record<string, unknown>[] | undefined;
        if (pending?.length) await new Promise((res) => setTimeout(res, 50 * 2 ** attempt));
      }
      if (pending?.length) throw new Error("dynamodb batch write left unprocessed items");
    }
  }
  // A batch may not name the same key twice (DynamoDB refuses it), so each key is sent once, with its latest item.
  async putMany(items: Item[]) {
    const byKey = new Map(items.map((i) => [`${i.pk}\u0000${i.sk}`, i]));
    await this.batch([...byKey.values()].map((Item) => ({ PutRequest: { Item } })));
  }
  async deleteMany(keys: { pk: string; sk: string }[]) {
    const byKey = new Map(keys.map((k) => [`${k.pk}\u0000${k.sk}`, k]));
    await this.batch([...byKey.values()].map((Key) => ({ DeleteRequest: { Key: { pk: Key.pk, sk: Key.sk } } })));
  }
  async incr(pk: string, sk: string, expiresAt: number) {
    const r = await this.doc.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk, sk },
        UpdateExpression: "ADD n :one SET expiresAt = if_not_exists(expiresAt, :e)",
        ExpressionAttributeValues: { ":one": 1, ":e": expiresAt },
        ReturnValues: "UPDATED_NEW",
      }),
    );
    return Number(r.Attributes?.n ?? 1);
  }
}

// In memory, for tests and local runs. Same semantics as DynamoStore, including expiry.
export class MemoryStore implements Store {
  items = new Map<string, Item>();
  constructor(private clock: () => number = Date.now) {}
  private live = (i: Item | null | undefined) => live(i, Math.floor(this.clock() / 1000));
  private k = (pk: string, sk: string) => `${pk}\u0000${sk}`;
  async get(pk: string, sk: string) {
    return this.live(this.items.get(this.k(pk, sk)));
  }
  async put(item: Item) {
    this.items.set(this.k(item.pk, item.sk), structuredClone(item));
  }
  async delete(pk: string, sk: string) {
    this.items.delete(this.k(pk, sk));
  }
  async take(pk: string, sk: string) {
    const i = this.items.get(this.k(pk, sk));
    this.items.delete(this.k(pk, sk));
    return this.live(i);
  }
  async query(pk: string, skPrefix: string) {
    return [...this.items.values()].filter((i) => i.pk === pk && i.sk.startsWith(skPrefix) && this.live(i)).sort((a, b) => (a.sk < b.sk ? -1 : 1)).map((i) => structuredClone(i));
  }
  async putMany(items: Item[]) {
    for (const i of items) await this.put(i);
  }
  async deleteMany(keys: { pk: string; sk: string }[]) {
    for (const k of keys) await this.delete(k.pk, k.sk);
  }
  async incr(pk: string, sk: string, expiresAt: number) {
    const cur = this.live(this.items.get(this.k(pk, sk)));
    const n = Number(cur?.n ?? 0) + 1;
    this.items.set(this.k(pk, sk), { pk, sk, n, expiresAt: (cur?.expiresAt as number | undefined) ?? expiresAt });
    return n;
  }
}
