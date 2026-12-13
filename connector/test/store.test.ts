// DynamoStore builds valid requests: checked against a stub client, since DynamoDB refuses some
// shapes (an empty begins_with prefix) that an in-memory store would accept.
import { describe, expect, it } from "vitest";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoStore } from "../src/server/store.js";

// A real client whose requests stop before signing or the network: each one is recorded.
function stub() {
  const sent: any[] = [];
  const client = new DynamoDBClient({ region: "us-east-1", credentials: { accessKeyId: "x", secretAccessKey: "x" } });
  client.middlewareStack.add((() => async (args: any) => (sent.push(args.input), { output: { Items: [], UnprocessedItems: {}, $metadata: {} } })) as any, { step: "build", name: "record" });
  return { sent, store: new DynamoStore("t", client) };
}

describe("DynamoStore", () => {
  it("queries a whole partition without an empty begins_with", async () => {
    const { sent, store } = stub();
    await store.query("USER#abcdefgh", "");
    expect(sent[0].KeyConditionExpression).toBe("pk = :pk");
    expect(sent[0].ExpressionAttributeValues).toEqual({ ":pk": { S: "USER#abcdefgh" } });
    await store.query("USER#abcdefgh", "DRILL#");
    expect(sent[1].KeyConditionExpression).toBe("pk = :pk AND begins_with(sk, :p)");
  });

  it("batches deletes in groups of 25", async () => {
    const { sent, store } = stub();
    await store.deleteMany(Array.from({ length: 60 }, (_, i) => ({ pk: "USER#abcdefgh", sk: `DRILL#${i}` })));
    expect(sent.map((s) => s.RequestItems.t.length)).toEqual([25, 25, 10]);
  });

  it("never names the same key twice in one batch", async () => {
    const { sent, store } = stub();
    await store.putMany([{ pk: "USER#abcdefgh", sk: "DRILL#a", n: 1 }, { pk: "USER#abcdefgh", sk: "DRILL#a", n: 2 }]);
    expect(sent[0].RequestItems.t).toHaveLength(1);
    expect(sent[0].RequestItems.t[0].PutRequest.Item.n).toEqual({ N: "2" });
  });
});
