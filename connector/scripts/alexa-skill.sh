#!/usr/bin/env bash
# Sets up the hosted "spee french" Alexa skill with the ASK CLI: a NEW development skill whose
# endpoint is the connector's Alexa Lambda, with account linking to the connector's OAuth server.
# It never touches the hub's own skills ("speech coach" and the others in alexa/), never submits a
# skill for certification and never publishes one.
#
#   bash connector/scripts/alexa-skill.sh setup     create (or update) the skill, deploy its trigger, set the model,
#                                                   account linking and testing; safe to run again
#   bash connector/scripts/alexa-skill.sh link      set account linking again (after alexa-secret --rotate)
#   bash connector/scripts/alexa-skill.sh status    the skill's build and account-linking status
#   bash connector/scripts/alexa-skill.sh dry-run   print the plan and every command, change nothing
#
# Needs: the ASK CLI (`npm install -g ask-cli`, then `ask configure` signed in to your Amazon developer
# account; no AWS link needed), jq, and the AWS CLI with the same profile as connector-aws.sh (AWS_PROFILE).
# ASK_PROFILE picks the ASK CLI profile (default "default").
#
# Where things live: the skill id in SSM (/spee-connector/alexa/skill-id, plain String), the client
# secret in SSM (/spee-connector/alexa/client-secret, SecureString). The secret goes from SSM to the
# ASK CLI through a 0600 file in a private temporary folder that is deleted on exit; it is never printed.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$HERE/../alexa/skill-package"
AWS_SH="$HERE/connector-aws.sh"
# the same default profile as connector-aws.sh
export AWS_PROFILE="${AWS_PROFILE:-$(sed -n 's/^export AWS_PROFILE="\${AWS_PROFILE:-\(.*\)}"$/\1/p' "$AWS_SH")}"
export AWS_REGION="us-east-1" AWS_DEFAULT_REGION="us-east-1" AWS_PAGER=""
ASK_PROFILE="${ASK_PROFILE:-default}"
STAGE="development"
LOCALES=(en-CA en-US)
CMD="${1:-status}"
DRY=0
[ "$CMD" = "dry-run" ] && DRY=1

say() { printf '%s\n' "$*"; }
die() {
  printf 'alexa-skill: %s\n' "$*" >&2
  exit 1
}
TMP="$(mktemp -d)"
chmod 700 "$TMP"
trap 'rm -rf "$TMP"' EXIT

askc() {
  if [ "$DRY" = 1 ]; then
    say "  [dry-run] ask $* -p $ASK_PROFILE" >&2
    echo '{}'
  else
    ask "$@" -p "$ASK_PROFILE"
  fi
}
param() { aws ssm get-parameter --name "$1" --query Parameter.Value --output text 2>/dev/null || true; }
output() { aws cloudformation describe-stacks --stack-name SpeeConnector --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }

need() {
  command -v jq >/dev/null || die "jq is needed (brew install jq)"
  if [ "$DRY" = 0 ]; then
    command -v ask >/dev/null || die "the ASK CLI is needed: npm install -g ask-cli, then ask configure"
    ask smapi get-vendor-list -p "$ASK_PROFILE" >/dev/null 2>&1 || die "the ASK CLI profile '$ASK_PROFILE' does not work: run ask configure"
  fi
  aws sts get-caller-identity >/dev/null 2>&1 || die "AWS credentials for $AWS_PROFILE do not work"
}

# The hub's own skill ids (git-ignored files in alexa/): this script must never change those skills.
hub_ids() {
  local root="$HERE/../.."
  for f in "$root/alexa/skill-id.local.json" "$root/alexa/skill-ids.local.json"; do
    [ -f "$f" ] && jq -r '.. | strings | select(startswith("amzn1.ask.skill."))' "$f" 2>/dev/null
  done
  [ -n "${ALEXA_SKILL_ID:-}" ] && echo "$ALEXA_SKILL_ID"
  return 0
}

skill_id() {
  local id
  id="$(param /spee-connector/alexa/skill-id)"
  [[ "$id" =~ ^amzn1\.ask\.skill\. ]] || id=""
  if [ -n "$id" ] && hub_ids | grep -qx "$id"; then die "the recorded skill id is one of the hub's own skills; refusing to change it"; fi
  echo "$id"
}

wait_built() {
  local id="$1" i st
  [ "$DRY" = 1 ] && return 0
  for i in $(seq 1 45); do
    st="$(ask smapi get-skill-status -s "$id" -p "$ASK_PROFILE" 2>/dev/null || echo '{}')"
    if echo "$st" | jq -e '[.interactionModel[]?.lastUpdateRequest.status] | length > 0 and all(. == "SUCCEEDED")' >/dev/null 2>&1; then
      say "  model built"
      return 0
    fi
    if echo "$st" | jq -e '[.interactionModel[]?.lastUpdateRequest.status] | any(. == "FAILED")' >/dev/null 2>&1; then
      echo "$st" | jq '.interactionModel' >&2
      die "the interaction model build failed"
    fi
    sleep 4
  done
  die "the model build did not finish in 180 s; check: bash connector/scripts/alexa-skill.sh status"
}

link() {
  local id="$1" api domain assets secret f
  api="$(output ApiUrl)"
  domain="$(output SignInDomain | sed -E 's#^https://##')"
  # The Alexa app only shows a sign-in page whose every content domain is listed. Cognito's
  # hosted page loads its scripts and styles from a CloudFront domain, so list those too.
  assets="$(curl -fsL "https://$domain/login?client_id=$(output CognitoClientId)&response_type=code&redirect_uri=$api/oauth/callback" 2>/dev/null \
    | grep -oE '(src|href)="https://[^/"]+' | sed -E 's#^(src|href)="https://##' | grep -vxF "$domain" | sort -u | tr '\n' ' ' || true)"
  f="$TMP/account-linking.json"
  if [ "$DRY" = 1 ]; then
    say "  [dry-run] would set account linking: AUTH_CODE, $api/oauth/authorize, $api/oauth/token, client spee-alexa, HTTP Basic, PKCE S256, scope spee:alexa, domains: $domain $assets"
    return 0
  fi
  secret="$(aws ssm get-parameter --name /spee-connector/alexa/client-secret --with-decryption --query Parameter.Value --output text 2>/dev/null || true)"
  [ -n "$secret" ] || die "no client secret in SSM: bash connector/scripts/connector-aws.sh alexa-secret"
  (
    umask 077
    SPEE_ALEXA_SECRET="$secret" jq -n --arg api "$api" --arg domain "$domain" --arg assets "$assets" '{accountLinkingRequest: {
      type: "AUTH_CODE",
      authorizationUrl: ($api + "/oauth/authorize"),
      accessTokenUrl: ($api + "/oauth/token"),
      domains: ([$domain] + ($assets | split(" ") | map(select(length > 0)))),
      clientId: "spee-alexa",
      clientSecret: env.SPEE_ALEXA_SECRET,
      accessTokenScheme: "HTTP_BASIC",
      scopes: ["spee:alexa"],
      defaultTokenExpirationInSeconds: 3600,
      skipOnEnablement: false,
      pkceConfiguration: {status: "ENABLED", codeChallengeMethod: "S256"}
    }}' >"$f"
  )
  unset secret
  ask smapi update-account-linking-info -s "$id" -g "$STAGE" --account-linking-request "file:$f" -p "$ASK_PROFILE" >/dev/null
  rm -f "$f"
  say "  account linking set (the secret went from SSM to Alexa without being printed)"
  # Pin the connector to this developer account's redirect URLs.
  local vendor
  vendor="$(ask smapi get-account-linking-info -s "$id" -g "$STAGE" -p "$ASK_PROFILE" | jq -r '.accountLinkingResponse.redirectUrls[0] // ""' | sed -E 's#.*/link/##')"
  if [[ "$vendor" =~ ^[A-Z0-9]{6,20}$ ]]; then
    aws ssm put-parameter --name /spee-connector/alexa/vendor-id --type String --overwrite --value "$vendor" >/dev/null
    say "  recorded the vendor id for the redirect pin (the next up applies it)"
  fi
}

case "$CMD" in
  setup | dry-run)
    need
    id="$(skill_id)"
    manifest="$TMP/skill.json"
    if [ -z "$id" ]; then
      say "Creating a new development skill \"spee french\"."
      jq 'del(.manifest.apis.custom.endpoint)' "$PKG/skill.json" >"$manifest"
      out="$(askc smapi create-skill-for-vendor --manifest "file:$manifest")"
      id="$(echo "$out" | jq -r '.skillId // empty')"
      [ "$DRY" = 1 ] && id="amzn1.ask.skill.DRY-RUN"
      [ -n "$id" ] || die "the create answered without a skill id: $out"
      if [ "$DRY" = 0 ]; then
        bash "$AWS_SH" alexa-skill-id "$id"
        sleep 5
      fi
    else
      say "Updating the recorded skill (id in SSM)."
    fi
    if [ "$DRY" = 0 ]; then
      bash "$AWS_SH" alexa-secret
      bash "$AWS_SH" up --yes # adds the Alexa Skills Kit trigger for this skill id
    else
      say "  [dry-run] would run: connector-aws.sh alexa-secret, then connector-aws.sh up --yes"
    fi
    arn="$(output AlexaFunctionArn)"
    jq --arg arn "$arn" '.manifest.apis.custom.endpoint = {uri: $arn}' "$PKG/skill.json" >"$manifest"
    askc smapi update-skill-manifest -s "$id" -g "$STAGE" --manifest "file:$manifest" >/dev/null
    say "  endpoint: the connector's Alexa Lambda"
    for loc in "${LOCALES[@]}"; do
      askc smapi set-interaction-model -s "$id" -g "$STAGE" -l "$loc" --interaction-model "file:$PKG/interactionModels/custom/$loc.json" >/dev/null
    done
    wait_built "$id"
    link "$id"
    [ "$DRY" = 0 ] && bash "$AWS_SH" up --yes >/dev/null # applies the vendor pin
    askc smapi set-skill-enablement -s "$id" -g "$STAGE" >/dev/null
    say "Done. Testing is on for \"spee french\" (development stage). Next: link your Spee account in the Alexa app (Skills, Your Skills, Dev, Spee French)."
    ;;
  link)
    need
    id="$(skill_id)"
    [ -n "$id" ] || die "no skill recorded yet: run setup"
    link "$id"
    ;;
  status)
    need
    id="$(skill_id)"
    [ -n "$id" ] || {
      say "No skill recorded yet (run setup)."
      exit 0
    }
    ask smapi get-skill-status -s "$id" -p "$ASK_PROFILE" | jq '{manifest: .manifest.lastUpdateRequest.status, models: (.interactionModel | map_values(.lastUpdateRequest.status))}'
    ask smapi get-account-linking-info -s "$id" -g "$STAGE" -p "$ASK_PROFILE" | jq '.accountLinkingResponse | {type, authorizationUrl, accessTokenUrl, clientId, scopes, accessTokenScheme, pkce: .pkceConfiguration}'
    ;;
  *)
    die "unknown command: $CMD (setup | link | status | dry-run)"
    ;;
esac
