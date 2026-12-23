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
COMMON_CFLAGS="--sysroot=${SYSROOT} -O3 -msimd128 -Wno-implicit-function-declaration -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN"
COMMON_LDFLAGS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-mman -Wl,--strip-all"
SJLJ_FLAGS="-mllvm -wasm-enable-sjlj"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$(dirname "$OUT_WASM")"

# Weak POSIX stubs so symbols absent in WASI preview1 link cleanly without conflicting with libc.a
cat > "$WORK/wasi_stubs.c" <<'EOF'
#include <errno.h>
#include <stdio.h>
#include <sys/types.h>
#include <sys/stat.h>
__attribute__((weak)) pid_t getpid(void) { return 1; }
__attribute__((weak)) uid_t geteuid(void) { return 0; }
__attribute__((weak)) uid_t getuid(void) { return 0; }
__attribute__((weak)) gid_t getgid(void) { return 0; }
__attribute__((weak)) gid_t getegid(void) { return 0; }
__attribute__((weak)) int system(const char *cmd) { (void)cmd; errno = ENOSYS; return -1; }
__attribute__((weak)) FILE *tmpfile(void) { errno = ENOSYS; return NULL; }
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
      -DSQLITE_OS_UNIX=1 -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION=1 \
      -DSQLITE_OMIT_WAL=1 -DSQLITE_TEMP_STORE=2 -DSQLITE_ENABLE_FTS5 \
      -DSQLITE_ENABLE_JSON1 -DSQLITE_ENABLE_RTREE -DSQLITE_HAVE_ISNAN=1 \
      -DSQLITE_DQS=0 -DHAVE_UTIME=0 -Wno-unused-function -Wno-deprecated-declarations \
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
      -DLUA_USE_C89 -DLUA_TMPNAMBUFSIZE=32 \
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
      -DQJS_BUILD_CLI=ON -DQJS_BUILD_EXAMPLES=OFF
    cmake --build build --target qjs_exe -j"$(nproc)"
    cp "$(find build -type f \( -name 'qjs' -o -name 'qjs.wasm' \) | head -n 1)" "$OUT_WASM"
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
      -DCMAKE_C_FLAGS="-O3 -msimd128 -Wno-implicit-function-declaration -Dchown\(a,b,c\)=0 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS" \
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
      programs/*.c "$WORK/wasi_stubs.c" \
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
      -DCMARK_TESTS=OFF -DCMARK_SHARED=OFF \
      -DCMAKE_C_FLAGS="-O3 -msimd128" \
      -DCMAKE_EXE_LINKER_FLAGS="-Wl,--strip-all"
    cmake --build build --target cmark_exe -j"$(nproc)"
    cp "$(find build -type f -name 'cmark' | head -n 1)" "$OUT_WASM"
    ;;

  pkgconf)
    cd "$WORK"
    curl -fsSL https://distfiles.ariadne.space/pkgconf/pkgconf-2.3.0.tar.xz -o pkgconf.tar.xz
    tar xJf pkgconf.tar.xz
    cd pkgconf-2.3.0
    cat > libpkgconf/config.h <<'EOF'
#define PACKAGE "pkgconf"
#define PACKAGE_VERSION "2.3.0"
#define PACKAGE_BUGREPORT "https://github.com/pkgconf/pkgconf/issues"
#define SYSTEM_LIBDIR "/usr/lib:/usr/local/lib"
#define SYSTEM_INCLUDEDIR "/usr/include:/usr/local/include"
#define PKG_DEFAULT_PATH "/usr/lib/pkgconfig:/usr/share/pkgconfig:/usr/local/lib/pkgconfig"
#define HAVE_STRNDUP 1
#define HAVE_STRLCPY 1
#define HAVE_STRLCAT 1
EOF
    "$CC" $COMMON_CFLAGS -I. -Ilibpkgconf -DPKGCONFIG_IS_STATIC \
      libpkgconf/*.c cli/main.c cli/getopt_long.c cli/renderer-msvc.c \
      "$WORK/wasi_stubs.c" \
      -o "$OUT_WASM" $COMMON_LDFLAGS
    ;;

  zopfli)
    cd "$WORK"
    git clone --depth 1 --branch zopfli-1.0.3 https://github.com/google/zopfli.git
    cd zopfli
    "$CC" $COMMON_CFLAGS -Isrc \
      src/zopfli/*.c \
      -o "$OUT_WASM" $COMMON_LDFLAGS -lm
    ;;

  wren)
    cd "$WORK"
    git clone --depth 1 --branch 0.4.0 https://github.com/wren-lang/wren.git
    cd wren
    # Standalone Wren CLI runner wrapping the official Wren VM
    cat > wren_cli.c <<'EOF'
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "wren.h"
static void writeFn(WrenVM* vm, const char* text) { (void)vm; fputs(text, stdout); }
static void errorFn(WrenVM* vm, WrenErrorType type, const char* mod, int line, const char* msg) {
  (void)vm;
  if (type == WREN_ERROR_COMPILE) fprintf(stderr, "[%s line %d] %s\n", mod ? mod : "", line, msg);
  else if (type == WREN_ERROR_RUNTIME) fprintf(stderr, "Runtime error: %s\n", msg);
  else if (type == WREN_ERROR_STACK_TRACE) fprintf(stderr, "  [%s line %d] in %s\n", mod ? mod : "", line, msg);
}
static char* readFile(const char* path) {
  FILE* f = fopen(path, "rb");
  if (!f) { perror(path); return NULL; }
  fseek(f, 0, SEEK_END); long sz = ftell(f); rewind(f);
  char* buf = (char*)malloc((size_t)sz + 1);
  if (buf) { size_t n = fread(buf, 1, (size_t)sz, f); buf[n] = '\0'; }
  fclose(f); return buf;
}
int main(int argc, char** argv) {
  WrenConfiguration cfg; wrenInitConfiguration(&cfg);
  cfg.writeFn = writeFn; cfg.errorFn = errorFn;
  WrenVM* vm = wrenNewVM(&cfg);
  int rc = 0;
  if (argc >= 3 && strcmp(argv[1], "-e") == 0) {
    rc = (wrenInterpret(vm, "main", argv[2]) == WREN_RESULT_SUCCESS) ? 0 : 1;
  } else if (argc >= 2 && strcmp(argv[1], "--version") == 0) {
    puts("wren 0.4.0 (AOT WASI)");
  } else if (argc >= 2) {
    char* src = readFile(argv[1]);
    if (!src) rc = 1;
    else { rc = (wrenInterpret(vm, argv[1], src) == WREN_RESULT_SUCCESS) ? 0 : 1; free(src); }
  } else {
    fprintf(stderr, "usage: wren [-e CODE | FILE | --version]\n"); rc = 2;
  }
  wrenFreeVM(vm); return rc;
}
EOF
    "$CC" $COMMON_CFLAGS -Isrc/include -Isrc/vm -Isrc/optional \
      src/vm/*.c src/optional/*.c wren_cli.c \
      -o "$OUT_WASM" $COMMON_LDFLAGS -lm
    ;;

  llama-cli)
    cd "$WORK"
    git clone --depth 1 https://github.com/ggml-org/llama.cpp.git
    cd llama.cpp
    cmake -B build \
      -DCMAKE_TOOLCHAIN_FILE="${WASI_SDK}/share/cmake/wasi-sdk-pthread.cmake" \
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
      -DCMAKE_C_FLAGS="-O3 -msimd128 -pthread -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN" \
      -DCMAKE_CXX_FLAGS="-O3 -msimd128 -pthread -fno-exceptions -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN" \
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
