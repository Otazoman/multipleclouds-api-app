#!/usr/bin/env bash
# Starts the API pipeline and the frontend pipeline of each cloud on one branch
# (dev by default), waits until they finish and prints one result table. Each
# cloud's runs are started only when that cloud's CLI is signed in; a cloud
# that fails does not stop the others (docs/getting-started.md).
#
# Usage: scripts/run-pipelines.sh [aws|google|azure ...]
#   No argument: all three clouds. Exit code 0 only when every pipeline
#   succeeded; 1 otherwise (also when a cloud is not signed in, a run is
#   refused or a run did not finish within WAIT_MINUTES).
#
# Run it signed in to the CLIs of the clouds given (the same sign-in as
# scripts/secrets-set.sh). Azure DevOps is used with `az login` (no PAT); the
# azure-devops extension of az is installed when it is missing.
#
# The names default to the dev environment of the infrastructure repository;
# override them in the environment if needed:
#   BRANCH (dev), AWS_REGION (ap-northeast-1), AWS_API_PROJECT
#   (api-service-cicd), AWS_FRONTEND_PROJECT (multicloud-aws-frontend-cicd-feweb),
#   GOOGLE_LOCATION (asia-northeast1), GOOGLE_API_TRIGGER (github-push-trigger),
#   GOOGLE_FRONTEND_TRIGGER (multicloud-google-fe-cicd-feweb),
#   AZURE_DEVOPS_ORG (https://dev.azure.com/otazoman-multicloud),
#   AZURE_DEVOPS_PROJECT (multicloud-api), AZURE_API_PIPELINE
#   (multicloud-api-deploy), AZURE_FRONTEND_PIPELINE
#   (multicloud-azure-frontend-cicd-feweb),
#   WAIT_MINUTES (60: longest wait for one run; the Azure API pipeline may
#   queue behind another run on its single agent), POLL_SECONDS (30)

set -u
set -o pipefail

usage() {
  echo "Usage: scripts/run-pipelines.sh [aws|google|azure ...]" >&2
  exit 2
}

clouds=()
for arg in "$@"; do
  case "$arg" in
    aws | google | azure) clouds+=("$arg") ;;
    *) usage ;;
  esac
done
(( ${#clouds[@]} > 0 )) || clouds=(aws google azure)

BRANCH="${BRANCH:-dev}"
AWS_REGION="${AWS_REGION:-ap-northeast-1}"
AWS_API_PROJECT="${AWS_API_PROJECT:-api-service-cicd}"
AWS_FRONTEND_PROJECT="${AWS_FRONTEND_PROJECT:-multicloud-aws-frontend-cicd-feweb}"
GOOGLE_LOCATION="${GOOGLE_LOCATION:-asia-northeast1}"
GOOGLE_API_TRIGGER="${GOOGLE_API_TRIGGER:-github-push-trigger}"
GOOGLE_FRONTEND_TRIGGER="${GOOGLE_FRONTEND_TRIGGER:-multicloud-google-fe-cicd-feweb}"
AZURE_DEVOPS_ORG="${AZURE_DEVOPS_ORG:-https://dev.azure.com/otazoman-multicloud}"
AZURE_DEVOPS_PROJECT="${AZURE_DEVOPS_PROJECT:-multicloud-api}"
AZURE_API_PIPELINE="${AZURE_API_PIPELINE:-multicloud-api-deploy}"
AZURE_FRONTEND_PIPELINE="${AZURE_FRONTEND_PIPELINE:-multicloud-azure-frontend-cicd-feweb}"
WAIT_MINUTES="${WAIT_MINUTES:-60}"
POLL_SECONDS="${POLL_SECONDS:-30}"

ERR_DIR="$(mktemp -d)"
trap 'rm -rf "$ERR_DIR"' EXIT
errf="$ERR_DIR/err"

# One entry per pipeline run, by index
run_cloud=()
run_label=()
run_ref=()
run_state=()   # running | done
run_result=()  # SUCCESS, FAILED ..., NOT STARTED ..., TIMEOUT ...
run_started=() # epoch seconds
run_url=()
refused=""

# First line of the CLI's error output, without secrets (the CLIs print none)
reason_of() {
  if [[ -s "$errf" ]]; then
    awk 'NF { sub(/^[ \t]+/, ""); print substr($0, 1, 200); exit }' "$errf"
  else
    echo "no details from the CLI"
  fi
}

add_run() { # cloud label ref(empty: not started) reason-if-not-started
  run_cloud+=("$1")
  run_label+=("$2")
  run_ref+=("$3")
  run_url+=("")
  if [[ -n "$3" ]]; then
    run_state+=(running)
    run_result+=("")
    run_started+=("$(date +%s)")
  else
    run_state+=("done")
    run_result+=("NOT STARTED: $4")
    run_started+=(0)
  fi
}

# Same sign-in checks and hints as scripts/secrets-set.sh
signed_in() { # cloud; sets HINT and REASON
  local account=""
  case "$1" in
    aws)
      HINT="aws login --remote --region $AWS_REGION"
      command -v aws > /dev/null 2>&1 || { REASON="the aws CLI is not installed"; return 1; }
      account="$(aws sts get-caller-identity --query Arn --output text 2> /dev/null || true)"
      ;;
    google)
      HINT="gcloud auth login --no-launch-browser"
      command -v gcloud > /dev/null 2>&1 || { REASON="the gcloud CLI is not installed"; return 1; }
      account="$(gcloud config get-value account 2> /dev/null || true)"
      # The VM's default service account cannot start builds
      [[ "$account" == *-compute@developer.gserviceaccount.com ]] && account=""
      ;;
    azure)
      HINT="az login --use-device-code"
      command -v az > /dev/null 2>&1 || { REASON="the az CLI is not installed"; return 1; }
      account="$(az account show --query user.name -o tsv 2> /dev/null || true)"
      ;;
  esac
  [[ -n "$account" ]] || { REASON="not signed in"; return 1; }
  echo "   $account"
}

start_aws() { # label project
  local id
  if id="$(aws codebuild start-build --project-name "$2" --source-version "$BRANCH" \
    --region "$AWS_REGION" --query build.id --output text 2> "$errf")" && [[ -n "$id" ]]; then
    add_run aws "$1" "$id"
  else
    add_run aws "$1" "" "start failed: $(reason_of)"
  fi
}

start_google() { # label trigger
  local start id="" trigger="" i
  start="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if ! id="$(gcloud builds triggers run "$2" --region="$GOOGLE_LOCATION" --branch="$BRANCH" \
    --quiet --format='value(metadata.build.id)' 2> "$errf")"; then
    add_run google "$1" "" "trigger failed: $(reason_of)"
    return
  fi
  # No build ID in the answer: the newest build of this trigger since the start
  # (of this trigger only: the other pipeline starts at almost the same time)
  if [[ -z "$id" ]]; then
    trigger="$(gcloud builds triggers describe "$2" --region="$GOOGLE_LOCATION" \
      --format='value(id)' 2> /dev/null || true)"
    for i in $(seq 1 30); do
      [[ -n "$trigger" ]] || break
      id="$(gcloud builds list --region="$GOOGLE_LOCATION" \
        --filter="buildTriggerId=\"$trigger\" AND createTime>=\"$start\"" \
        --sort-by=~createTime --limit=1 --format='value(id)' 2> /dev/null || true)"
      [[ -n "$id" ]] && break
      sleep 2
    done
  fi
  if [[ -z "$id" ]]; then
    add_run google "$1" "" "no build found after the trigger ran"
  else
    add_run google "$1" "$id"
  fi
}

start_azure() { # label pipeline
  local id
  if id="$(az pipelines run --name "$2" --branch "$BRANCH" --organization "$AZURE_DEVOPS_ORG" \
    --project "$AZURE_DEVOPS_PROJECT" --query id --output tsv 2> "$errf")" && [[ -n "$id" ]]; then
    add_run azure "$1" "$id"
  else
    refused=1
    add_run azure "$1" "" "start failed: $(reason_of)"
  fi
}

# Updates run $1 when it has finished
poll_run() {
  local i="$1" st="" url="" res=""
  case "${run_cloud[i]}" in
    aws)
      IFS=$'\t' read -r st url < <(aws codebuild batch-get-builds --ids "${run_ref[i]}" \
        --region "$AWS_REGION" --query 'builds[0].[buildStatus,logs.deepLink]' \
        --output text 2> /dev/null) || true
      [[ "$url" == None ]] && url=""
      case "$st" in
        "" | IN_PROGRESS) return ;;
        SUCCEEDED) run_result[i]=SUCCESS ;;
        *) run_result[i]="FAILED ($st)" ;;
      esac
      ;;
    google)
      st="$(gcloud builds describe "${run_ref[i]}" --region="$GOOGLE_LOCATION" \
        --format='value(status)' 2> /dev/null || true)"
      url="$(gcloud builds describe "${run_ref[i]}" --region="$GOOGLE_LOCATION" \
        --format='value(logUrl)' 2> /dev/null || true)"
      case "$st" in
        "" | PENDING | QUEUED | WORKING | STATUS_UNKNOWN) return ;;
        SUCCESS) run_result[i]=SUCCESS ;;
        *) run_result[i]="FAILED ($st)" ;;
      esac
      ;;
    azure)
      # tsv prints a flat list one value per line: put both on one line
      read -r st res < <(az pipelines runs show --id "${run_ref[i]}" \
        --organization "$AZURE_DEVOPS_ORG" --project "$AZURE_DEVOPS_PROJECT" \
        --query '[status,result]' --output tsv 2> /dev/null | tr '\t\n' '  ') || true
      url="$AZURE_DEVOPS_ORG/$AZURE_DEVOPS_PROJECT/_build/results?buildId=${run_ref[i]}"
      [[ "$st" == completed ]] || return
      if [[ "$res" == succeeded ]]; then
        run_result[i]=SUCCESS
      else
        run_result[i]="FAILED (${res:-unknown})"
      fi
      ;;
  esac
  [[ -n "$url" ]] && run_url[i]="$url"
  run_state[i]="done"
}

echo "== Sign-in"
for cloud in "${clouds[@]}"; do
  echo "$cloud"
  if ! signed_in "$cloud"; then
    echo "   $REASON: run \"$HINT\" first" >&2
    for label in API frontend; do
      add_run "$cloud" "$label" "" "$REASON (run: $HINT)"
    done
    continue
  fi
  echo "== Starting $cloud (branch $BRANCH)"
  case "$cloud" in
    aws)
      start_aws API "$AWS_API_PROJECT"
      start_aws frontend "$AWS_FRONTEND_PROJECT"
      ;;
    google)
      start_google API "$GOOGLE_API_TRIGGER"
      start_google frontend "$GOOGLE_FRONTEND_TRIGGER"
      ;;
    azure)
      # Without the extension, az would ask whether to install it, and wait
      az extension show --name azure-devops --output none 2> /dev/null \
        || az extension add --name azure-devops --only-show-errors --output none 2> /dev/null || true
      start_azure API "$AZURE_API_PIPELINE"
      start_azure frontend "$AZURE_FRONTEND_PIPELINE"
      ;;
  esac
done

echo
echo "== Waiting (each run up to $WAIT_MINUTES minutes)"
while :; do
  pending=0
  for i in "${!run_cloud[@]}"; do
    [[ "${run_state[i]}" == running ]] || continue
    poll_run "$i"
    if [[ "${run_state[i]}" == running ]]; then
      if (( $(date +%s) - run_started[i] >= WAIT_MINUTES * 60 )); then
        run_state[i]="done"
        run_result[i]="TIMEOUT (still running after $WAIT_MINUTES minutes: check the console link)"
      else
        pending=1
      fi
    fi
  done
  (( pending )) || break
  sleep "$POLL_SECONDS"
done

echo
printf '%-8s %-10s %-44s %s\n' "CLOUD" "PIPELINE" "RESULT" "CONSOLE"
failed=0
for i in "${!run_cloud[@]}"; do
  printf '%-8s %-10s %-44s %s\n' "${run_cloud[i]}" "${run_label[i]}" "${run_result[i]}" "${run_url[i]}"
  [[ "${run_result[i]}" == SUCCESS ]] || failed=$((failed + 1))
done

if [[ -n "$refused" ]]; then
  echo
  echo "Azure DevOps did not accept the run. Check that \`az login\` is the account with access to"
  echo "$AZURE_DEVOPS_ORG (project $AZURE_DEVOPS_PROJECT), then start the two pipelines by hand:"
  echo "   $AZURE_DEVOPS_ORG/$AZURE_DEVOPS_PROJECT/_build"
fi

echo
if (( failed > 0 )); then
  echo "$failed of ${#run_cloud[@]} pipeline runs did not succeed."
  exit 1
fi
echo "All ${#run_cloud[@]} pipeline runs succeeded."
