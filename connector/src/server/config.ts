// Runtime configuration, from the Lambda environment (set by the CDK stack). No secrets in here:
// the Cognito app client is public (PKCE), the connector's own tokens are random values stored as
// hashes, and the Alexa client's secret is only named here (it is read from SSM at run time).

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
  alexa: {
    // The Alexa skill's account-linking client ("spee-alexa"), a confidential client: its secret lives
    // in SSM Parameter Store (SecureString) under this name and is read by the Lambda, never set in
    // its environment. null: account linking for Alexa is off.
    clientSecretParam: string | null;
    vendorId: string | null; // pins Alexa's redirect URLs to this developer account, when set
    refreshTtlSec: number; // longer than the others: Alexa refreshes only when the skill is used
  };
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
    alexa: {
      clientSecretParam: env.ALEXA_CLIENT_SECRET_PARAM || null,
      vendorId: env.ALEXA_VENDOR_ID && /^[A-Z0-9]{6,20}$/.test(env.ALEXA_VENDOR_ID) ? env.ALEXA_VENDOR_ID : null,
      refreshTtlSec: 90 * 24 * 3600,
    },
  };
}
