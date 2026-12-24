#!/usr/bin/env bash
set -euo pipefail
# Build an unmodified Rust GUI application (winit / wgpu / softbuffer: egui, iced, Bevy, Slint ...) as a Byson program.
# Usage: SRC_REPO= SRC_REF=<commit> [SRC_DIR=.] [SRC_ARGS=] build-byson-gui.sh <gui layer folder> <out_wasm>
#
# The GUI layer is not public. This repository's logs are, so rustc's source excerpts are left out of them,
# and nothing of the layer may go into an Actions cache or artifact.
LAYER="$(cd "${1:?folder of the GUI layer}" && pwd)"
OUT="${2:?out_wasm}"
RUST=1.100.1
TARGET=wasm32-wasip1-threads
SYSROOT_URL=https://github.com/SubhamSubhasisPatra/weblinux-packs/releases/download/lpkg-v1/llvm-sysroot-1.0.0.tar.gz
SYSROOT_SHA=f2bd80f5de4b3729e92f1deaa877b52c01aa1b3047a106850e3796e8f370a5b8

W="$(mktemp -d)"
mkdir -p "$W/src" "$W/sys"
curl -fsSL "$SYSROOT_URL" -o "$W/sys.tar.gz"
echo "$SYSROOT_SHA  $W/sys.tar.gz" | sha256sum -c -
tar xzOf "$W/sys.tar.gz" llvm-sysroot.tar.gz | tar xzf - -C "$W/sys"
rustup toolchain install "$RUST" --profile minimal --component rust-src --target "$TARGET" >/dev/null 2>&1

if [ "$SRC_REPO" = layer ]; then  # the layer's own test programs
  cp -R "$LAYER/." "$W/src/"
else
  format=sha1; [ "${#SRC_REF}" != 64 ] || format=sha256
  git -C "$W/src" init -q --object-format="$format"
  git -C "$W/src" fetch -q --depth 1 "$SRC_REPO" "$SRC_REF"
  git -C "$W/src" checkout -q FETCH_HEAD
  git -C "$W/src" submodule update -q --init --recursive --depth 1
  # some generate a part of their sources, or expect another repository next to their own
  if [ -x "$W/src/scripts/vendor-gpui.sh" ]; then (cd "$W/src" && scripts/vendor-gpui.sh >/dev/null); fi
  if [ "${SRC_REPO##*/}" = plonk ]; then git clone -q --depth 1 https://github.com/ppmpreetham/pharynx "$W/pharynx"; fi
fi

# RUSTFLAGS would replace the flags the layer sets itself, so these are added to them.
unset RUSTFLAGS
export BYSON_TOOLCHAIN="+$RUST" BYSON_GUI_TARGET="$TARGET" BYSON_GUI_CACHE="$W/cache" CARGO_TARGET_DIR="$W/target"
export BYSON_SYSROOT="$W/sys/usr/share/wasi-sysroot"
flags="target.$TARGET.rustflags=[\"-Ctarget-feature=+simd128\",\"-Cstrip=symbols\"]"
start=$SECONDS
rc=0
if [ "${SRC_ARGS:-}" = SURVEY ]; then  # only check, and say for every library what is wrong with it
  BYSON_SURVEY=1 python3 "$LAYER/byson-gui.py" build "$W/src/${SRC_DIR:-.}" -- --config "$flags" >/dev/null 2>"$W/log" || rc=$?
  grep -E '^SURVEY |^error: failed to run custom build|^byson-gui: |^error: (failed to|no matching|package|could not find|failed)' "$W/log" | sed "s#$W/##g" | cut -c1-60000 || true
  grep -A40 'failed to run custom build' "$W/log" | grep -vE '^\s*(cargo:|Compiling|Checking|[0-9]+ \|)' | grep -iE 'error|panicked|not found|unsupported|No such' | sed "s#$W/##g" | sort -u | cut -c1-240 | head -25 | sed 's/^/BUILD /' || true
  echo "surveyed in $((SECONDS - start)) s, exit code $rc"
  exit 1
fi
# shellcheck disable=SC2086  # SRC_ARGS is a list of words
python3 "$LAYER/byson-gui.py" build "$W/src/${SRC_DIR:-.}" -- --release --config "$flags" ${SRC_ARGS:-} >"$W/built" 2>"$W/log" || rc=$?
# Errors with the names and lines of files, nothing of their text: no excerpts, no suggested edits, no warnings, nothing
# from a file of the layer.
awk '/^(warning|error|note|help)(\[|:)/ {skip = /^warning/} /^$/ {skip = 0} !skip' "$W/log" |
  grep -vE '^\s*([0-9]+|\.\.\.)?\s*[|=]|^\s*[0-9]+\s*[-+~](\s|$)|^\s*(:::|-->).*(byson|arboard)|^\s*(Compiling|Downloaded|Downloading|Adding) ' | sed "s#$W/##g" | cut -c1-400 | tail -n 500 || true
echo "crates compiled: $(grep -c '^ *Compiling' "$W/log" || true), seconds: $((SECONDS - start)), exit code: $rc"
[ "$rc" = 0 ] || exit "$rc"
cat "$W/built"
cp "$(tail -n 1 "$W/built")" "$OUT"
ls -lh "$OUT"
