// The Alexa client's secret, read from SSM Parameter Store (SecureString, the AWS-managed key) by the
// server Lambda, cached for 5 minutes, never logged. A missing parameter turns Alexa linking off
// (null) instead of failing the other clients. `connector-aws.sh alexa-secret` creates it.
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

export function ssmSecret(name: string, ttlMs = 300_000, client = new SSMClient({})): () => Promise<string | null> {
  let cache: { at: number; value: string | null } | null = null;
  return async () => {
    if (cache && Date.now() - cache.at < ttlMs) return cache.value;
    try {
      const r = await client.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
      cache = { at: Date.now(), value: r.Parameter?.Value || null };
    } catch (e) {
      if ((e as Error).name !== "ParameterNotFound") throw e;
      cache = { at: Date.now(), value: null };
    }
    return cache.value;
  };
}
