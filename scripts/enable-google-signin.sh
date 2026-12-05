#!/usr/bin/env bash
#
# Turn Google sign-in on, in one command.
#
# WHY THIS EXISTS AS A SCRIPT
# ---------------------------
# Setting the two secrets is easy; remembering the three things that make the difference between a
# working login and a silent loop is not, and each of them was a real failure while this was built:
#
#   1. Changing a secret does NOTHING until the app is re-deployed — the CLI says so, quietly, and
#      it is the step everyone skips. So this always re-deploys.
#   2. `env:` in `app.yaml` SHADOWS a secret of the same name (measured). If someone adds
#      `GOOGLE_CLIENT_ID` under `env:` to "fix" it, the secret is ignored and the literal wins.
#      This checks for that and refuses, rather than deploying something that looks right.
#   3. The value may contain characters the shell mangles, and it ends up in `process.env`, so the
#      whole thing is verified afterwards by asking the running service — never by trusting that
#      the command "worked".
#
# Usage:
#   ./scripts/enable-google-signin.sh <client-id> <client-secret>
#   GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… ./scripts/enable-google-signin.sh
#
# The redirect URI to register on the Google client is printed below and must match exactly.

set -euo pipefail

APP="${LARPABLE_AUTH_APP:-larpable/larpable-auth}"
AUTH_URL="${LARPABLE_AUTH_URL:-https://larpable-auth-larpable.wasmer.app}"
REDIRECT_URI="${AUTH_URL}/auth/google/callback"

CLIENT_ID="${1:-${GOOGLE_CLIENT_ID:-}}"
CLIENT_SECRET="${2:-${GOOGLE_CLIENT_SECRET:-}}"

if [[ -z "$CLIENT_ID" || -z "$CLIENT_SECRET" ]]; then
  cat <<EOF
Usage: $0 <client-id> <client-secret>

Get them from Google Cloud Console → APIs & Services → Credentials →
Create credentials → OAuth client ID → Web application, with this exact
authorised redirect URI:

    ${REDIRECT_URI}

(A trailing slash, http://, or a different host makes the exchange fail with
"redirect_uri_mismatch" after the user has already consented — the worst place to find out.)
EOF
  exit 2
fi

# A Google web client id ends in `.apps.googleusercontent.com`. Checking shape catches the common
# mistake of pasting the secret into the id field, or the project *number*, which looks plausible
# and produces "invalid_client" only after someone has signed in.
if [[ "$CLIENT_ID" != *.apps.googleusercontent.com ]]; then
  echo "warning: '$CLIENT_ID' does not look like a Google web client id" >&2
  echo "         (expected something ending in .apps.googleusercontent.com)" >&2
fi
if [[ "$CLIENT_ID" == GOCSPX-* ]]; then
  echo "error: that is a client SECRET, not a client id. Swap the two arguments." >&2
  exit 1
fi

cd "$(dirname "$0")/.."

# Fact 2 above, checked before it can bite.
if grep -qE '^[[:space:]]+GOOGLE_CLIENT_(ID|SECRET):' services/auth/app.yaml; then
  echo "error: services/auth/app.yaml lists GOOGLE_CLIENT_* under \`env:\`, which SHADOWS the secret." >&2
  echo "       Remove those lines: secrets are injected automatically and the literal would win." >&2
  exit 1
fi

echo "→ setting the two secrets on ${APP}"
wasmer app secret create GOOGLE_CLIENT_ID "$CLIENT_ID" >/dev/null
wasmer app secret create GOOGLE_CLIENT_SECRET "$CLIENT_SECRET" >/dev/null

# Fact 1 above: a secret is inert until the next deployment.
echo "→ re-deploying (secrets only reach the process on a new deployment)"
(
  cd services/auth
  wasmer deploy --owner "${APP%%/*}" --app-name "${APP##*/}" --non-interactive --build-remote
) >/dev/null

# Fact 3 above: ask the running service, not the CLI.
echo "→ verifying what the service actually reports"
PROVIDERS="$(curl -fsS -m 30 "${AUTH_URL}/auth/providers")"
HEALTH="$(curl -fsS -m 30 "${AUTH_URL}/health")"
echo "   /auth/providers: ${PROVIDERS}"
echo "   /health:         ${HEALTH}"

if [[ "$PROVIDERS" != *'"id":"google","label":"Google","available":true'* ]]; then
  echo "error: Google is still reported unavailable. The secrets did not reach the process." >&2
  exit 1
fi

echo
echo "✓ Google sign-in is live. Open ${AUTH_URL%/}/auth/google/start (via the app's Login button)"
echo "  and sign in. If Google answers redirect_uri_mismatch, the client's authorised redirect URI"
echo "  is not exactly: ${REDIRECT_URI}"
