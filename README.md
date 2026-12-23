# weblinux-packs

Public, declarative **AOT WebAssembly (`wasm32`) package artifactory** for **[weblinux.dev](https://weblinux.dev)** and **Byson / LinShell (`aot` / `ss` / `lpkg`)**.

- **Interactive Dependency & ABI Graph Explorer:** https://subhamsubhasispatra.github.io/weblinux-packs/
- **Live Release Artifactory (`aot-v1`):** https://github.com/SubhamSubhasisPatra/weblinux-packs/releases/tag/aot-v1
- **Live CDN Mirror (`COEP: require-corp` safe):** `https://weblinux.dev/cdn-packs/aot-v1/`
- **Legacy Signed iPad Repo (`lpkg-v1`):** https://github.com/SubhamSubhasisPatra/weblinux-packs/releases/tag/lpkg-v1 *(automatic redirect from `linshell-packages`)*

---

## Architecture & Rules

See **[`AGENTS.md`](AGENTS.md)** for the full mandatory rules enforced on every PR, GitHub Action, and AI agent.

### 1. Why There Is No OS × CPU Matrix
Every binary here targets universal **`wasm32`** — one compiled `.wasm` file runs identically on macOS, iPadOS, Windows, Linux, Android, Chrome, Safari, and Firefox. Instead of OS/CPU splits, packages are organized strictly by **Wasm ABI**:

| ABI | `cli_runnable` | Description |
| :--- | :---: | :--- |
| **`wasip1`** | `true` | Standalone `wasm32-wasip1` CLI executable directly in `ls-wasi.js` via `aot install <pkg>` |
| **`wasip1-byson`** | `true` | Byson-patched WASI binary with `lsnet.js` sockets, `liblsnrt.a`, or Wasm threads |
| **`web-wasm`** | `false` | Browser/Emscripten Wasm SDK module (e.g. `duckdb-wasm`, `pglite-wasm`, `ffmpeg-wasm`) |
| **`sysroot`** | `false` | Precompiled static C/C++ `.a` library bundle for cross-compilation |

### 2. Repository Layout

```text
weblinux-packs/
├── AGENTS.md                        # Mandatory rules for contributors, CI, and AI agents
├── registry/packages.json           # Single source of truth for all packages, ABIs, deps & licenses
├── runtime/ls-wasi.js               # WASI preview1 worker runtime bundled into lpkg tarballs
├── scripts/
│   ├── validate-registry.py         # Strict CI validator (schema, ABI safety, DAG cycle check)
│   ├── pack-wasi.py                 # lpkg tarball + .wasm.gz packager & incremental catalog merger
│   ├── generate-graph-site.py       # Generates interactive GitHub Pages Dependency & ABI Graph
│   ├── build-c-wasi.sh              # C/C++ wasi-sdk (+simd128) recipes
│   └── fetch-official-wasm.sh       # Official upstream WASI fetchers
└── .github/workflows/
    ├── ci-validate.yml              # Validates registry & scripts on every push/PR
    ├── build-packages.yml           # Smart parallel matrix builder (builds only changed/requested pkgs)
    └── deploy-graph-pages.yml       # Auto-deploys interactive Dependency & ABI Graph to GitHub Pages
```

### 3. Adding or Updating a Package
1. Add or update the package entry in [`registry/packages.json`](registry/packages.json) (and a recipe in `scripts/build-c-wasi.sh` only if `source.kind == "c-recipe"`).
2. Run `python3 scripts/validate-registry.py` locally.
3. Push to `main` (or trigger **`Build Packages (Declarative Parallel)`** via `workflow_dispatch` with specific package names or `all`).
4. GitHub Actions compiles only the changed/requested packages in parallel (up to 20 workers), merges them into `aot-v1`, and updates the live GitHub Pages dependency graph automatically.

### 4. Using on `weblinux.dev`
```sh
aot list
aot install rg sqlite3 lua brotli esbuild mlr yq b3sum
```

---

## Integrity & Licences
- `aot-v1`: Every `.tar.gz` and `.wasm.gz` asset is verified against `SHA256SUMS`.
- `lpkg-v1`: `SHA256SUMS` is signed with ed25519 (`SHA256SUMS.ed25519`, pubkey `cd8b657e1888591fa0b385830f23c767531ff1397dfd713a5d0bfc7edc80f5ae`).
- Each packaged open-source program retains its upstream license (recorded per package in `registry/packages.json`).
