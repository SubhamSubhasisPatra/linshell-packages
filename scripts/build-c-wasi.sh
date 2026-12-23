#!/usr/bin/env bash
set -euo pipefail

# Build C/C++ tools to native wasm32-wasip1 using wasi-sdk.
# Usage: build-c-wasi.sh <tool> <wasi_sdk_dir> <out_wasm>
TOOL="${1:?tool required}"
WASI_SDK="${2:?wasi_sdk_dir required}"
OUT_WASM="${3:?out_wasm required}"

CC="${WASI_SDK}/bin/clang"
SYSROOT="${WASI_SDK}/share/wasi-sysroot"
COMMON_CFLAGS="--sysroot=${SYSROOT} -O3 -msimd128 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN"
COMMON_LDFLAGS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-mman -Wl,--strip-all"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$(dirname "$OUT_WASM")"

# Minimal POSIX stubs for symbols absent in WASI preview1
cat > "$WORK/wasi_stubs.c" <<'EOF'
#include <errno.h>
#include <sys/types.h>
#include <sys/stat.h>
pid_t getpid(void) { return 1; }
uid_t geteuid(void) { return 0; }
uid_t getuid(void) { return 0; }
int system(const char *cmd) { (void)cmd; errno = ENOSYS; return -1; }
int chmod(const char *path, mode_t mode) { (void)path; (void)mode; return 0; }
int fchmod(int fd, mode_t mode) { (void)fd; (void)mode; return 0; }
int fchown(int fd, uid_t owner, gid_t group) { (void)fd; (void)owner; (void)group; return 0; }
int utimes(const char *path, const void *times) { (void)path; (void)times; return 0; }
int umask(int mask) { (void)mask; return 022; }
EOF

case "$TOOL" in
  sqlite3)
    # SQLite 3.49.1 amalgamation + CLI shell
    cd "$WORK"
    curl -fsSL https://www.sqlite.org/2025/sqlite-amalgamation-3490100.zip -o sqlite.zip
    unzip -q sqlite.zip
    cd sqlite-amalgamation-3490100
    "$CC" $COMMON_CFLAGS \
      -DSQLITE_OS_UNIX=1 \
      -DSQLITE_THREADSAFE=0 \
      -DSQLITE_OMIT_LOAD_EXTENSION=1 \
      -DSQLITE_OMIT_WAL=1 \
      -DSQLITE_TEMP_STORE=2 \
      -DSQLITE_ENABLE_FTS5 \
      -DSQLITE_ENABLE_JSON1 \
      -DSQLITE_ENABLE_RTREE \
      -DSQLITE_HAVE_ISNAN=1 \
      -DSQLITE_DQS=0 \
      -DHAVE_UTIME=0 \
      -Wno-unused-function -Wno-deprecated-declarations \
      shell.c sqlite3.c "$WORK/wasi_stubs.c" \
      -o "$OUT_WASM" $COMMON_LDFLAGS -lm
    ;;

  lua)
    # Lua 5.4.7 full interpreter
    cd "$WORK"
    curl -fsSL https://www.lua.org/ftp/lua-5.4.7.tar.gz -o lua.tar.gz
    tar xzf lua.tar.gz
    cd lua-5.4.7/src
    SRCS=$(ls *.c | grep -v '^luac\.c$')
    "$CC" $COMMON_CFLAGS \
      -DLUA_USE_C89 \
      -DLUA_TMPNAMBUFSIZE=32 \
      '-Dlua_tmpnam(b,e)={(void)(b);(e)=1;}' \
      -Wno-deprecated-declarations \
      $SRCS "$WORK/wasi_stubs.c" \
      -o "$OUT_WASM" $COMMON_LDFLAGS -lm
    ;;

  qjs)
    # QuickJS-NG (modern ES2023 engine, native WASI support)
    cd "$WORK"
    git clone --depth 1 --branch v0.9.0 https://github.com/quickjs-ng/quickjs.git
    cd quickjs
    cmake -B build \
      -DCMAKE_TOOLCHAIN_FILE="${WASI_SDK}/share/cmake/wasi-sdk.cmake" \
      -DWASI_SDK_PREFIX="${WASI_SDK}" \
      -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_C_FLAGS="-O3 -msimd128 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS" \
      -DCMAKE_EXE_LINKER_FLAGS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -Wl,--strip-all" \
      -DQJS_BUILD_CLI=ON \
      -DQJS_BUILD_EXAMPLES=OFF
    cmake --build build --target qjs_exe -j"$(nproc)"
    QJS_BIN="$(find build -type f \( -name 'qjs' -o -name 'qjs.wasm' \) | head -n 1)"
    cp "$QJS_BIN" "$OUT_WASM"
    ;;

  bc)
    # Gavin Howard's bc (fast POSIX bc + dc calculator, pure C99)
    cd "$WORK"
    curl -fsSL https://github.com/gavinhoward/bc/releases/download/7.0.2/bc-7.0.2.tar.xz -o bc.tar.xz
    tar xJf bc.tar.xz
    cd bc-7.0.2
    CC="$CC" \
      CFLAGS="$COMMON_CFLAGS -DBC_ENABLE_HISTORY=0 -DBC_ENABLE_NLS=0 -DBC_ENABLE_EDITLINE=0 -DBC_ENABLE_READLINE=0" \
      LDFLAGS="$COMMON_LDFLAGS" \
      ./configure.sh --opt=3 --disable-history --disable-nls --disable-man-pages --disable-generated-tests --disable-problematic-tests --disable-strip
    make -j"$(nproc)"
    cp bin/bc "$OUT_WASM"
    ;;

  xxd)
    # Standalone xxd hex dump & reverse tool from vim
    cd "$WORK"
    curl -fsSL https://raw.githubusercontent.com/vim/vim/master/src/xxd/xxd.c -o xxd.c
    "$CC" $COMMON_CFLAGS -DUNIX xxd.c -o "$OUT_WASM" $COMMON_LDFLAGS
    ;;

  *)
    echo "Unknown C WASI tool: $TOOL" >&2
    exit 1
    ;;
esac

ls -lh "$OUT_WASM"
