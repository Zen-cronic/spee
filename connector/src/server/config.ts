// Runtime configuration, from the Lambda environment (set by the CDK stack). No secrets in here:
// the Cognito app client is public (PKCE), and the connector's own tokens are random values stored
// as hashes.

export interface Config {
  issuer: string; // the API base URL, no trailing slash; also the MCP resource's origin
  resource: string; // the MCP resource identifier: `${issuer}/mcp`
  tableName: string;
  cognito: {
    region: string;
    userPoolId: string;
    clientId: string;
    domain: string; // https://<prefix>.auth.<region>.amazoncognito.com
  };
  dcr: boolean; // dynamic client registration (off by default; CIMD is the main path)
  accessTtlSec: number;
  refreshTtlSec: number;
  codeTtlSec: number;
  txnTtlSec: number;
  rate: { toolsPerMin: number; syncPerMin: number; authPerMin: number };
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): Config {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`missing environment variable ${k}`);
    return v;
  };
  const issuer = need("CONNECTOR_ISSUER").replace(/\/+$/, "");
  return {
    issuer,
    resource: `${issuer}/mcp`,
    tableName: need("CONNECTOR_TABLE"),
    cognito: {
      region: need("COGNITO_REGION"),
      userPoolId: need("COGNITO_USER_POOL_ID"),
      clientId: need("COGNITO_CLIENT_ID"),
      domain: need("COGNITO_DOMAIN").replace(/\/+$/, ""),
    },
    dcr: env.CONNECTOR_DCR === "on",
    accessTtlSec: 3600,
    refreshTtlSec: 30 * 24 * 3600,
    codeTtlSec: 120,
    txnTtlSec: 600,
    rate: { toolsPerMin: 60, syncPerMin: 20, authPerMin: 30 },
  };
}
