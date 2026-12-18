// Final close, item 5: closing the sender cancels every open request, on every connection: one
// still out on a connection Apple asked to close (GOAWAY) is cancelled too, not left pending.
// A local APNs stand-in and a key made here; nothing reaches Apple.
import { constants } from "node:http2";
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "../src/hub/push/apns.js";
import { hexToken, makeApnsKey, sleep } from "./watch-helpers.js";
import { apnsConfig } from "./watch-review2-helpers.js";
import { holdingApns } from "./watch-final-helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

describe("close: shutdown reaches a draining connection", { timeout: 20_000 }, () => {
  it("A out on a connection that got GOAWAY, B on the new one: close ends both at once", async () => {
    const apns = await holdingApns();
    const sender = new ApnsSender(apnsConfig(apns.url, makeApnsKey()));
    cleanups.push(() => sender.close(), apns.close);
    const payload = { aps: { alert: { body: "Say it plainly." } } };
    const results: { id: string; status: number; at: number }[] = [];
    const a = sender.attempt({ token: hexToken(), platform: "watchos", payload }).then((x) => results.push({ id: "a", status: x.result.status, at: Date.now() }));
    expect(await apns.waitFor(1)).toBe(1);
    const reqA = apns.reqs[0]!;
    // Apple asks to close the connection, letting A (already accepted) finish on it.
    reqA.stream.session!.goaway(constants.NGHTTP2_NO_ERROR, reqA.stream.id!);
    await sleep(200);
    const b = sender.attempt({ token: hexToken(), platform: "ios", payload }).then((x) => results.push({ id: "b", status: x.result.status, at: Date.now() }));
    expect(await apns.waitFor(2)).toBe(2);
    const reqB = apns.reqs[1]!;
    expect(reqB.stream.session, "B went on the draining connection").not.toBe(reqA.stream.session);
    expect(reqA.closed).toBe(false);
    const t0 = Date.now();
    sender.close();
    await Promise.race([Promise.all([a, b]), sleep(2000)]);
    expect(results.map((r) => r.id).sort(), "a request on the draining connection was left pending").toEqual(["a", "b"]);
    expect(results.every((r) => r.status === 0 && r.at - t0 < 1000), JSON.stringify(results.map((r) => ({ ...r, at: r.at - t0 })))).toBe(true);
    await sleep(100);
    expect(reqA.closed && reqB.closed, "Apple still has an open request").toBe(true);
  });
});
