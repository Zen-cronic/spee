// Apple Push Notification service (APNs) sender for the Spee Watch and iPhone apps. Token-based
// auth: an ES256 JWT signed with the team's .p8 key, sent over HTTP/2. Node built-ins only.
//
// Off unless APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_FILE are all set. The endpoint is APNS_URL when
// set (a local fake in tests), else Apple's development server when APNS_ENV=development, else
// production. Topics: APNS_TOPIC_IOS and APNS_TOPIC_WATCH (the app bundle ids).
//
// The JWT is reused and renewed after 50 minutes: Apple refuses a token older than an hour and
// throttles a server that makes a new one too often. One HTTP/2 connection is kept open and
// reopened after it closes. The key and the JWT are never logged; a log line carries the status,
// Apple's reason and the device id only.
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, constants, type ClientHttp2Session, type ClientHttp2Stream } from "node:http2";

export const APNS_PRODUCTION = "https://api.push.apple.com";
export const APNS_DEVELOPMENT = "https://api.sandbox.push.apple.com";
export const DEFAULT_TOPIC_IOS = "com.kaungzinhein.spee";
export const DEFAULT_TOPIC_WATCH = "com.kaungzinhein.spee.watchkitapp";
export const JWT_RENEW_MS = 50 * 60_000;
const SEND_TIMEOUT_MS = 8000;

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  key: KeyObject;
  url: string;
  topics: { ios: string; watchos: string };
}

export type ApnsConfigResult = { config: ApnsConfig } | { off: string };

/** Reads the APNs settings from the environment. Never returns or logs the key itself. */
export function apnsConfigFromEnv(env: Record<string, string | undefined> = process.env): ApnsConfigResult {
  const keyId = env.APNS_KEY_ID?.trim();
  const teamId = env.APNS_TEAM_ID?.trim();
  const keyFile = env.APNS_KEY_FILE?.trim();
  if (!keyId || !teamId || !keyFile) return { off: "APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_FILE are not all set" };
  let key: KeyObject;
  try {
    key = createPrivateKey(readFileSync(keyFile, "utf8"));
  } catch (err) {
    return { off: `the APNs key file could not be read (${(err as NodeJS.ErrnoException).code ?? "bad key"})` };
  }
  const url = env.APNS_URL?.trim() || (env.APNS_ENV?.trim() === "development" ? APNS_DEVELOPMENT : APNS_PRODUCTION);
  return { config: { keyId, teamId, key, url: url.replace(/\/+$/, ""), topics: { ios: env.APNS_TOPIC_IOS?.trim() || DEFAULT_TOPIC_IOS, watchos: env.APNS_TOPIC_WATCH?.trim() || DEFAULT_TOPIC_WATCH } } };
}

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** An ES256 provider token: header {alg, kid}, claims {iss, iat} (seconds). */
export function makeProviderToken(c: Pick<ApnsConfig, "keyId" | "teamId" | "key">, nowMs: number): string {
  const head = `${b64url({ alg: "ES256", kid: c.keyId })}.${b64url({ iss: c.teamId, iat: Math.floor(nowMs / 1000) })}`;
  const sig = sign("sha256", Buffer.from(head), { key: c.key, dsaEncoding: "ieee-p1363" });
  return `${head}.${sig.toString("base64url")}`;
}

export interface ApnsResult {
  status: number; // 0: no answer (connection error or timeout)
  reason: string | null; // Apple's reason, e.g. "Unregistered", "BadDeviceToken"
}

export const isExpiredToken = (r: ApnsResult) => r.status === 403 && r.reason === "ExpiredProviderToken";

export interface ApnsRequest {
  token: string; // the device token (hex)
  platform: "ios" | "watchos";
  payload: Record<string, unknown>;
  expirationS?: number; // epoch seconds; 0 = try once
}

export class ApnsSender {
  private jwt: { token: string; madeAt: number } | null = null;
  private session: ClientHttp2Session | null = null;
  // Every connection still open: the current one, and any draining after a GOAWAY until its last
  // request ends. Closing the sender cancels the requests on all of them.
  private sessions = new Set<ClientHttp2Session>();
  private closed = false;
  private timeoutMs: number;
  constructor(private c: ApnsConfig, o: { timeoutMs?: number } = {}) {
    this.timeoutMs = o.timeoutMs ?? SEND_TIMEOUT_MS;
  }

  get url() {
    return this.c.url;
  }

  private providerToken(): string {
    const now = Date.now();
    // Renew when old, and when the clock moved backwards (a reset clock must not keep a token forever).
    if (!this.jwt || now - this.jwt.madeAt >= JWT_RENEW_MS || now < this.jwt.madeAt) this.jwt = { token: makeProviderToken(this.c, now), madeAt: now };
    return this.jwt.token;
  }

  /**
   * Apple refused `rejected` as expired: make a new token, unless another request already did. So
   * any number of requests refused for the same token share one new one (Apple throttles a server
   * that makes them too often).
   */
  renewAfterExpired(rejected: string) {
    if (this.jwt?.token === rejected) this.jwt = null;
  }

  private connection(): ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    const s = connect(this.c.url);
    s.on("error", () => undefined); // each request reports its own failure
    s.on("goaway", () => s.close());
    s.on("close", () => {
      this.sessions.delete(s);
      if (this.session === s) this.session = null;
    });
    s.unref();
    this.session = s;
    this.sessions.add(s);
    return s;
  }

  /**
   * Sends one alert. `stillWanted` is asked again before a retry: the device may have been removed,
   * or cues paused or switched off, while the first request was waiting for Apple.
   */
  async send(r: ApnsRequest, stillWanted: () => boolean = () => true): Promise<ApnsResult> {
    const first = await this.attempt(r);
    // A token Apple calls expired is made again once (a clock jump, a sleep).
    if (!isExpiredToken(first.result)) return first.result;
    this.renewAfterExpired(first.jwt);
    return stillWanted() ? (await this.attempt(r)).result : { status: 0, reason: "not_wanted" };
  }

  /** One request, with the provider token it carried (to renew it if Apple calls it expired). */
  async attempt(r: ApnsRequest): Promise<{ result: ApnsResult; jwt: string }> {
    if (this.closed) return { result: { status: 0, reason: "closed" }, jwt: "" };
    const jwt = this.providerToken();
    return { result: await this.once(r, jwt), jwt };
  }

  private once(r: ApnsRequest, jwt: string): Promise<ApnsResult> {
    return new Promise((resolve) => {
      let done = false;
      let stream: ClientHttp2Stream | null = null;
      const finish = (x: ApnsResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(x);
      };
      // A request Apple has not answered in time is cancelled, so it frees its slot on the connection.
      const timer = setTimeout(() => {
        finish({ status: 0, reason: "timeout" });
        if (stream && !stream.closed && !stream.destroyed) {
          stream.removeAllListeners("data");
          stream.removeAllListeners("response");
          stream.close(constants.NGHTTP2_CANCEL);
        }
      }, this.timeoutMs);
      timer.unref?.();
      try {
        const body = JSON.stringify(r.payload);
        stream = this.connection().request({
          [constants.HTTP2_HEADER_METHOD]: "POST",
          [constants.HTTP2_HEADER_PATH]: `/3/device/${r.token}`,
          authorization: `bearer ${jwt}`,
          "apns-topic": this.c.topics[r.platform],
          "apns-push-type": "alert",
          "apns-priority": "10",
          "apns-expiration": String(r.expirationS ?? 0),
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        });
        stream.end(body);
      } catch (err) {
        return finish({ status: 0, reason: (err as NodeJS.ErrnoException).code ?? "request_failed" });
      }
      const s = stream;
      let status = 0;
      let text = "";
      s.setEncoding("utf8");
      s.on("response", (h) => (status = Number(h[constants.HTTP2_HEADER_STATUS] ?? 0)));
      s.on("data", (d: string) => {
        if (text.length + d.length <= 4096) text += d; // Apple's error bodies are small; never buffer more
      });
      s.on("end", () => {
        let reason: string | null = null;
        try {
          const j = text ? JSON.parse(text) : null;
          if (j && typeof j.reason === "string") reason = j.reason.slice(0, 60);
        } catch {
          reason = null;
        }
        finish({ status, reason });
      });
      s.on("error", (err: NodeJS.ErrnoException) => finish({ status, reason: err.code ?? "stream_error" }));
      s.on("close", () => finish({ status: this.closed ? 0 : status, reason: this.closed ? "closed" : "stream_closed" })); // a no-op after "end"
    });
  }

  /** Stops for good: open requests are cancelled, and no request starts after this. */
  close() {
    this.closed = true;
    for (const s of this.sessions) s.destroy();
    this.sessions.clear();
    this.session = null;
  }
}
