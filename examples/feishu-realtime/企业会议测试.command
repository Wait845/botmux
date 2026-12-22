#!/bin/zsh
cd "${0:A:h}" || exit 1
if ! command -v node >/dev/null; then
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
  for candidate in "$HOME"/.nvm/versions/node/v*/bin/node(NOn); do
    if "$candidate" -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)'; then
      export PATH="${candidate:h}:$PATH"
      break
    fi
  done
fi
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; then
  echo '需要安装 Node.js 22 或更高版本。'
  exit 1
fi
if [[ -f enterprise-cli.mjs ]]; then
  exec node --import tsx enterprise-cli.mjs "$@"
fi
exec node enterprise-runner.mjs "$@"
