#!/usr/bin/env bash
# Packs a built site and its icon as CAR files, with a record of every block, ready to be stored on Bulletin.
#
# Usage:   pack.sh SITE_DIR ICON DOMAIN OUT_DIR
# Needs:   `ipfs` (Kubo) and jq on PATH.
# Output:  OUT_DIR/app.car, OUT_DIR/icon.car and, last, OUT_DIR/build.json: the CIDs the names are to carry, each
#          CAR's sha256 and every block's CID, size and sha256. The same input and Kubo version give the same CIDs.
# Example: pack.sh dist/polkadot brand/icon.png publishing.dot out
set -euo pipefail
[ $# = 4 ] || { sed -n '2,8p' "$0" >&2; exit 2; }
site=$1 icon=$2 domain=$3 out=$4
MAX_BLOCK=2097152 # Bulletin's MaxTransactionSize
[ -s "$site/index.html" ] || { echo "no index.html in $site" >&2; exit 1; }
empty=$(find "$site" "$icon" -type f -empty)
[ -z "$empty" ] || { echo "Bulletin can't store empty files: $empty" >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export IPFS_PATH="$work/repo"
ipfs init --empty-repo --profile=test > /dev/null
mkdir -p "$out"
rm -f "$out/build.json"

# The settings that shape a CID are explicit, not left to Kubo's defaults.
add=(ipfs --offline add --quieter --pin=false --cid-version=1 --raw-leaves --chunker=size-262144 --hash=sha2-256)
app=$("${add[@]}" --recursive --hidden "$site")
icon_cid=$("${add[@]}" "$icon")
for cid in "$app" "$icon_cid"; do
  [[ "$cid" =~ ^baf[a-z2-7]{50,}$ ]] || { echo "not a CIDv1: $cid" >&2; exit 1; }
done
ipfs --offline dag export --progress=false "$app" > "$out/app.car"
ipfs --offline dag export --progress=false "$icon_cid" > "$out/icon.car"

for root in "$app" "$icon_cid"; do
  echo "$root"
  ipfs --offline refs --recursive --unique "$root"
done | sort -u > "$work/cids"
while read -r cid; do
  ipfs --offline block get "$cid" > "$work/block"
  size=$(stat -c %s "$work/block")
  sha256=$(sha256sum "$work/block")
  [ "$size" -le "$MAX_BLOCK" ] || { echo "block $cid has $size bytes, more than Bulletin stores" >&2; exit 1; }
  jq -nc --arg cid "$cid" --argjson size "$size" --arg sha256 "${sha256%% *}" \
    '{cid: $cid, size: $size, sha256: $sha256}'
done < "$work/cids" > "$work/objects.jsonl"

kubo=$(ipfs version --number)
app_car=$(sha256sum "$out/app.car")
icon_car=$(sha256sum "$out/icon.car")
jq -n --arg domain "$domain" --arg commit "${GITHUB_SHA:-}" --arg run "${GITHUB_RUN_ID:-}" \
  --arg app "$app" --arg icon "$icon_cid" --arg kubo "$kubo" \
  --arg app_car "${app_car%% *}" --arg icon_car "${icon_car%% *}" \
  --slurpfile objects "$work/objects.jsonl" \
  '{
    app: "publishing", environment: "production", domain: $domain, commit: $commit, run: $run, kubo: $kubo,
    records: [
      {name: $domain, record: "contenthash", cid: $app},
      {name: $domain, record: "text:manifest", cid: $icon},
      {name: ("app." + $domain), record: "contenthash", cid: $app}
    ],
    sha256: {"app.car": $app_car, "icon.car": $icon_car},
    objects: $objects
  }' > "$work/build.json"
mv "$work/build.json" "$out/build.json"
