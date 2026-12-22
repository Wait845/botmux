#!/bin/sh
set -eu
cd "$(dirname "$0")"
../../node_modules/.bin/esbuild enterprise-cli.mjs --bundle --platform=node --target=node22 --format=esm \
  --banner:js="import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" --outfile=enterprise-runner.mjs
node --check enterprise-runner.mjs
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
python3 - "$stage/Feishu-Meeting.zip" <<'PY'
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for filename in ['enterprise-runner.mjs', '企业会议测试.command', 'README.md']:
        archive.write(filename)
    archive.write('../../node_modules/ws/LICENSE', 'ws-LICENSE.txt')
    archive.write('../../LICENSE', 'Botmux-LICENSE.txt')
PY
mv "$stage/Feishu-Meeting.zip" ./Feishu-Meeting.zip
