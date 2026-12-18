# LinShell packages

Optional programs for LinShell, an iPad app that runs Linux programs as WebAssembly.
Each GitHub release here is a package repository for `lpkg`, LinShell's package manager.

## Use it (inside LinShell on the iPad)

```sh
lpkg update            # fetch and verify the index
lpkg search editor
lpkg install nano
lpkg upgrade
lpkg remove nano
```

`lpkg` downloads from `https://github.com/SubhamSubhasisPatra/linshell-packages/releases/download/lpkg-v1`
(`lpkg repo` shows it, `lpkg repo default` resets it).

## Integrity

`SHA256SUMS` lists every file in the release. It is signed with ed25519 (`SHA256SUMS.ed25519`); `lpkg` refuses an
index whose signature does not match the key built into it, and any package whose sha256 does not match.

Public key: `cd8b657e1888591fa0b385830f23c767531ff1397dfd713a5d0bfc7edc80f5ae`

## Packages

| Name | Version | Summary |
|---|---|---|
| `ai` | 1.0.0 | LinShell AI helper library |
| `etc-base` | 1.0.0 | CA certificates and base /etc files |
| `file-magic` | 1.0.0 | libmagic database |
| `git` | 1.0.0 | Git |
| `git-remote-http` | 1.0.0 | git HTTP, HTTPS and FTP remote helper |
| `git-share` | 1.0.0 | Git templates and system gitconfig |
| `htop` | 1.0.0 | interactive process viewer (htop 3.3.0) |
| `llvm` | 1.0.0 | clang and lld (LLVM 22.1.6) |
| `llvm-sysroot` | 1.0.0 | wasm32-wasip1 headers and libraries for cc |
| `nano` | 1.0.0 | GNU nano 8.2 text editor |
| `nano-share` | 1.0.0 | nano syntax highlighting files |
| `nbash` | 1.0.0 | source-built bash (not the login shell) |
| `ncmp` | 1.0.0 | fast cmp |
| `ncurl` | 1.0.0 | fast curl |
| `ndiff` | 1.0.0 | fast diff |
| `nfile` | 1.0.0 | fast file |
| `nfind` | 1.0.0 | fast find |
| `njq` | 1.0.0 | fast jq |
| `nless` | 1.0.0 | fast less |
| `nmake` | 1.0.0 | fast make |
| `node` | 1.0.0 | Node.js 22.12.0 |
| `node-lite` | 1.0.0 | small Node API files for QuickJS |
| `node-npm` | 1.0.0 | npm library under /usr/lib/node_modules |
| `npatch` | 1.0.0 | fast patch |
| `npm` | 1.0.0 | npm for Node.js 22.12.0 |
| `npx` | 1.0.0 | npx for Node.js 22.12.0 |
| `ntree` | 1.0.0 | fast tree |
| `nvim` | 1.0.0 | Neovim 0.13.0 |
| `nvim-plugins` | 1.0.0 | Neovim plugins shipped with LinShell |
| `nvim-runtime` | 1.0.0 | Neovim runtime files |
| `nxz` | 1.0.0 | fast xz |
| `nzstd` | 1.0.0 | fast zstd |
| `python3` | 1.0.0 | lifted CPython |
| `python313` | 1.0.0 | CPython 3.13 standard library |
| `qjs` | 1.0.0 | QuickJS |
| `scp` | 1.0.0 | OpenSSH 9.9p1 scp |
| `ssh` | 1.0.0 | OpenSSH 9.9p1 client |
| `ssh-keygen` | 1.0.0 | OpenSSH 9.9p1 key generator |
| `tmux` | 1.0.0 | terminal multiplexer |
| `tmux-locale` | 1.0.0 | C.UTF-8 locale data |

## Licences

These are builds of existing open-source programs (GNU bash, GNU nano, git, Neovim, OpenSSH, htop, tmux, Python,
Node.js and npm, LLVM/clang, curl, jq, xz, zstd, GNU diffutils/findutils/patch/make, less, tree, file, QuickJS and
others), compiled to WebAssembly for LinShell. Each program keeps its own licence (GPL, LGPL, MIT, BSD, Apache-2.0,
PSF and others). For the GPL- and LGPL-licensed programs, the corresponding source code (upstream sources plus the
LinShell build scripts and patches) is available on request: open an issue in this repository.
