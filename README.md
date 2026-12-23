# weblinux-packs

Public AOT WebAssembly (`wasm32-wasip1` + native Emscripten) package artifactory for **[weblinux.dev](https://weblinux.dev)** and **Byson / LinShell (`ss` / `lpkg`)**.

*(Previously named `linshell-packages` — existing `lpkg-v1` release links continue to work automatically via GitHub redirect.)*

## Releases

| Tag | Contents |
| :--- | :--- |
| **`aot-v1`** | Parallel-built native-speed `wasm32-wasip1` (+SIMD) CLI tools, databases, and language runtimes (`sqlite3`, `lua`, `qjs`, `yq`, `esbuild`, `dasel`, `shfmt`, `age`, `gron`, `bc`, `xxd`, `ruby`, `php`, Rust WASI CLIs, and more). |
| **`lpkg-v1`** | Original signed 40-package LinShell iPad repository (`ed25519` verified). |

## Parallel AOT Build Pipeline

All packages in `aot-v1` are compiled in parallel using GitHub Actions free public runners (`ubuntu-latest`, up to 20 parallel workers) via [.github/workflows/build-aot-packs.yml](.github/workflows/build-aot-packs.yml):

- **Go WASI workers:** `GOOS=wasip1 GOARCH=wasm CGO_ENABLED=0`
- **C/C++ WASI workers:** `wasi-sdk` 25 + `-O3 -msimd128`
- **Rust WASI workers:** `wasm32-wasip1` + `-C target-feature=+simd128`
- **Upstream WASI workers:** Official WASI builds (`ruby.wasm`, `php`)

Each package is published in two formats:
1. `<name>-<version>.tar.gz` — `lpkg` / `ss` installable package (`manifest.json` + `ls-wasi.js` + `<name>.wasm`)
2. `<name>.wasm.gz` — gzip-compressed raw WASI binary for direct browser/CLI loading

Plus `index.json`, `catalog.json`, and `SHA256SUMS`.

## Use with `lpkg` / `ss`

```sh
# Original signed lpkg-v1 repo (default on iPad)
lpkg update
lpkg install nano

# New AOT WASI packs (aot-v1)
lpkg repo https://github.com/SubhamSubhasisPatra/weblinux-packs/releases/download/aot-v1
```

## Integrity (`lpkg-v1`)

`lpkg-v1` `SHA256SUMS` is signed with ed25519 (`SHA256SUMS.ed25519`).
Public key: `cd8b657e1888591fa0b385830f23c767531ff1397dfd713a5d0bfc7edc80f5ae`
