# AGENTS.md — Mandatory Rules for All AI Agents & Automation

Every AI agent, contributor, and GitHub Action working in `SubhamSubhasisPatra/weblinux-packs` **MUST** follow these rules without exception.

## 1. Single Source of Truth (`registry/packages.json`)
- **NEVER** create ad-hoc workflow files like `build-aot-wave6.yml` or `build-foo.yml`.
- All packages are declared in [`registry/packages.json`](registry/packages.json).
- Custom C/C++ recipes (only when `source.kind == "c-recipe"`) live in [`scripts/build-c-wasi.sh`](scripts/build-c-wasi.sh).
- Rust GUI applications (`source.kind == "byson-gui"`: `repo`, `ref` as a full commit, optional `dir` and `args`) are built unmodified by [`scripts/build-byson-gui.sh`](scripts/build-byson-gui.sh). The GUI layer it uses is private: never print, cache or upload it. Try a new application with `release_tag=none` first.
- Official upstream WASI fetchers (when `source.kind == "official-wasi"`) live in [`scripts/fetch-official-wasm.sh`](scripts/fetch-official-wasm.sh).

## 2. Universal `wasm32` — NO OS × CPU Matrices
- Do **NOT** create `linux-amd64`, `darwin-arm64`, or `windows-amd64` build matrices. WebAssembly is universal across OS and CPU.
- Instead, every package **MUST** declare one of the 4 valid Wasm ABIs:
  - `wasip1` — Standalone `wasm32-wasip1` CLI runnable directly in `ls-wasi.js` (`cli_runnable: true`).
  - `wasip1-byson` — Byson-patched WASI binary using `lsnet.js` sockets, `liblsnrt.a`, or Wasm threads (`cli_runnable: true`).
  - `web-wasm` — Emscripten / browser JS-glue Wasm module (`cli_runnable: false`). **Never** mark `web-wasm` as `cli_runnable: true`.
  - `sysroot` — Precompiled static C/C++ `.a` library bundle (`cli_runnable: false`).

## 3. Minimal Dependency Graph (No SAT Solver Bloat)
- Prefer **statically linked, self-contained `.wasm` binaries** with zero runtime dependencies.
- Only list `build_deps` (compile-time sysroot libs) and `runtime_deps` (data packs).
- The dependency graph **MUST** remain a strict DAG (acyclic). `scripts/validate-registry.py` fails CI on any cycle or unknown reference.

## 4. Mandatory Metadata & Optimization Flags
- Every entry in `registry/packages.json` MUST include: `name`, `version`, `abi`, `cli_runnable`, `category`, `toolchain`, `license`, `capabilities`, `build_deps`, `runtime_deps`, `links`, `summary`, and `source`.
- All Rust and C/C++ WASI builds MUST enable `-msimd128` / `+simd128` and symbol stripping (`--strip-all` / `-C strip=symbols`) by default.
- Never commit `.wasm`, `.tar.gz`, or `.wasm.gz` binaries into git history. All binaries are published exclusively to GitHub Releases (`aot-v1` / `lpkg-v1`).

## 5. Mandatory Verification Before Push
Before pushing any change to `main`:
```sh
python3 scripts/validate-registry.py
python3 -m py_compile scripts/pack-wasi.py scripts/validate-registry.py scripts/generate-graph-site.py
bash -n scripts/build-c-wasi.sh scripts/fetch-official-wasm.sh
```
CI (`ci-validate.yml`) enforces these checks on every push and pull request.
