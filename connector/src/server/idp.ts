// The identity provider behind the connector's OAuth server: Amazon Cognito's hosted sign-in.
// Cognito holds the accounts and passwords; the connector only learns who signed in (the stable,
// opaque `sub`). The Cognito app client is public and uses PKCE, so there is no client secret.
import { AdminDeleteUserCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import type { Config } from "./config.js";

export interface SignedIn {
  sub: string; // stable and opaque; the connector's user id
  username: string; // Cognito's username (needed to delete the account)
}

export interface IdP {
  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchange(p: { code: string; verifier: string; redirectUri: string }): Promise<SignedIn>;
  deleteAccount(username: string): Promise<void>;
}

export class CognitoIdP implements IdP {
  private verifier;
  private admin = new CognitoIdentityProviderClient({});
  constructor(
    private cfg: Config["cognito"],
    private fetchFn: typeof fetch = fetch,
  ) {
    this.verifier = CognitoJwtVerifier.create({ userPoolId: cfg.userPoolId, tokenUse: "id", clientId: cfg.clientId });
  }
  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }) {
    const q = new URLSearchParams({
      response_type: "code",
      client_id: this.cfg.clientId,
      redirect_uri: p.redirectUri,
      scope: "openid email",
      state: p.state,
      code_challenge: p.codeChallenge,
      code_challenge_method: "S256",
    });
    return `${this.cfg.domain}/oauth2/authorize?${q}`;
  }
  async exchange(p: { code: string; verifier: string; redirectUri: string }): Promise<SignedIn> {
    const r = await this.fetchFn(`${this.cfg.domain}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: this.cfg.clientId, code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`cognito token endpoint answered ${r.status}`);
    const body = (await r.json()) as { id_token?: string };
    if (!body.id_token) throw new Error("cognito returned no id token");
    const claims = await this.verifier.verify(body.id_token);
    return { sub: String(claims.sub), username: String(claims["cognito:username"] ?? claims.sub) };
  }
  async deleteAccount(username: string) {
    await this.admin.send(new AdminDeleteUserCommand({ UserPoolId: this.cfg.userPoolId, Username: username }));
  }
}
