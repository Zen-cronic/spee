// The CDK app: one stack, SpeeConnector, in us-east-1. Run it through connector/scripts/connector-aws.sh.
//   -c domainPrefix=<prefix>  Cognito sign-in domain prefix (default spee-learner)
//   -c dcr=on                 turn on dynamic client registration (off: ChatGPT uses CIMD)
//   -c alertEmail=<email>     add the budget alert (the script reads it from the account's budgets)
//   -c budgetUsd=<n>          the alert's monthly limit (default 5)
import { App } from "aws-cdk-lib";
import { ConnectorStack } from "../lib/connector-stack.js";

const app = new App();
const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;
new ConnectorStack(app, "SpeeConnector", {
  env: { region: "us-east-1" },
  description: "Spee connector: read-only MCP server for ChatGPT, OAuth with Cognito sign-in, per-user data in DynamoDB",
  domainPrefix: ctx("domainPrefix") ?? "spee-learner",
  dcr: ctx("dcr") === "on",
  alertEmail: ctx("alertEmail") || undefined,
  budgetUsd: Number(ctx("budgetUsd") ?? 5),
});
