#!/usr/bin/env bash
set -euo pipefail

# Fetch official upstream WASI WebAssembly releases for languages that already ship official WASI builds.
# Usage: fetch-official-wasm.sh <tool> <out_wasm>
TOOL="${1:?tool required}"
OUT_WASM="${2:?out_wasm required}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$(dirname "$OUT_WASM")"

case "$TOOL" in
  ruby)
    # Official ruby.wasm 3.3 WASI binary
    cd "$WORK"
    curl -fsSL "https://github.com/ruby/ruby.wasm/releases/download/2.7.1/ruby-3.3-wasm32-unknown-wasip1-full.tar.gz" -o ruby.tar.gz
    tar xzf ruby.tar.gz
    WASM_PATH="$(find . -type f -path '*/bin/ruby' | head -n 1)"
    if [[ -z "$WASM_PATH" ]]; then
      find . -maxdepth 4 -type f
      exit 1
    fi
    cp "$WASM_PATH" "$OUT_WASM"
    ;;

  php)
    # Official VMware Labs WebAssembly Language Runtimes PHP WASI CLI (resolve latest release asset dynamically)
    cd "$WORK"
    PHP_URL="$(curl -fsSL "https://api.github.com/repos/vmware-labs/webassembly-language-runtimes/releases?per_page=30" \
      | python3 -c '
import json, sys
for rel in json.load(sys.stdin):
    for a in rel.get("assets", []):
        n = a["name"]
        if n.startswith("php-cgi-") and n.endswith(".wasm") and "slim" not in n:
            print(a["browser_download_url"])
            sys.exit(0)
for rel in json.load(sys.stdin):
    pass
sys.exit(1)
')"
    echo "Downloading PHP WASI from: $PHP_URL"
    curl -fsSL "$PHP_URL" -o "$OUT_WASM"
    ;;

  python-wasi)
    cd "$WORK"
    PY_URL="$(curl -fsSL "https://api.github.com/repos/vmware-labs/webassembly-language-runtimes/releases?per_page=30" \
      | python3 -c 'import json,sys; print(next(a["browser_download_url"] for r in json.load(sys.stdin) for a in r.get("assets",[]) if a["name"].startswith("python-3.12") and a["name"].endswith(".wasm")))')"
    echo "Downloading Python WASI from: $PY_URL"
    curl -fsSL "$PY_URL" -o "$OUT_WASM"
    ;;

  *)
    echo "Unknown official WASI tool: $TOOL" >&2
    exit 1
    ;;
esac

ls -lh "$OUT_WASM"
