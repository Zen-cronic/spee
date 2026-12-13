#!/usr/bin/env bash
# Turns Spee's connector on AWS (ChatGPT and Alexa) on and off with AWS CDK (CloudFormation underneath).
#
#   bash connector/scripts/connector-aws.sh status              read-only: stack, endpoints, whether they answer, users, items
#   bash connector/scripts/connector-aws.sh diff                read-only: cdk diff against the deployed stack
#   bash connector/scripts/connector-aws.sh up   [--yes] [--dry-run]   cdk deploy; prints the URL to add in ChatGPT
#   bash connector/scripts/connector-aws.sh down [--yes] [--dry-run]   cdk destroy: removes the endpoint, accounts and data
#   bash connector/scripts/connector-aws.sh add-user <email>    creates a sign-in account; Cognito emails a temporary password
#   bash connector/scripts/connector-aws.sh alexa-secret [--rotate]   creates the Alexa account-linking client secret in
#                                                               SSM Parameter Store (SecureString); never prints it
#   bash connector/scripts/connector-aws.sh alexa-skill-id <id> records the "spee french" skill id in SSM, so `up` adds
#                                                               its Alexa Skills Kit trigger (connector/scripts/alexa-skill.sh calls it)
#
# Without --yes, up and down ask before changing anything. --dry-run synthesizes and prints the rest.
# Defaults: AWS_PROFILE=hackathon-1, region us-east-1, stack SpeeConnector. Override with AWS_PROFILE.
# Extra CDK context: DCR=on turns on dynamic client registration; DOMAIN_PREFIX sets the sign-in domain.
#
# Budget alert: `up` adds a US$5/month alert-only budget on the project tag. The alert email is read
# from the account's existing budgets (ALERT_EMAIL overrides), so no address sits in this repo.
#
# URL rule: `down` deletes the API, so a later `up` gets a new URL and the connector must be added in
# ChatGPT again. `down` also deletes the sign-in accounts and the synced data (the hub can sync again).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export AWS_PROFILE="${AWS_PROFILE:-hackathon-1}"
export AWS_REGION="us-east-1"
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""
STACK="SpeeConnector"

YES=0
DRY=0
CMD="${1:-status}"
shift || true
ARGS=()
for a in "$@"; do
  case "$a" in
    --yes | -y) YES=1 ;;
    --dry-run | -n) DRY=1 ;;
    *) ARGS+=("$a") ;;
  esac
done

say() { printf '%s\n' "$*"; }
die() {
  printf 'connector-aws: %s\n' "$*" >&2
  exit 1
}
run() {
  if [ "$DRY" = 1 ]; then say "  [dry-run] would run: $*"; else "$@"; fi
}
confirm() {
  [ "$YES" = 1 ] && return 0
  local word="$1"
  printf 'Type %s to continue: ' "$word"
  read -r got
  [ "$got" = "$word" ] || die "aborted"
}
output() {
  aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text 2>/dev/null || true
}
stack_status() {
  aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo "NOT_DEPLOYED"
}
alert_email() {
  if [ -n "${ALERT_EMAIL:-}" ]; then
    say "$ALERT_EMAIL"
    return
  fi
  # The email on the account's other budget alerts (the connector's own budget is skipped).
  local acct name n email
  acct="$(aws sts get-caller-identity --query Account --output text)"
  for name in $(aws budgets describe-budgets --account-id "$acct" --query "Budgets[?!starts_with(BudgetName, 'spee-connector')].BudgetName" --output text 2>/dev/null); do
    n="$(aws budgets describe-notifications-for-budget --account-id "$acct" --budget-name "$name" --query 'Notifications[0].[NotificationType,ComparisonOperator,Threshold,ThresholdType]' --output text 2>/dev/null || true)"
    [ -z "$n" ] || [ "$n" = "None" ] && continue
    read -r nt co th tt <<<"$n"
    local spec="NotificationType=$nt,ComparisonOperator=$co,Threshold=$th"
    [ "$tt" != "None" ] && spec="$spec,ThresholdType=$tt"
    email="$(aws budgets describe-subscribers-for-notification --account-id "$acct" --budget-name "$name" \
      --notification "$spec" \
      --query "Subscribers[?SubscriptionType=='EMAIL'].Address | [0]" --output text 2>/dev/null || true)"
    if [ -n "$email" ] && [ "$email" != "None" ]; then
      say "$email"
      return
    fi
  done
}
param() {
  aws ssm get-parameter --name "$1" --query Parameter.Value --output text 2>/dev/null || true
}
cdk_ctx() {
  local email skill vendor
  email="$(alert_email)"
  [ "$email" = "None" ] && email=""
  CTX=(-c "dcr=${DCR:-off}" -c "domainPrefix=${DOMAIN_PREFIX:-spee-learner}")
  [ -n "$email" ] && CTX+=(-c "alertEmail=$email")
  # The Alexa skill id and vendor id live in SSM (plain String parameters), so every deploy keeps the
  # skill's trigger, from any machine.
  skill="$(param /spee-connector/alexa/skill-id)"
  vendor="$(param /spee-connector/alexa/vendor-id)"
  [[ "$skill" =~ ^amzn1\.ask\.skill\.[A-Za-z0-9-]+$ ]] && CTX+=(-c "alexaSkillId=$skill")
  [[ "$vendor" =~ ^[A-Z0-9]{6,20}$ ]] && CTX+=(-c "alexaVendorId=$vendor")
  return 0
}

aws sts get-caller-identity >/dev/null 2>&1 || die "AWS credentials for profile $AWS_PROFILE do not work (aws sts get-caller-identity)"
cd "$ROOT"

case "$CMD" in
  status)
    st="$(stack_status)"
    say "Stack $STACK: $st"
    [ "$st" = "NOT_DEPLOYED" ] && exit 0
    api="$(output ApiUrl)"
    say "MCP URL (add this in ChatGPT): $(output McpUrl)"
    say "Sign-in page: $(output SignInDomain)"
    code="$(curl -s -o /dev/null -w '%{http_code}' "$api/.well-known/oauth-authorization-server" || true)"
    say "Authorization-server metadata: HTTP $code"
    code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$api/mcp" -H 'content-type: application/json' -d '{}' || true)"
    say "MCP without a token: HTTP $code (401 expected)"
    pool="$(output UserPoolId)"
    say "Sign-in accounts: $(aws cognito-idp list-users --user-pool-id "$pool" --query 'length(Users)' --output text)"
    say "Table items (approximate, refreshed about every 6 hours): $(aws dynamodb describe-table --table-name "$(output TableName)" --query 'Table.ItemCount' --output text)"
    acct="$(aws sts get-caller-identity --query Account --output text)"
    b="$(aws budgets describe-budgets --account-id "$acct" --query "Budgets[?starts_with(BudgetName, 'spee-connector')].BudgetName" --output text 2>/dev/null || true)"
    say "Budget alert: ${b:-none}"
    say "Alexa skill function: $(output AlexaFunctionName) (answers skill $(output AlexaSkillId))"
    if aws ssm describe-parameters --parameter-filters "Key=Name,Values=/spee-connector/alexa/client-secret" --query 'length(Parameters)' --output text 2>/dev/null | grep -q '^1$'; then
      say "Alexa account-linking secret: set (SSM SecureString)"
    else
      say "Alexa account-linking secret: not set (run alexa-secret)"
    fi
    ;;
  diff)
    cdk_ctx
    npx cdk diff --no-notices "$STACK" "${CTX[@]}"
    ;;
  up | resume)
    cdk_ctx
    say "Deploying $STACK (profile $AWS_PROFILE, $AWS_REGION). Pay per request; about \$0 a month idle."
    if [ "$DRY" = 1 ]; then
      npx cdk synth --no-notices "$STACK" "${CTX[@]}" >/dev/null
      say "  [dry-run] synth ok; would run: npx cdk deploy $STACK --require-approval never ${CTX[*]}"
      exit 0
    fi
    confirm up
    npx cdk deploy --no-notices "$STACK" --require-approval never "${CTX[@]}"
    api="$(output ApiUrl)"
    for _ in 1 2 3 4 5 6; do
      code="$(curl -s -o /dev/null -w '%{http_code}' "$api/.well-known/oauth-authorization-server" || true)"
      [ "$code" = 200 ] && break
      sleep 5
    done
    say "Metadata: HTTP $code"
    say "Add this URL in ChatGPT: $(output McpUrl)"
    ;;
  pause)
    die "there is nothing to pause: every part bills per request, so an idle connector costs about \$0. Use down to remove it."
    ;;
  down)
    st="$(stack_status)"
    [ "$st" = "NOT_DEPLOYED" ] && { say "Not deployed."; exit 0; }
    say "This deletes the connector's API (its URL), every sign-in account and all synced data."
    if [ "$DRY" = 1 ]; then
      say "  [dry-run] would run: npx cdk destroy $STACK --force"
      exit 0
    fi
    confirm down
    cdk_ctx
    npx cdk destroy --no-notices "$STACK" --force "${CTX[@]}"
    say "Stack: $(stack_status)"
    ;;
  add-user)
    email="${ARGS[0]:-}"
    [[ "$email" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "usage: add-user <email>"
    pool="$(output UserPoolId)"
    [ -n "$pool" ] || die "the stack is not deployed"
    run aws cognito-idp admin-create-user --user-pool-id "$pool" --username "$email" \
      --user-attributes Name=email,Value="$email" Name=email_verified,Value=true \
      --desired-delivery-mediums EMAIL --query 'User.UserStatus' --output text
    say "Cognito has emailed $email a temporary password. Signing in with it asks for a new one."
    ;;
  alexa-secret)
    name=/spee-connector/alexa/client-secret
    exists="$(aws ssm describe-parameters --parameter-filters "Key=Name,Values=$name" --query 'length(Parameters)' --output text)"
    rotate=0
    for a in "${ARGS[@]:-}"; do [ "$a" = "--rotate" ] && rotate=1; done
    if [ "$exists" = 1 ] && [ "$rotate" = 0 ]; then
      say "The Alexa client secret is already set ($name). --rotate replaces it; then run connector/scripts/alexa-skill.sh link again."
      exit 0
    fi
    # 48 random bytes, base64url. It reaches the AWS CLI through a 0600 file in a private temporary
    # folder, removed straight after, so it never appears in a process list or the terminal.
    if [ "$DRY" = 1 ]; then
      say "  [dry-run] would store a new random secret in $name (SecureString)"
    else
      tmp="$(mktemp -d)"
      chmod 700 "$tmp"
      (
        umask 077
        printf '{"Name":"%s","Type":"SecureString","Overwrite":true,"Description":"Spee connector: Alexa account-linking client secret (client id spee-alexa)","Value":"%s"}' \
          "$name" "$(openssl rand -base64 48 | tr '+/' '-_' | tr -d '=\n')" >"$tmp/p.json"
      )
      aws ssm put-parameter --cli-input-json "file://$tmp/p.json" --query Version --output text >/dev/null || {
        rm -rf "$tmp"
        die "could not store the secret"
      }
      rm -rf "$tmp"
    fi
    [ "$exists" = 1 ] || run aws ssm add-tags-to-resource --resource-type Parameter --resource-id "$name" --tags Key=project,Value=spee-connector
    say "Stored the Alexa client secret in SSM ($name, SecureString). It is never printed."
    ;;
  alexa-skill-id)
    id="${ARGS[0]:-}"
    [[ "$id" =~ ^amzn1\.ask\.skill\.[A-Za-z0-9-]+$ ]] || die "usage: alexa-skill-id amzn1.ask.skill.<id>"
    run aws ssm put-parameter --name /spee-connector/alexa/skill-id --type String --overwrite --value "$id" --query Version --output text >/dev/null
    run aws ssm add-tags-to-resource --resource-type Parameter --resource-id /spee-connector/alexa/skill-id --tags Key=project,Value=spee-connector
    say "Recorded the skill id. Run up to add its Alexa Skills Kit trigger."
    ;;
  *)
    die "unknown command: $CMD (status | diff | up | down | add-user <email> | alexa-secret | alexa-skill-id <id>)"
    ;;
esac
