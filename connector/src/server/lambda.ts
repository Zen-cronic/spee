// The Lambda entry point: an API Gateway HTTP API (payload 2.0) event becomes a web Request for
// app.ts, and the Response goes back as the result. Logs are one JSON line per request with the
// method, path, status and time: never a token, a body or a query string.
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { createApp, SOURCE_IP_HEADER } from "./app.js";
import { configFromEnv } from "./config.js";
import { CognitoIdP } from "./idp.js";
import { ssmSecret } from "./secret.js";
import { DynamoStore } from "./store.js";

const cfg = configFromEnv();
const alexaSecret = cfg.alexa.clientSecretParam ? ssmSecret(cfg.alexa.clientSecretParam) : undefined;
const handle = createApp({ cfg, store: new DynamoStore(cfg.tableName), idp: new CognitoIdP(cfg.cognito), log: (e) => console.log(JSON.stringify(e)), alexaSecret });

export function toRequest(event: APIGatewayProxyEventV2, issuer: string): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(event.headers ?? {})) if (v !== undefined && k.toLowerCase() !== SOURCE_IP_HEADER) headers.set(k, v);
  if (event.cookies?.length) headers.set("cookie", event.cookies.join("; "));
  headers.set(SOURCE_IP_HEADER, event.requestContext.http.sourceIp);
  const method = event.requestContext.http.method;
  const body = event.body === undefined || method === "GET" || method === "HEAD" ? undefined : event.isBase64Encoded ? Buffer.from(event.body, "base64") : event.body;
  return new Request(`${issuer}${event.rawPath}${event.rawQueryString ? `?${event.rawQueryString}` : ""}`, { method, headers, body });
}

export async function toResult(res: Response): Promise<APIGatewayProxyStructuredResultV2> {
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (k !== "set-cookie") headers[k] = v;
  });
  return { statusCode: res.status, headers, body: await res.text(), isBase64Encoded: false };
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  return toResult(await handle(toRequest(event, cfg.issuer)));
}
