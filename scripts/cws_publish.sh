#!/usr/bin/env bash
# Upload a store zip to the Chrome Web Store and submit it for review.
#
# Env: CLIENT_ID, CLIENT_SECRET, REFRESH_TOKEN (OAuth2 from the CWS API setup),
#      PUBLISHER_ID, EXT_ID (both from the Developer Dashboard).
# Usage: cws_publish.sh treetab-store-<version>.zip
#
# The API cannot CREATE an item: the first upload happens in the Developer
# Dashboard; after that item was published once, this script ships updates.
# v2 API: upload accepts the zip as the request body; IN_PROGRESS -> poll status.
set -euo pipefail
ZIP="${1:?usage: cws_publish.sh <store.zip>}"
: "${CLIENT_ID:?}" "${CLIENT_SECRET:?}" "${REFRESH_TOKEN:?}" "${PUBLISHER_ID:?}" "${EXT_ID:?}"
API="https://chromewebstore.googleapis.com/v2/publishers/$PUBLISHER_ID/items"

field() { # "name" < json -> first string value (keeps this file quote-calculator-free)
  grep -o "\"$1\" *: *\"[^\"]*\"" | head -1 | sed "s/.*: *\"//; s/\"$//"
}

AT=$(curl -s https://oauth2.googleapis.com/token \
  -d "client_id=$CLIENT_ID" -d "client_secret=$CLIENT_SECRET" \
  -d "grant_type=refresh_token" -d "refresh_token=$REFRESH_TOKEN" | field access_token)
[ -n "$AT" ] || { echo "token refresh failed (check creds; 2FA must be ON on the Google account)" >&2; exit 1; }
HDR="Authorization: Bearer $AT"

echo "uploading $ZIP ..."
RESP=$(curl -s -X PUT -H "$HDR" \
  -H "Content-Type: application/zip" \
  --data-binary "@$ZIP" "$API/$EXT_ID:upload")
STATE=$(echo "$RESP" | field uploadState)
echo "uploadState: $STATE"
for _ in $(seq 1 30); do
  [ "$STATE" = "IN_PROGRESS" ] || break
  sleep 5
  RESP=$(curl -s -H "$HDR" "$API/$EXT_ID:fetchStatus")
  STATE=$(echo "$RESP" | field uploadState)
  echo "uploadState: $STATE"
done
case "$STATE" in
  SUCCESS) ;;
  *) echo "upload did not succeed: $RESP" >&2; exit 1 ;;
esac

echo "publishing (submits for review)..."
PUB=$(curl -s -X POST -H "$HDR" "$API/$EXT_ID:publish")
echo "$PUB"
# an "item is not published via developer dashboard" error => do the first publish manually once
echo "$PUB" | grep -qi '"error"' && exit 1
echo "submitted to the review queue"
