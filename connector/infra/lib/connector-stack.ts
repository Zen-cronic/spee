// Spee's ChatGPT connector on AWS. Everything is pay per request or free tier, so it costs nothing
// while idle:
//   API Gateway HTTP API  the HTTPS endpoint (stage throttling)
//   Lambda                the MCP server, the OAuth server and the sync API (one function)
//   DynamoDB              one on-demand table: users, their synced data, OAuth state (TTL on)
//   Cognito               accounts and the sign-in page (Lite plan, no self sign-up)
//   CloudWatch Logs       7-day retention
//   AWS Budgets           an alert-only budget on this project's tag
// No secrets: the Cognito app client is public (PKCE) and the connector's tokens are stored hashed.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from "aws-cdk-lib";
import { HttpApi, type CfnStage } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { CfnBudget } from "aws-cdk-lib/aws-budgets";
import { AccountRecovery, FeaturePlan, Mfa, OAuthScope, UserPool, UserPoolClientIdentityProvider } from "aws-cdk-lib/aws-cognito";
import { AttributeType, BillingMode, Table } from "aws-cdk-lib/aws-dynamodb";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";

export const PROJECT_TAG = "spee-connector";

export interface ConnectorStackProps extends StackProps {
  domainPrefix: string; // Cognito hosted sign-in: https://<prefix>.auth.<region>.amazoncognito.com
  dcr: boolean;
  alertEmail?: string; // budget alerts; passed at deploy time, never committed
  budgetUsd: number;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export class ConnectorStack extends Stack {
  constructor(scope: Construct, id: string, props: ConnectorStackProps) {
    super(scope, id, props);
    Tags.of(this).add("project", PROJECT_TAG);

    const table = new Table(this, "Data", {
      partitionKey: { name: "pk", type: AttributeType.STRING },
      sortKey: { name: "sk", type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "expiresAt",
      removalPolicy: RemovalPolicy.DESTROY, // `down` removes the cloud copy; the hub can sync it again
    });

    const pool = new UserPool(this, "Learners", {
      selfSignUpEnabled: false, // accounts are created with `connector-aws.sh add-user`
      signInAliases: { email: true },
      autoVerify: { email: true },
      featurePlan: FeaturePlan.LITE,
      mfa: Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      passwordPolicy: { minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: false },
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const domain = pool.addDomain("SignIn", { cognitoDomain: { domainPrefix: props.domainPrefix } });

    const logs = new LogGroup(this, "Logs", { retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY });

    const fn = new NodejsFunction(this, "Server", {
      entry: join(ROOT, "src/server/lambda.ts"),
      handler: "handler",
      projectRoot: ROOT,
      depsLockFilePath: join(ROOT, "package-lock.json"),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(15),
      logGroup: logs,
      bundling: {
        format: OutputFormat.ESM,
        target: "node22",
        minify: true,
        sourceMap: false,
        externalModules: ["@aws-sdk/*"], // the Lambda runtime ships the AWS SDK v3
        banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
      },
    });

    const api = new HttpApi(this, "Api", { defaultIntegration: new HttpLambdaIntegration("ServerIntegration", fn), description: "Spee connector: MCP, OAuth and sync" });
    const stage = api.defaultStage!.node.defaultChild as CfnStage;
    stage.defaultRouteSettings = { throttlingRateLimit: 10, throttlingBurstLimit: 20 };

    const client = pool.addClient("Connector", {
      generateSecret: false, // public client with PKCE: no secret to store
      authFlows: {},
      oAuth: { flows: { authorizationCodeGrant: true }, scopes: [OAuthScope.OPENID, OAuthScope.EMAIL], callbackUrls: [`${api.apiEndpoint}/oauth/callback`] },
      supportedIdentityProviders: [UserPoolClientIdentityProvider.COGNITO],
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.minutes(5),
      accessTokenValidity: Duration.minutes(5),
      refreshTokenValidity: Duration.minutes(60),
    });

    fn.addEnvironment("CONNECTOR_ISSUER", api.apiEndpoint);
    fn.addEnvironment("CONNECTOR_TABLE", table.tableName);
    fn.addEnvironment("COGNITO_REGION", this.region);
    fn.addEnvironment("COGNITO_USER_POOL_ID", pool.userPoolId);
    fn.addEnvironment("COGNITO_CLIENT_ID", client.userPoolClientId);
    fn.addEnvironment("COGNITO_DOMAIN", domain.baseUrl());
    fn.addEnvironment("CONNECTOR_DCR", props.dcr ? "on" : "off");

    // Least privilege: item reads and writes on the one table (no Scan), and deleting a sign-in
    // account in this pool (delete-my-data with account=true).
    fn.addToRolePolicy(new PolicyStatement({ actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:BatchWriteItem"], resources: [table.tableArn] }));
    fn.addToRolePolicy(new PolicyStatement({ actions: ["cognito-idp:AdminDeleteUser"], resources: [pool.userPoolArn] }));

    if (props.alertEmail) {
      const sub = [{ subscriptionType: "EMAIL", address: props.alertEmail }];
      new CfnBudget(this, "Budget", {
        budget: {
          budgetName: `${PROJECT_TAG}-monthly-${props.budgetUsd}usd`,
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: props.budgetUsd, unit: "USD" },
          costFilters: { TagKeyValue: [`user:project$${PROJECT_TAG}`] },
        },
        notificationsWithSubscribers: [
          { notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 50, thresholdType: "PERCENTAGE" }, subscribers: sub },
          { notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" }, subscribers: sub },
          { notification: { notificationType: "FORECASTED", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" }, subscribers: sub },
        ],
      });
    }

    new CfnOutput(this, "ApiUrl", { value: api.apiEndpoint });
    new CfnOutput(this, "McpUrl", { value: `${api.apiEndpoint}/mcp`, description: "the URL to add in ChatGPT" });
    new CfnOutput(this, "UserPoolId", { value: pool.userPoolId });
    new CfnOutput(this, "CognitoClientId", { value: client.userPoolClientId });
    new CfnOutput(this, "SignInDomain", { value: domain.baseUrl() });
    new CfnOutput(this, "TableName", { value: table.tableName });
    new CfnOutput(this, "FunctionName", { value: fn.functionName });
  }
}
