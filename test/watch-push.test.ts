// R2 cues arrive word for word: when the hub decides a live cue (English or French), every
// registered device gets one APNs request within 10 s, with the right topic, push type, an ES256
// provider token and the cue text as the alert body; a 410 Unregistered removes the device.
// Change 2026-12-17: the alert body drops the leading "[coach] " that the Bee to-do carries.
// Acceptance tests written from the spec (2026-12-17), before the feature. The APNs server is a
// local fake (cleartext HTTP/2 via APNS_URL) and the key is generated here: nothing reaches Apple.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { BEE_TODO_PREFIX, brief, closeAllHubs, makeApnsKey, playScript, pushText, readJwt, register, setApnsEnv, startFakeApns, startHub, TOPIC_IOS, TOPIC_WATCH, waitForPushes, type ApnsKey, type ApnsRequest, type FakeApns } from "./watch-helpers.js";

let fake: FakeApns;
let key: ApnsKey;
let restoreEnv: () => void;

beforeAll(async () => {
  key = makeApnsKey();
  fake = await startFakeApns();
  restoreEnv = setApnsEnv(fake, key);
});
afterEach(() => {
  fake.respond = () => ({ status: 200 });
});
afterAll(async () => {
  await closeAllHubs();
  restoreEnv();
  await fake.close();
});

describe("R2: an English cue reaches a Watch and an iPhone", { timeout: 40_000 }, () => {
  let watch: { id: string; token: string };
  let phone: { id: string; token: string };
  let cues: { text: string; rule: string; at: number }[] = [];
  let watchReqs: ApnsRequest[] = [];
  let phoneReqs: ApnsRequest[] = [];
  let all: ApnsRequest[] = [];

  beforeAll(async () => {
    fake.requests.length = 0;
    const hub = await startHub();
    watch = await register(hub, "watchos");
    phone = await register(hub, "ios");
    const run = await playScript(hub, "story");
    cues = run.cues;
    if (cues.length === 0) throw new Error("the demo story decided no cue");
    watchReqs = await waitForPushes(fake, watch.token, cues.length);
    phoneReqs = await waitForPushes(fake, phone.token, cues.length);
    all = [...fake.requests];
    await closeAllHubs();
  }, 40_000);

  it("R2: the Watch gets exactly one APNs request per cue", () => {
    expect(watchReqs.length, brief(all)).toBe(cues.length);
  });

  it("R2: the request is POST /3/device/<token>", () => {
    expect(watchReqs.length, brief(all)).toBeGreaterThan(0);
    for (const r of watchReqs) {
      expect(r.method).toBe("POST");
      expect(r.path).toBe(`/3/device/${watch.token}`);
    }
  });

  it("R2: it arrives within 10 seconds of the cue", () => {
    expect(watchReqs.length, brief(all)).toBeGreaterThan(0);
    expect(watchReqs[0]!.at - cues[0]!.at).toBeLessThanOrEqual(10_000);
  });

  it("R2: a watchos device gets apns-topic = APNS_TOPIC_WATCH and apns-push-type: alert", () => {
    expect(watchReqs.length, brief(all)).toBeGreaterThan(0);
    for (const r of watchReqs) {
      expect(r.headers["apns-topic"]).toBe(TOPIC_WATCH);
      expect(r.headers["apns-push-type"]).toBe("alert");
    }
  });

  it("R2: an ios device gets apns-topic = APNS_TOPIC_IOS and apns-push-type: alert", () => {
    expect(phoneReqs.length, brief(all)).toBe(cues.length);
    for (const r of phoneReqs) {
      expect(r.path).toBe(`/3/device/${phone.token}`);
      expect(r.headers["apns-topic"]).toBe(TOPIC_IOS);
      expect(r.headers["apns-push-type"]).toBe("alert");
    }
  });

  it("R2: authorization is a bearer ES256 JWT signed with APNS_KEY_FILE, kid = APNS_KEY_ID, iss = APNS_TEAM_ID", () => {
    expect(watchReqs.length + phoneReqs.length, brief(all)).toBeGreaterThan(0);
    for (const r of [...watchReqs, ...phoneReqs]) {
      const jwt = readJwt(r.headers.authorization as string | undefined, key.publicKey);
      expect(jwt.ok, jwt.why).toBe(true);
      expect(jwt.header).toMatchObject({ alg: "ES256", kid: key.keyId });
      expect(jwt.payload).toMatchObject({ iss: key.teamId });
    }
  });

  it("R2: the JWT carries an issued-at time within the last hour, in seconds (DERIVED: APNs refuses older tokens)", () => {
    expect(watchReqs.length, brief(all)).toBeGreaterThan(0);
    const jwt = readJwt(watchReqs[0]!.headers.authorization as string | undefined, key.publicKey);
    expect(jwt.payload?.iat).toEqual(expect.any(Number));
    const nowS = Math.floor(Date.now() / 1000);
    expect(jwt.payload.iat).toBeLessThanOrEqual(nowS + 5);
    expect(jwt.payload.iat).toBeGreaterThan(nowS - 3600);
  });

  it("R2: the body is JSON whose aps.alert.body is the cue text without the Bee to-do prefix, at most 60 characters", () => {
    expect(watchReqs.length, brief(all)).toBe(cues.length);
    watchReqs.forEach((r, i) => {
      expect(r.body, "the body is not JSON").not.toBeNull();
      expect(r.body.aps?.alert?.body).toBe(pushText(cues[i]!.text));
      expect(r.body.aps.alert.body.length).toBeLessThanOrEqual(60);
    });
    phoneReqs.forEach((r, i) => expect(r.body?.aps?.alert?.body).toBe(pushText(cues[i]!.text)));
  });

  it("R2: a cue whose Bee to-do text starts with \"[coach] \" arrives on the Watch and iPhone without it", () => {
    const tagged = cues.map((c, i) => ({ c, i })).filter(({ c }) => c.text.startsWith(BEE_TODO_PREFIX));
    expect(tagged.length, "the demo story decided no [coach]-tagged cue").toBeGreaterThan(0);
    expect(watchReqs.length, brief(all)).toBe(cues.length);
    expect(phoneReqs.length, brief(all)).toBe(cues.length);
    for (const { c, i } of tagged) {
      for (const r of [watchReqs[i]!, phoneReqs[i]!]) {
        const body = r.body?.aps?.alert?.body as string | undefined;
        expect(body?.startsWith(BEE_TODO_PREFIX), brief([r])).toBe(false);
        expect(body).toBe(c.text.slice(BEE_TODO_PREFIX.length));
      }
    }
  });
});

describe("R2: a French cue arrives word for word", { timeout: 40_000 }, () => {
  it("R2: a French cue reaches a Watch with its exact text, minus the Bee to-do prefix", async () => {
    fake.requests.length = 0;
    const hub = await startHub();
    const w = await register(hub, "watchos");
    const run = await playScript(hub, "french");
    expect(run.cues.length, "the French demo decided no cue").toBeGreaterThan(0);
    const reqs = await waitForPushes(fake, w.token, run.cues.length);
    expect(reqs.length, brief(fake.requests)).toBe(run.cues.length);
    expect(reqs.map((r) => r.body?.aps?.alert?.body)).toEqual(run.cues.map((c) => pushText(c.text)));
    expect(reqs[0]!.headers["apns-topic"]).toBe(TOPIC_WATCH);
    expect(reqs[0]!.at - run.cues[0]!.at).toBeLessThanOrEqual(10_000);
    await closeAllHubs();
  });
});

describe("R2: every registered device", { timeout: 40_000 }, () => {
  it("R2: two Watches and an iPhone each get one request for the same cue", async () => {
    fake.requests.length = 0;
    const hub = await startHub();
    const devs = [await register(hub, "watchos"), await register(hub, "watchos"), await register(hub, "ios")];
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    for (const d of devs) {
      const reqs = await waitForPushes(fake, d.token, run.cues.length);
      expect(reqs.length, `${d.platform}: ${brief(fake.requests)}`).toBe(run.cues.length);
    }
    await closeAllHubs();
  });
});

describe("R2: APNs answers", { timeout: 40_000 }, () => {
  it("R2: a 410 Unregistered removes that device from the list", async () => {
    fake.requests.length = 0;
    const hub = await startHub();
    const dead = await register(hub, "watchos");
    const live = await register(hub, "ios");
    fake.respond = (token) => (token === dead.token ? { status: 410, body: { reason: "Unregistered", timestamp: Date.now() } } : { status: 200 });
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect((await waitForPushes(fake, dead.token, 1)).length, brief(fake.requests)).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 500));
    const list = await hub.call("GET", "/api/devices");
    expect(list.status).toBe(200);
    const ids = (Array.isArray(list.body) ? list.body : list.body?.devices ?? []).map((d: any) => d.id);
    expect(ids).not.toContain(dead.id);
    // DERIVED: only the unregistered device goes; the other stays.
    expect(ids).toContain(live.id);
    await closeAllHubs();
  });

  it("R2: another failure (500) does not remove the device (DERIVED: only 410 removes)", async () => {
    fake.requests.length = 0;
    const hub = await startHub();
    const flaky = await register(hub, "watchos");
    fake.respond = () => ({ status: 500, body: { reason: "InternalServerError" } });
    const run = await playScript(hub, "story");
    expect(run.cues.length, "the demo story decided no cue").toBeGreaterThan(0);
    expect((await waitForPushes(fake, flaky.token, 1)).length, brief(fake.requests)).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 500));
    const list = await hub.call("GET", "/api/devices");
    const ids = (Array.isArray(list.body) ? list.body : list.body?.devices ?? []).map((d: any) => d.id);
    expect(ids).toContain(flaky.id);
    await closeAllHubs();
  });
});
