#!/usr/bin/env bash
set -euo pipefail

# Build C/C++ SDL2 + WebGL2 GUI applications to WebAssembly using Emscripten (emsdk).
# Usage: build-gui-wasm.sh <recipe> <out_wasm> <out_js>
RECIPE="${1:?recipe required}"
OUT_WASM="${2:?out_wasm required}"
OUT_JS="${3:?out_js required}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$(dirname "$OUT_WASM")" "$(dirname "$OUT_JS")"

COMMON_EMFLAGS=(
  -O3
  -msimd128
  -sUSE_SDL=2
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sALLOW_MEMORY_GROWTH=1
  -sENVIRONMENT=web
  -sNO_EXIT_RUNTIME=1
)

case "$RECIPE" in
  imgui-demo-wasm)
    # Dear ImGui + SDL2 + OpenGL ES 3 / WebGL2 official interactive GUI toolkit demo
    cd "$WORK"
    git clone --depth 1 --branch v1.91.8 https://github.com/ocornut/imgui.git
    cd imgui
    em++ "${COMMON_EMFLAGS[@]}" \
      -sUSE_WEBGL2=1 \
      -sFULL_ES3=1 \
      -sEXPORT_NAME=createImGuiDemo \
      -I. -Ibackends \
      examples/example_sdl2_opengl3/main.cpp \
      backends/imgui_impl_sdl2.cpp \
      backends/imgui_impl_opengl3.cpp \
      imgui.cpp imgui_demo.cpp imgui_draw.cpp imgui_tables.cpp imgui_widgets.cpp \
      -o "$WORK/imgui_demo.js"
    cp "$WORK/imgui_demo.wasm" "$OUT_WASM"
    cp "$WORK/imgui_demo.js" "$OUT_JS"
    ;;

  doom-wasm)
    # DoomGeneric (clean portable C DOOM engine) wired to SDL2 + Emscripten main loop
    cd "$WORK"
    git clone --depth 1 https://github.com/ozkl/doomgeneric.git
    cd doomgeneric/doomgeneric
    # Patch main loop to yield cleanly to browser requestAnimationFrame via emscripten_set_main_loop
    cat > "$WORK/dg_em_main.c" <<'EOF'
#include <emscripten.h>
#include "doomgeneric.h"
static void dg_frame(void) { doomgeneric_Tick(); }
int main(int argc, char **argv) {
    doomgeneric_Create(argc, argv);
    emscripten_set_main_loop(dg_frame, 0, 1);
    return 0;
}
EOF
    SRCS=$(ls *.c | grep -vE '^(doomgeneric_win|doomgeneric_xlib|doomgeneric_allegro|doomgeneric_soso|doomgeneric_sosox|doomgeneric_linuxvt|doomgeneric_emscripten|i_allegromusic|i_allegrosound|i_sdlsound|i_sdlmusic)\.c$')
    emcc "${COMMON_EMFLAGS[@]}" \
      -sUSE_SDL_MIXER=2 \
      -sEXPORT_NAME=createDoom \
      -DFEATURE_SOUND=0 \
      -Wno-implicit-function-declaration -Wno-deprecated-declarations \
      $SRCS "$WORK/dg_em_main.c" \
      -o "$WORK/doom.js"
    cp "$WORK/doom.wasm" "$OUT_WASM"
    cp "$WORK/doom.js" "$OUT_JS"
    ;;

  sdl2-paint-wasm)
    # Fast native C + SDL2 120 FPS pixel canvas paint app (replaces xpaint at native speed)
    cd "$WORK"
    cat > "$WORK/paint.c" <<'EOF'
#include <SDL2/SDL.h>
#include <emscripten.h>
#include <stdint.h>
#include <string.h>

#define W 960
#define H 600

static SDL_Window *win = NULL;
static SDL_Renderer *ren = NULL;
static SDL_Texture *tex = NULL;
static uint32_t fb[W * H];
static int drawing = 0;
static int brush = 4;
static uint32_t color = 0xFF0A84FF; // macOS accent blue (ARGB)
static const uint32_t palette[8] = {
    0xFF0A84FF, 0xFFFF453A, 0xFF30D158, 0xFFFFD60A,
    0xFFBF5AF2, 0xFFFF9F0A, 0xFFFFFFFF, 0xFF1C1C1E
};

static void stamp(int cx, int cy) {
    for (int dy = -brush; dy <= brush; dy++) {
        for (int dx = -brush; dx <= brush; dx++) {
            if (dx * dx + dy * dy <= brush * brush) {
                int x = cx + dx, y = cy + dy;
                if (x >= 0 && x < W && y >= 40 && y < H) fb[y * W + x] = color;
            }
        }
    }
}

static void draw_toolbar(void) {
    for (int y = 0; y < 40; y++)
        for (int x = 0; x < W; x++) fb[y * W + x] = 0xFF2C2C2E;
    for (int i = 0; i < 8; i++) {
        int x0 = 12 + i * 36;
        for (int y = 8; y < 32; y++)
            for (int x = x0; x < x0 + 24; x++) fb[y * W + x] = palette[i];
    }
}

static void frame(void) {
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
        if (e.type == SDL_MOUSEBUTTONDOWN) {
            int mx = e.button.x, my = e.button.y;
            if (my < 40) {
                int idx = (mx - 12) / 36;
                if (idx >= 0 && idx < 8) color = palette[idx];
            } else {
                drawing = 1;
                stamp(mx, my);
            }
        } else if (e.type == SDL_MOUSEBUTTONUP) {
            drawing = 0;
        } else if (e.type == SDL_MOUSEMOTION && drawing) {
            stamp(e.motion.x, e.motion.y);
        } else if (e.type == SDL_KEYDOWN) {
            if (e.key.keysym.sym == SDLK_c) {
                for (int i = 40 * W; i < W * H; i++) fb[i] = 0xFF1C1C1E;
            } else if (e.key.keysym.sym == SDLK_UP && brush < 24) brush += 2;
            else if (e.key.keysym.sym == SDLK_DOWN && brush > 2) brush -= 2;
        }
    }
    SDL_UpdateTexture(tex, NULL, fb, W * sizeof(uint32_t));
    SDL_RenderClear(ren);
    SDL_RenderCopy(ren, tex, NULL, NULL);
    SDL_RenderPresent(ren);
}

int main(void) {
    SDL_Init(SDL_INIT_VIDEO);
    win = SDL_CreateWindow("WebLinux Paint (SDL2 Wasm)", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, W, H, 0);
    ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED);
    tex = SDL_CreateTexture(ren, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, W, H);
    for (int i = 0; i < W * H; i++) fb[i] = 0xFF1C1C1E;
    draw_toolbar();
    emscripten_set_main_loop(frame, 0, 1);
    return 0;
}
EOF
    emcc "${COMMON_EMFLAGS[@]}" \
      -sEXPORT_NAME=createSDL2Paint \
      "$WORK/paint.c" \
      -o "$WORK/paint.js"
    cp "$WORK/paint.wasm" "$OUT_WASM"
    cp "$WORK/paint.js" "$OUT_JS"
    ;;

  *)
    echo "Unknown GUI Wasm recipe: $RECIPE" >&2
    exit 1
    ;;
esac

ls -lh "$OUT_WASM" "$OUT_JS"
