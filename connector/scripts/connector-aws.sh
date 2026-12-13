#!/usr/bin/env bash
# Turns Spee's ChatGPT connector on AWS on and off with AWS CDK (CloudFormation underneath).
#
#   bash connector/scripts/connector-aws.sh status              read-only: stack, endpoints, whether they answer, users, items
#   bash connector/scripts/connector-aws.sh diff                read-only: cdk diff against the deployed stack
#   bash connector/scripts/connector-aws.sh up   [--yes] [--dry-run]   cdk deploy; prints the URL to add in ChatGPT
#   bash connector/scripts/connector-aws.sh down [--yes] [--dry-run]   cdk destroy: removes the endpoint, accounts and data
#   bash connector/scripts/connector-aws.sh add-user <email>    creates a sign-in account; Cognito emails a temporary password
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
cdk_ctx() {
  local email
  email="$(alert_email)"
  [ "$email" = "None" ] && email=""
  CTX=(-c "dcr=${DCR:-off}" -c "domainPrefix=${DOMAIN_PREFIX:-spee-learner}")
  [ -n "$email" ] && CTX+=(-c "alertEmail=$email")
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
  *)
    die "unknown command: $CMD (status | diff | up | down | add-user <email>)"
    ;;
esac
