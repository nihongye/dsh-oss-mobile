#!/usr/bin/env bash
# DSH OSS Mobile — Aliyun Cloud Shell one-click provisioner.
#
# Run this inside Aliyun Cloud Shell (recommended) or with an admin `aliyun`
# CLI profile. It creates a least-privilege RAM user/role, an AccessKey,
# a private OSS bucket (unless an existing bucket is supplied), and a CORS rule.
# With --pc-name it creates an isolated RAM user/role/policy set and a
# per-computer default prefix (dsh-oss-mobile/<pc-name>) so each computer can
# be revoked and audited independently.
# The AccessKey secret is printed only once at the end, inside the JSON that
# DSH's "一键凭证 JSON" field accepts.
set -Eeuo pipefail

REGION="${OSS_REGION:-cn-shanghai}"
BUCKET="${OSS_BUCKET:-}"
PREFIX="${OSS_PREFIX:-dsh-oss-mobile}"
PREFIX_EXPLICIT=0
if [ -n "${OSS_PREFIX:-}" ]; then PREFIX_EXPLICIT=1; fi
CORS_ORIGIN="${OSS_CORS_ORIGIN:-*}"
PC_NAME="${OSS_PC_NAME:-}"
RAM_USER_BASE="${RAM_USER:-dshossmobile}"
ROLE_NAME_BASE="${ROLE_NAME:-dshossrole}"
RAM_USER="$RAM_USER_BASE"
ROLE_NAME="$ROLE_NAME_BASE"
ALLOWED_IPS="${OSS_ALLOWED_IPS:-}"
ASSUME_POLICY_NAME="dsh-oss-mobile-assume-role"
ROLE_POLICY_NAME="dsh-oss-mobile-role"
YES=0
DRY_RUN=0
NEW_ACCESS_KEY=0
UPDATE_EXISTING=0
ADDED_OSS_FULL=0
TMP_PY=""
OSS_OK=0
DETACH_OK=1

usage() {
  cat <<'EOF'
Usage: aliyun-oneclick.sh [options]

Provision DSH OSS Mobile in Aliyun Cloud Shell. With no --yes the script
prompts for PC name, Region, Bucket (blank = auto-generate), Prefix, CORS
origin and optional AssumeRole source-IP restrictions.

Options:
  --pc-name <name>          Per-computer profile: create RAM user/role/policies
                            suffixed with -<name> and default Prefix to
                            dsh-oss-mobile/<name>. Recommended for multiple PCs
                            (name: 1-24 chars, [a-z0-9][a-z0-9._-]*).
  --region <region>         OSS region (default: cn-shanghai)
  --bucket <name>           Existing bucket to reuse; omit to auto-create one
  --prefix <prefix>         OSS object prefix (default: dsh-oss-mobile, or
                            dsh-oss-mobile/<pc-name> in per-PC mode)
  --cors-origin <origin>    Allowed CORS origin(s), comma-separated (default: *)
  --ram-user <name>         RAM user base name (default: dshossmobile)
  --role-name <name>        RAM role base name (default: dshossrole)
  --allowed-ip <ip/cidr>    Comma-separated source IP/CIDR allowed to call
                            sts:AssumeRole with this profile (optional;
                            repeatable). Use the computer's stable public
                            egress IP/CIDR. Adds an acs:SourceIp condition to
                            the RAM user's AssumeRole policy and prints the
                            console-only AccessKey network restriction step.
  --new-access-key          Create another AccessKey when the RAM user already has one
  --update-existing         Update an existing role trust/MaxSessionDuration and
                            existing policy versions. Without this, existing
                            RAM users, roles and policies are skipped unchanged.
  --yes, -y                 Non-interactive; accept the defaults/options above
  --dry-run                 Validate and print the plan without calling Aliyun
  --help, -h                Show this help

Notes:
  * For multiple computers, run once per computer with a distinct --pc-name.
    Each run creates its own RAM user, role and policies; the printed prefix
    defaults to dsh-oss-mobile/<pc-name>. Do not reuse the same --pc-name for
    two computers.
  * Without --pc-name the script keeps the legacy shared names
    (dshossmobile/dshossrole/dsh-oss-mobile-*) and should be provisioned once.
  * Re-running is idempotent for existing RAM users, roles and policies: they
    are skipped unless --update-existing is given. If the RAM user already has
    an AccessKey, the script skips AccessKey creation and Bucket/CORS setup and
    exits successfully; reuse the saved credential JSON, or pass
    --new-access-key (or delete an old key) to issue a fresh credential.
  * The script updates its own role/trust/policy objects and configures CORS,
    but never removes unrelated RAM policies/users or other OSS objects.
  * --allowed-ip restricts sts:AssumeRole for this profile. Alibaba Cloud's
    permanent-AccessKey network restriction is configured in the RAM console;
    the script prints the exact console steps after printing the credentials.
  * The generated AccessKey has sts:AssumeRole plus (during this run only)
    AliyunOSSFullAccess so the script can create the bucket and CORS rule.
    The temporary managed policy is detached before the script exits.
  * The printed JSON contains AccessKeySecret. Import it into DSH and do not
    paste it into chats, logs, or public repositories.
EOF
}

die() { echo "error: $*" >&2; exit 1; }
say() { echo "[dsh-oss] $*"; }

run_with_timeout() {
  local seconds="$1"; shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$seconds" "$@"
  else
    "$@"
  fi
}

normalize_pc_name() {
  PC_NAME="$(printf '%s' "$PC_NAME" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | tr '[:upper:]' '[:lower:]')"
  if [ -n "$PC_NAME" ]; then
    [[ "$PC_NAME" =~ ^[a-z0-9][a-z0-9._-]{0,23}$ ]] || die "invalid PC name: $PC_NAME (use 1-24 chars: letters, digits, . _ -; start with a letter or digit)"
    case "$PC_NAME" in *..*) die "invalid PC name: $PC_NAME" ;; esac
  fi
}

apply_pc_profile() {
  local suffix=""
  if [ -n "$PC_NAME" ]; then suffix="-$PC_NAME"; fi
  RAM_USER="${RAM_USER_BASE}${suffix}"
  ROLE_NAME="${ROLE_NAME_BASE}${suffix}"
  ASSUME_POLICY_NAME="dsh-oss-mobile-assume-role${suffix}"
  ROLE_POLICY_NAME="dsh-oss-mobile-role${suffix}"
  if [ -n "$PC_NAME" ] && [ "$PREFIX_EXPLICIT" -eq 0 ]; then
    PREFIX="dsh-oss-mobile/${PC_NAME}"
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --region) REGION="${2:?--region needs a value}"; shift 2 ;;
    --bucket) BUCKET="${2:?--bucket needs a value}"; shift 2 ;;
    --prefix) PREFIX="${2:?--prefix needs a value}"; PREFIX_EXPLICIT=1; shift 2 ;;
    --pc-name) PC_NAME="${2:?--pc-name needs a value}"; shift 2 ;;
    --allowed-ip)
      allowed_value="${2:?--allowed-ip needs a value}"
      if [ -n "$ALLOWED_IPS" ]; then ALLOWED_IPS="$ALLOWED_IPS,$allowed_value"; else ALLOWED_IPS="$allowed_value"; fi
      shift 2 ;;
    --cors-origin) CORS_ORIGIN="${2:?--cors-origin needs a value}"; shift 2 ;;
    --ram-user) RAM_USER_BASE="${2:?--ram-user needs a value}"; shift 2 ;;
    --role-name) ROLE_NAME_BASE="${2:?--role-name needs a value}"; shift 2 ;;
    --new-access-key) NEW_ACCESS_KEY=1; shift ;;
    --update-existing) UPDATE_EXISTING=1; shift ;;
    --yes|-y) YES=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

ask() {
  local label="$1" default="$2" answer=""
  if [ -t 0 ]; then
    read -r -p "$label [$default]: " answer || true
  elif [ -r /dev/tty ]; then
    read -r -p "$label [$default]: " answer < /dev/tty || true
  else
    return 1
  fi
  if [ -n "$answer" ]; then printf '%s' "$answer"; else printf '%s' "$default"; fi
}

cleanup() {
  if [ "${ADDED_OSS_FULL:-0}" = "1" ]; then
    if aliyun ram DetachPolicyFromUser --PolicyName AliyunOSSFullAccess --PolicyType System --UserName "$RAM_USER" >/dev/null 2>&1; then
      ADDED_OSS_FULL=0
    else
      echo "[dsh-oss] warning: could not detach temporary AliyunOSSFullAccess from $RAM_USER; detach it in RAM console." >&2
    fi
  fi
  if [ -n "${TMP_PY:-}" ] && [ -d "$TMP_PY" ]; then rm -rf "$TMP_PY" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

IS_INTERACTIVE=0
if [ "$DRY_RUN" -eq 0 ] && [ "$YES" -eq 0 ]; then
  if [ -t 0 ] || [ -r /dev/tty ]; then
    IS_INTERACTIVE=1
  else
    die "no interactive terminal; re-run with --yes and any desired --pc-name/--region/--bucket/--prefix flags"
  fi
fi

if [ "$IS_INTERACTIVE" -eq 1 ]; then
  PC_NAME="$(ask 'PC name (per-PC credentials; blank = legacy shared)' "$PC_NAME")"
fi
normalize_pc_name
apply_pc_profile

if [ "$IS_INTERACTIVE" -eq 1 ]; then
  REGION="$(ask 'Region' "$REGION")"
  BUCKET="$(ask 'Bucket (blank = auto-generate)' "$BUCKET")"
  PREFIX="$(ask 'Prefix' "$PREFIX")"
  CORS_ORIGIN="$(ask 'CORS origin (or comma-separated origins)' "$CORS_ORIGIN")"
  ALLOWED_IPS="$(ask 'Allowed public IP/CIDR for sts:AssumeRole (optional)' "$ALLOWED_IPS")"
fi

# Normalize and validate inputs.
REGION="$(printf '%s' "$REGION" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
[[ "$REGION" =~ ^[a-z0-9-]+$ ]] || die "invalid region: $REGION"
PREFIX="$(printf '%s' "$PREFIX" | sed 's#^/*##; s#/*$##')"
[ -n "$PREFIX" ] || PREFIX="dsh-oss-mobile"
[[ "$PREFIX" =~ ^[A-Za-z0-9._/-]+$ ]] || die "invalid prefix: $PREFIX"
case "$PREFIX" in *..*|*'//'*) die "invalid prefix: $PREFIX" ;; esac
[[ "$RAM_USER" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die "invalid RAM user name: $RAM_USER"
[[ "$ROLE_NAME" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die "invalid RAM role name: $ROLE_NAME"
[[ "$ASSUME_POLICY_NAME" =~ ^[A-Za-z0-9._-]{1,128}$ ]] || die "invalid AssumeRole policy name: $ASSUME_POLICY_NAME"
[[ "$ROLE_POLICY_NAME" =~ ^[A-Za-z0-9._-]{1,128}$ ]] || die "invalid role policy name: $ROLE_POLICY_NAME"
BUCKET="$(printf '%s' "$BUCKET" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
BUCKET_GENERATED=0
if [ -z "$BUCKET" ]; then
  BUCKET="dsh-oss-$(python3 -c 'import secrets; print(secrets.token_hex(4))')"
  BUCKET_GENERATED=1
fi
[[ "$BUCKET" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]] || die "invalid OSS bucket name: $BUCKET"
CORS_ORIGIN="$(python3 - "$CORS_ORIGIN" <<'PY'
import sys
text = sys.argv[1]
parts = [part.strip() for part in text.split(',') if part.strip()]
if not parts:
    parts = ['*']
for part in parts:
    if any(ch in part for ch in '\r\n'):
        raise SystemExit('invalid CORS origin')
print(','.join(parts))
PY
)" || die "invalid CORS origin"
ALLOWED_IP_JSON="$(python3 - "$ALLOWED_IPS" <<'PY'
import ipaddress, json, sys
text = sys.argv[1]
parts = [part.strip() for part in text.replace(';', ',').split(',') if part.strip()]
result = []
for part in parts:
    try:
        result.append(str(ipaddress.ip_network(part, strict=False)))
    except ValueError:
        raise SystemExit(f"invalid allowed IP/CIDR: {part}")
print(json.dumps(result))
PY
)" || die "invalid --allowed-ip value"
ALLOWED_IP_DISPLAY="$(python3 -c 'import json,sys; print(", ".join(json.loads(sys.argv[1])))' "$ALLOWED_IP_JSON")"
[ -n "$ALLOWED_IP_DISPLAY" ] || ALLOWED_IP_DISPLAY="none"
case ", $ALLOWED_IP_DISPLAY," in
  *", 0.0.0.0/0,"*|*", ::/0,"*) say "warning: a /0 allowed-ip entry does not restrict source addresses" ;;
esac

ENDPOINT="oss-${REGION}.aliyuncs.com"
say "PC profile: ${PC_NAME:-legacy-shared}"
say "Region: $REGION"
say "Endpoint: $ENDPOINT"
say "Bucket: $BUCKET$([ "$BUCKET_GENERATED" = "1" ] && printf ' (auto-generated)')"
say "Prefix: $PREFIX"
say "CORS origin(s): $CORS_ORIGIN"
say "RAM user: $RAM_USER"
say "RAM role: $ROLE_NAME"
say "AssumeRole policy: $ASSUME_POLICY_NAME"
say "Role policy: $ROLE_POLICY_NAME"
say "AssumeRole source IP restriction: $ALLOWED_IP_DISPLAY"

if [ "$DRY_RUN" -eq 1 ]; then
  say "dry-run: no Aliyun resources were changed."
  exit 0
fi

command -v python3 >/dev/null 2>&1 || die "python3 is required (Cloud Shell includes it)"
command -v aliyun >/dev/null 2>&1 || die "aliyun CLI is required; run this in Aliyun Cloud Shell or configure an admin aliyun profile"
if ! python3 -m pip --version >/dev/null 2>&1; then
  die "python3 pip is required to install oss2 for Bucket/CORS setup"
fi

if [ "$YES" -eq 0 ]; then
  confirm="$(ask 'Create/update these resources now? (Y/n)' 'Y')"
  case "$confirm" in y|Y|yes|YES) ;; *) say "cancelled"; exit 0 ;; esac
fi

say "checking Aliyun identity..."
IDENTITY="$(aliyun sts GetCallerIdentity)" || die "aliyun sts GetCallerIdentity failed; log in to Cloud Shell / check CLI credentials"
ACCOUNT_ID="$(printf '%s' "$IDENTITY" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("AccountId",""))')"
[ -n "$ACCOUNT_ID" ] || die "could not read AccountId from GetCallerIdentity"
ROLE_ARN="acs:ram::${ACCOUNT_ID}:role/${ROLE_NAME}"

USER_EXISTS=0
if aliyun ram GetUser --UserName "$RAM_USER" >/dev/null 2>&1; then USER_EXISTS=1; fi
ROLE_EXISTS=0
if aliyun ram GetRole --RoleName "$ROLE_NAME" >/dev/null 2>&1; then ROLE_EXISTS=1; fi

KEY_COUNT=0
if [ "$USER_EXISTS" -eq 1 ]; then
  KEYS_JSON="$(aliyun ram ListAccessKeys --UserName "$RAM_USER")" || die "could not list AccessKeys for $RAM_USER"
  KEY_COUNT="$(printf '%s' "$KEYS_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); k=(d.get("AccessKeys") or {}).get("AccessKey") or []; print(len(k))')"
fi
if [ "$NEW_ACCESS_KEY" -eq 1 ] && [ "$KEY_COUNT" -ge 2 ]; then
  die "RAM user $RAM_USER already has the maximum of 2 AccessKeys; delete one in RAM console first."
fi

TRUST_DOC="$(python3 - "$ACCOUNT_ID" "$RAM_USER" <<'PY'
import json, sys
account, user = sys.argv[1], sys.argv[2]
print(json.dumps({
    "Version": "1",
    "Statement": [{
        "Effect": "Allow",
        "Action": "sts:AssumeRole",
        "Principal": {"RAM": [f"acs:ram::{account}:user/{user}"]},
    }],
}, separators=(',', ':')))
PY
)"
ASSUME_DOC="$(python3 - "$ACCOUNT_ID" "$ROLE_NAME" "$ALLOWED_IP_JSON" <<'PY'
import json, sys
account, role, allowed_raw = sys.argv[1], sys.argv[2], sys.argv[3]
allowed = json.loads(allowed_raw)
statement = {
    "Effect": "Allow",
    "Action": "sts:AssumeRole",
    "Resource": f"acs:ram::{account}:role/{role}",
}
if allowed:
    statement["Condition"] = {"IpAddress": {"acs:SourceIp": allowed}}
print(json.dumps({"Version": "1", "Statement": [statement]}, separators=(',', ':')))
PY
)"
ROLE_DOC="$(python3 - "$BUCKET" "$PREFIX" <<'PY'
import json, sys
bucket, prefix = sys.argv[1], sys.argv[2]
print(json.dumps({
    "Version": "1",
    "Statement": [{
        "Effect": "Allow",
        "Action": [
            "oss:ListObjects",
            "oss:GetBucketCors",
            "oss:GetObject",
            "oss:PutObject",
            "oss:DeleteObject",
            "oss:GetObjectAcl",
            "oss:PutObjectAcl",
        ],
        "Resource": [
            f"acs:oss:*:*:{bucket}",
            f"acs:oss:*:*:{bucket}/{prefix}/*",
        ],
    }],
}, separators=(',', ':')))
PY
)"

say "ensuring RAM user, role and policies..."
if [ "$USER_EXISTS" -eq 0 ]; then
  aliyun ram CreateUser --UserName "$RAM_USER" --DisplayName "DSH OSS Mobile" >/dev/null
else
  say "RAM user $RAM_USER already exists; skipping user creation"
fi
if [ "$ROLE_EXISTS" -eq 0 ]; then
  aliyun ram CreateRole --RoleName "$ROLE_NAME" --AssumeRolePolicyDocument "$TRUST_DOC" --MaxSessionDuration 43200 --Description "DSH OSS Mobile bridge role" >/dev/null
elif [ "$UPDATE_EXISTING" -eq 1 ]; then
  say "RAM role $ROLE_NAME already exists; updating trust policy and max session duration"
  aliyun ram UpdateRole --RoleName "$ROLE_NAME" --NewAssumeRolePolicyDocument "$TRUST_DOC" --NewMaxSessionDuration 43200 >/dev/null
else
  say "RAM role $ROLE_NAME already exists; skipping role update (use --update-existing to update it)"
fi

upsert_policy() {
  local name="$1" doc="$2"
  if aliyun ram GetPolicy --PolicyName "$name" --PolicyType Custom >/dev/null 2>&1; then
    if [ "$UPDATE_EXISTING" -eq 1 ]; then
      say "policy $name already exists; updating its default version"
      aliyun ram CreatePolicyVersion --PolicyName "$name" --PolicyDocument "$doc" --SetAsDefault true >/dev/null
    else
      say "policy $name already exists; skipping policy update (use --update-existing to update it)"
    fi
  else
    aliyun ram CreatePolicy --PolicyName "$name" --PolicyDocument "$doc" --Description "DSH OSS Mobile" >/dev/null
  fi
}
upsert_policy "$ASSUME_POLICY_NAME" "$ASSUME_DOC"
upsert_policy "$ROLE_POLICY_NAME" "$ROLE_DOC"

policy_attached_to_user() {
  local name="$1"
  aliyun ram ListPoliciesForUser --UserName "$RAM_USER" 2>/dev/null | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
    policies = (data.get("Policies") or {}).get("Policy") or []
    raise SystemExit(0 if any(p.get("PolicyName") == sys.argv[1] for p in policies) else 1)
except SystemExit:
    raise
except Exception:
    raise SystemExit(1)
' "$name"
}

policy_attached_to_role() {
  local name="$1"
  aliyun ram ListPoliciesForRole --RoleName "$ROLE_NAME" 2>/dev/null | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
    policies = (data.get("Policies") or {}).get("Policy") or []
    raise SystemExit(0 if any(p.get("PolicyName") == sys.argv[1] for p in policies) else 1)
except SystemExit:
    raise
except Exception:
    raise SystemExit(1)
' "$name"
}

if policy_attached_to_user "$ASSUME_POLICY_NAME"; then
  say "policy $ASSUME_POLICY_NAME is already attached to RAM user; skipping attachment"
else
  aliyun ram AttachPolicyToUser --PolicyName "$ASSUME_POLICY_NAME" --PolicyType Custom --UserName "$RAM_USER" >/dev/null
fi
if policy_attached_to_role "$ROLE_POLICY_NAME"; then
  say "policy $ROLE_POLICY_NAME is already attached to RAM role; skipping attachment"
else
  aliyun ram AttachPolicyToRole --PolicyName "$ROLE_POLICY_NAME" --PolicyType Custom --RoleName "$ROLE_NAME" >/dev/null
fi

if [ "$USER_EXISTS" -eq 1 ] && [ "$KEY_COUNT" -gt 0 ] && [ "$NEW_ACCESS_KEY" -eq 0 ]; then
  say "RAM user $RAM_USER already has $KEY_COUNT AccessKey(s); skipping AccessKey creation and Bucket/CORS setup"
  say "Existing RAM resources were left unchanged. Reuse the saved credential JSON, or re-run with --new-access-key (max 2) or delete an old AccessKey to issue a fresh credential."
  exit 0
fi

say "creating AccessKey..."
KEY_JSON="$(aliyun ram CreateAccessKey --UserName "$RAM_USER")" || die "CreateAccessKey failed"
read -r AK_ID AK_SECRET < <(printf '%s' "$KEY_JSON" | python3 -c 'import json,sys; k=json.load(sys.stdin).get("AccessKey") or {}; print(k.get("AccessKeyId","")); print(k.get("AccessKeySecret",""))' | paste -sd' ' -)
[ -n "$AK_ID" ] && [ -n "$AK_SECRET" ] || die "could not parse the new AccessKey"
if [ "$KEY_COUNT" -gt 0 ]; then
  say "note: a new AccessKey was created because --new-access-key was set; old keys were left untouched"
fi

# Install oss2 before attaching the temporary OSS permissions. This keeps the
# elevated permission window short and lets an interrupted pip attempt exit
# without leaving AliyunOSSFullAccess attached.
TMP_PY=""
OSS2_OK=0
if python3 -c 'import oss2' >/dev/null 2>&1; then
  say "using preinstalled oss2 helper"
  OSS2_OK=1
else
  TMP_PY="$(mktemp -d)"
  install_oss2() {
    local target="$1"; shift
    rm -rf "$target"
    mkdir -p "$target"
    run_with_timeout 60 python3 -m pip install --quiet --disable-pip-version-check --no-input --timeout 15 --retries 1 --target "$target" "$@" oss2
  }
  say "installing oss2 helper (Aliyun PyPI mirror, 60s timeout)..."
  if install_oss2 "$TMP_PY" --index-url https://mirrors.aliyun.com/pypi/simple/ --trusted-host mirrors.aliyun.com; then
    OSS2_OK=1
  else
    say "mirror install failed or timed out; retrying default PyPI (60s timeout)..."
    if install_oss2 "$TMP_PY"; then
      OSS2_OK=1
    fi
  fi
fi

if [ "$OSS2_OK" -ne 1 ]; then
  say "warning: could not install oss2; skipping automatic Bucket/CORS setup. The credential JSON is still printed below; configure the bucket and CORS manually if needed."
else
  # OSS bucket/CORS setup needs bucket-level permissions. Attach the managed
  # OSSFullAccess policy only for this short run, then detach it before
  # printing credentials. Preserve it if the account already had it attached.
  HAD_OSS_FULL="$(aliyun ram ListPoliciesForUser --UserName "$RAM_USER" 2>/dev/null | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin)
    print("1" if any(p.get("PolicyName")=="AliyunOSSFullAccess" for p in ((d.get("Policies") or {}).get("Policy") or [])) else "0")
except Exception:
    print("0")' || true)"
  if [ "$HAD_OSS_FULL" != "1" ]; then
    ADDED_OSS_FULL=1
    aliyun ram AttachPolicyToUser --PolicyName AliyunOSSFullAccess --PolicyType System --UserName "$RAM_USER" >/dev/null
  fi

  say "creating/checking Bucket and CORS..."
  OSS2_PYTHONPATH="${PYTHONPATH:-}"
  if [ -n "$TMP_PY" ]; then
    OSS2_PYTHONPATH="$TMP_PY${OSS2_PYTHONPATH:+:$OSS2_PYTHONPATH}"
  fi
  if PYTHONPATH="$OSS2_PYTHONPATH" \
    DSH_OSS_AK="$AK_ID" DSH_OSS_SK="$AK_SECRET" DSH_OSS_REGION="$REGION" \
    DSH_OSS_BUCKET="$BUCKET" DSH_OSS_ORIGINS="$CORS_ORIGIN" \
    run_with_timeout 60 python3 - <<'PY'
import os, sys
import oss2

region = os.environ["DSH_OSS_REGION"]
bucket_name = os.environ["DSH_OSS_BUCKET"]
origins = [item.strip() for item in os.environ["DSH_OSS_ORIGINS"].split(",") if item.strip()] or ["*"]
endpoint = f"oss-{region}.aliyuncs.com"
auth = oss2.Auth(os.environ["DSH_OSS_AK"], os.environ["DSH_OSS_SK"])
bucket = oss2.Bucket(auth, endpoint, bucket_name)
exists = True
try:
    bucket.get_bucket_info()
except oss2.exceptions.OssError as error:
    if getattr(error, "status", None) == 404 or getattr(error, "code", "") == "NoSuchBucket":
        exists = False
    else:
        print(f"OSS lookup failed: {getattr(error, 'code', '')} {getattr(error, 'status', '')}", file=sys.stderr)
        raise
if not exists:
    bucket.create_bucket()
    print(f"created bucket {bucket_name}")
else:
    print(f"using existing bucket {bucket_name}")
bucket.put_bucket_acl(oss2.BUCKET_ACL_PRIVATE)
rule = oss2.models.CorsRule(
    allowed_origins=origins,
    allowed_methods=["GET", "PUT", "HEAD", "POST", "DELETE"],
    allowed_headers=["*"],
    expose_headers=["ETag"],
    max_age_seconds=600,
)
bucket.put_bucket_cors(oss2.models.BucketCors([rule]))
print("CORS configured")
PY
  then
    OSS_OK=1
  else
    say "warning: Bucket/CORS setup failed or timed out. The credential JSON is still printed below; configure the bucket and CORS manually if needed."
  fi
fi

# Detach the temporary managed policy before showing the credentials.
if [ "$ADDED_OSS_FULL" -eq 1 ]; then
  if aliyun ram DetachPolicyFromUser --PolicyName AliyunOSSFullAccess --PolicyType System --UserName "$RAM_USER" >/dev/null 2>&1; then
    ADDED_OSS_FULL=0
  else
    DETACH_OK=0
    say "warning: could not detach temporary AliyunOSSFullAccess from $RAM_USER; detach it in RAM console."
  fi
fi

# Final output is the ONLY place the secret is printed.
printf '\n===== DSH OSS MOBILE CREDENTIAL JSON =====\n'
python3 - "$AK_ID" "$AK_SECRET" "$ROLE_ARN" "$BUCKET" "$ENDPOINT" "$REGION" "$PREFIX" "$PC_NAME" <<'PY'
import json, sys
ak, sk, role, bucket, endpoint, region, prefix, pc_name = sys.argv[1:9]
data = {
    "accessKeyId": ak,
    "accessKeySecret": sk,
    "roleArn": role,
    "bucket": bucket,
    "endpoint": endpoint,
    "region": region,
    "prefix": prefix,
}
if pc_name:
    data["pcName"] = pc_name
print(json.dumps(data, ensure_ascii=False, indent=2))
PY
printf '===== END DSH OSS MOBILE CREDENTIAL JSON =====\n'
printf '\nProfile: %s (RAM user %s, prefix %s).\n' "${PC_NAME:-legacy-shared}" "$RAM_USER" "$PREFIX"
printf 'Copy the JSON above into DSH Settings -> OSS 手机桥 -> 一键凭证 JSON, then save.\n'
printf 'Use a separate JSON for each computer; do not copy one computer state to another.\n'
printf 'Do not share this JSON: it contains AccessKeySecret.\n'
if [ "$ALLOWED_IP_DISPLAY" != "none" ]; then
  printf '\nThis profile'\''s sts:AssumeRole is restricted to: %s\n' "$ALLOWED_IP_DISPLAY"
  printf 'Optional console-only permanent-AccessKey network restriction:\n'
  printf '  RAM console -> Identity Management -> Users -> %s -> Authentication -> AccessKeys -> %s -> Network access restriction\n' "$RAM_USER" "$AK_ID"
  printf '  Allow public IP/CIDR: %s; enable and submit.\n' "$ALLOWED_IP_DISPLAY"
else
  printf '\nOptional hardening: configure AccessKey network restriction in RAM console (Users -> %s -> Authentication -> AccessKeys -> %s).\n' "$RAM_USER" "$AK_ID"
fi

if [ "$OSS_OK" -ne 1 ] || [ "$DETACH_OK" -ne 1 ]; then
  exit 1
fi
