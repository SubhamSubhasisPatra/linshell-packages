#!/usr/bin/env bash
set -euo pipefail

# Build C/C++ tools to native wasm32-wasip1 using wasi-sdk.
# Usage: build-c-wasi.sh <tool> <wasi_sdk_dir> <out_wasm>
TOOL="${1:?tool required}"
WASI_SDK="${2:?wasi_sdk_dir required}"
OUT_WASM="${3:?out_wasm required}"

CC="${WASI_SDK}/bin/clang"
CXX="${WASI_SDK}/bin/clang++"
AR="${WASI_SDK}/bin/llvm-ar"
SYSROOT="${WASI_SDK}/share/wasi-sysroot"
COMMON_CFLAGS="--sysroot=${SYSROOT} -O3 -msimd128 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN"
COMMON_LDFLAGS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-mman -Wl,--strip-all"
SJLJ_FLAGS="-mllvm -wasm-enable-sjlj"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$(dirname "$OUT_WASM")"

# Weak POSIX stubs so symbols absent in WASI preview1 link cleanly without conflicting with libc.a
cat > "$WORK/wasi_stubs.c" <<'EOF'
#include <errno.h>
#include <sys/types.h>
#include <sys/stat.h>
__attribute__((weak)) pid_t getpid(void) { return 1; }
__attribute__((weak)) uid_t geteuid(void) { return 0; }
__attribute__((weak)) uid_t getuid(void) { return 0; }
__attribute__((weak)) gid_t getgid(void) { return 0; }
__attribute__((weak)) gid_t getegid(void) { return 0; }
__attribute__((weak)) int system(const char *cmd) { (void)cmd; errno = ENOSYS; return -1; }
__attribute__((weak)) int chmod(const char *path, mode_t mode) { (void)path; (void)mode; return 0; }
__attribute__((weak)) int fchmod(int fd, mode_t mode) { (void)fd; (void)mode; return 0; }
__attribute__((weak)) int chown(const char *path, uid_t o, gid_t g) { (void)path; (void)o; (void)g; return 0; }
__attribute__((weak)) int fchown(int fd, uid_t owner, gid_t group) { (void)fd; (void)owner; (void)group; return 0; }
__attribute__((weak)) int utimes(const char *path, const void *times) { (void)path; (void)times; return 0; }
__attribute__((weak)) mode_t umask(mode_t mask) { (void)mask; return 022; }
EOF

case "$TOOL" in
  sqlite3)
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
    cd "$WORK"
    curl -fsSL https://www.lua.org/ftp/lua-5.4.7.tar.gz -o lua.tar.gz
    tar xzf lua.tar.gz
    cd lua-5.4.7/src
    SRCS=$(ls *.c | grep -v '^luac\.c$')
    "$CC" $COMMON_CFLAGS $SJLJ_FLAGS \
      -DLUA_USE_C89 \
      -DLUA_TMPNAMBUFSIZE=32 \
      '-Dlua_tmpnam(b,e)={(void)(b);(e)=1;}' \
      -Wno-deprecated-declarations \
      $SRCS "$WORK/wasi_stubs.c" \
      -o "$OUT_WASM" $COMMON_LDFLAGS -lm
    ;;

  qjs)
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
    cd "$WORK"
    curl -fsSL https://github.com/gavinhoward/bc/releases/download/7.0.2/bc-7.0.2.tar.xz -o bc.tar.xz
    tar xJf bc.tar.xz
    cd bc-7.0.2
    HOSTCC=gcc CC="$CC" \
      CFLAGS="$COMMON_CFLAGS $SJLJ_FLAGS -DBC_ENABLE_HISTORY=0 -DBC_ENABLE_NLS=0 -DBC_ENABLE_EDITLINE=0 -DBC_ENABLE_READLINE=0" \
      LDFLAGS="$COMMON_LDFLAGS" \
      ./configure.sh --opt=3 --disable-history --disable-nls --disable-man-pages --disable-generated-tests --disable-problematic-tests --disable-strip
    make -j"$(nproc)"
    cp bin/bc "$OUT_WASM"
    ;;

  xxd)
    cd "$WORK"
    curl -fsSL https://raw.githubusercontent.com/vim/vim/master/src/xxd/xxd.c -o xxd.c
    "$CC" $COMMON_CFLAGS -DUNIX xxd.c -o "$OUT_WASM" $COMMON_LDFLAGS
    ;;

  brotli)
    cd "$WORK"
    git clone --depth 1 --branch v1.1.0 https://github.com/google/brotli.git
    cd brotli
    cmake -B build \
      -DCMAKE_TOOLCHAIN_FILE="${WASI_SDK}/share/cmake/wasi-sdk.cmake" \
      -DWASI_SDK_PREFIX="${WASI_SDK}" \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DBROTLI_DISABLE_TESTS=ON \
      -DCMAKE_C_FLAGS="-O3 -msimd128 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS" \
      -DCMAKE_EXE_LINKER_FLAGS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -Wl,--strip-all"
    cmake --build build --target brotli -j"$(nproc)"
    cp build/brotli "$OUT_WASM"
    ;;

  lz4)
    cd "$WORK"
    git clone --depth 1 --branch v1.10.0 https://github.com/lz4/lz4.git
    cd lz4
    "$CC" $COMMON_CFLAGS -Ilib -Iprograms \
      -DLZ4_DISABLE_DEPRECATE_WARNINGS \
      lib/lz4.c lib/lz4hc.c lib/lz4frame.c lib/xxhash.c \
      programs/lz4cli.c programs/lz4io.c programs/bench.c programs/datagen.c programs/lorem.c programs/timefn.c programs/util.c programs/threadpool.c \
      "$WORK/wasi_stubs.c" \
      -o "$OUT_WASM" $COMMON_LDFLAGS
    ;;

  bzip2)
    cd "$WORK"
    curl -fsSL https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz -o bzip2.tar.gz
    tar xzf bzip2.tar.gz
    cd bzip2-1.0.8
    "$CC" $COMMON_CFLAGS \
      blocksort.c huffman.c crctable.c randtable.c compress.c decompress.c bzlib.c bzip2.c \
      "$WORK/wasi_stubs.c" \
      -o "$OUT_WASM" $COMMON_LDFLAGS
    ;;

  cmark)
    cd "$WORK"
    git clone --depth 1 --branch 0.31.1 https://github.com/commonmark/cmark.git
    cd cmark
    cmake -B build \
      -DCMAKE_TOOLCHAIN_FILE="${WASI_SDK}/share/cmake/wasi-sdk.cmake" \
      -DWASI_SDK_PREFIX="${WASI_SDK}" \
      -DCMAKE_BUILD_TYPE=Release \
      -DCMARK_TESTS=OFF \
      -DCMARK_SHARED=OFF \
      -DCMAKE_C_FLAGS="-O3 -msimd128" \
      -DCMAKE_EXE_LINKER_FLAGS="-Wl,--strip-all"
    cmake --build build --target cmark_exe -j"$(nproc)"
    CMARK_BIN="$(find build -type f -name 'cmark' | head -n 1)"
    cp "$CMARK_BIN" "$OUT_WASM"
    ;;

  llama-cli)
    cd "$WORK"
    git clone --depth 1 https://github.com/ggml-org/llama.cpp.git
    cd llama.cpp
    cmake -B build \
      -DCMAKE_TOOLCHAIN_FILE="${WASI_SDK}/share/cmake/wasi-sdk.cmake" \
      -DWASI_SDK_PREFIX="${WASI_SDK}" \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DGGML_NATIVE=OFF \
      -DGGML_OPENMP=OFF \
      -DGGML_LLAMAFILE=OFF \
      -DLLAMA_CURL=OFF \
      -DLLAMA_BUILD_TESTS=OFF \
      -DLLAMA_BUILD_SERVER=OFF \
      -DLLAMA_BUILD_EXAMPLES=OFF \
      -DLLAMA_BUILD_TOOLS=ON \
      -DCMAKE_C_FLAGS="-O3 -msimd128 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN" \
      -DCMAKE_CXX_FLAGS="-O3 -msimd128 -fno-exceptions -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN" \
      -DCMAKE_EXE_LINKER_FLAGS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-mman -Wl,--strip-all"
    cmake --build build --target llama-cli -j"$(nproc)"
    cp build/bin/llama-cli "$OUT_WASM"
    ;;

  *)
    echo "Unknown C WASI tool: $TOOL" >&2
    exit 1
    ;;
esac

ls -lh "$OUT_WASM"
