#!/usr/bin/env bash
# Operator-only import of the five existing sticker categories. No embedded key.
# Explicit opt-in is required: all selected original images become accessible
# to anyone with their unlisted pack link.
set +x
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "${1:-}" != "--confirm-rights" || $# -ne 1 ]]; then
  echo 'Usage: bash cloudflare/sync-tgs-to-r2.sh --confirm-rights'
  echo 'Only run this if all five packs may be redistributed via unlisted links.'
  exit 2
fi
folders=(--folder TGS1 --folder TGS2 --folder TGS3 --folder TGS4 --folder TGS5)
license='Publisher confirms permission to redistribute this pack via an unlisted link.'
# Check filenames and limits before performing any Cloudflare mutation.
node "$here/publish-local-packs.mjs" --dry-run "${folders[@]}"

# A previously enrolled management device can resume without another rotation.
# If no device is present, rotate the exposed admin invitation key to a fresh,
# high-entropy secret and hold its value in this shell only.
if node -e 'const fs=require("node:fs");try{const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.exit(/^[a-f0-9]{64}$/.test(d.deviceToken)?0:1);}catch(e){process.exit(1)}' "$here/.local-pack-publish.json"; then
  echo '已有管理裝置憑證，直接續傳。'
  node "$here/publish-local-packs.mjs" --publish "${folders[@]}" --license "$license" --confirm-rights
else
  echo '正在產生新管理金鑰並更新 Cloudflare Secret（取代舊金鑰）…'
  trap 'unset PUBLISH_KEY' EXIT
  PUBLISH_KEY="$(openssl rand -hex 32)"
  printf '%s\n' "$PUBLISH_KEY" | (cd "$here" && npx --no-install wrangler secret put PUBLISH_KEY)
  PUBLISH_KEY="$PUBLISH_KEY" node "$here/publish-local-packs.mjs" --publish "${folders[@]}" --license "$license" --confirm-rights
fi
echo '五組貼圖的發布紀錄：'
node "$here/publish-local-packs.mjs" --list
