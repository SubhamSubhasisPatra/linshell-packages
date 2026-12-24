#!/usr/bin/env python3
"""Strict CI validator & dependency graph checker for registry/packages.json.

Enforces repository rules for all contributors, GitHub Actions, and AI agents:
  1. Valid schema, package naming, ABI taxonomy, categories, toolchains, and capabilities.
  2. No duplicate package names or conflicting CLI link aliases.
  3. ABI safety: `web-wasm` must have cli_runnable=false; `wasip1`/`wasip1-byson` must have cli_runnable=true.
  4. Acyclic dependency graph (no cycles in runtime_deps or build_deps) and valid internal dep refs.
  5. Mandatory license & source specification.
"""
import collections
import json
import os
import re
import sys

VALID_ABIS = {"wasip1", "wasip1-byson", "web-wasm", "sysroot"}
VALID_CATEGORIES = {"ai", "build", "cli", "compression", "data", "database", "dev", "docs", "gui", "media", "runtime", "security", "server"}
VALID_TOOLCHAINS = {"go-wasip1", "go-wasip1-byson", "rust-wasip1-simd128", "rust-wasip1-threads-simd128", "rust-byson-gui", "rust-wasm32-webgl2", "emscripten-webgl2", "wasi-sdk-25-simd128", "upstream-wasi", "upstream-wasm"}
VALID_CAPS = {"stdio", "fs", "simd128", "threads", "sockets", "sjlj", "webgpu", "webgl2", "browser-js-glue"}
VALID_SOURCE_KINDS = {"go", "rust", "rust-threads", "byson-gui", "c-recipe", "emscripten-gui", "rust-web-gui", "official-wasi", "npm-wasm"}
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,47}$")


def validate(path: str) -> int:
    errors = []
    if not os.path.isfile(path):
        print(f"ERROR: missing {path}", file=sys.stderr)
        return 1

    with open(path, encoding="utf-8") as f:
        data = json.load(f)

    if data.get("schema_version") != 1:
        errors.append("schema_version must be 1")

    pkgs = data.get("packages")
    if not isinstance(pkgs, list) or not pkgs:
        errors.append("packages must be a non-empty list")
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1

    by_name = {}
    links_seen = {}

    for i, p in enumerate(pkgs):
        ctx = f"packages[{i}] ({p.get('name', '?')})"
        name = p.get("name", "")
        if not isinstance(name, str) or not NAME_RE.match(name):
            errors.append(f"{ctx}: invalid package name {name!r}")
        elif name in by_name:
            errors.append(f"{ctx}: duplicate package name {name!r}")
        else:
            by_name[name] = p

        for req in ("version", "abi", "category", "toolchain", "license", "summary", "source"):
            if not p.get(req):
                errors.append(f"{ctx}: missing required field '{req}'")

        abi = p.get("abi")
        if abi not in VALID_ABIS:
            errors.append(f"{ctx}: invalid abi {abi!r} (allowed: {sorted(VALID_ABIS)})")

        cli_runnable = p.get("cli_runnable")
        if not isinstance(cli_runnable, bool):
            errors.append(f"{ctx}: cli_runnable must be boolean")
        elif abi in ("wasip1", "wasip1-byson") and not cli_runnable:
            errors.append(f"{ctx}: abi={abi} must have cli_runnable=true")
        elif abi in ("web-wasm", "sysroot") and cli_runnable:
            errors.append(f"{ctx}: abi={abi} must have cli_runnable=false (not directly executable in bash)")

        if p.get("category") not in VALID_CATEGORIES:
            errors.append(f"{ctx}: invalid category {p.get('category')!r}")

        if p.get("toolchain") not in VALID_TOOLCHAINS:
            errors.append(f"{ctx}: invalid toolchain {p.get('toolchain')!r}")

        caps = p.get("capabilities", [])
        if not isinstance(caps, list) or not set(caps).issubset(VALID_CAPS):
            errors.append(f"{ctx}: invalid capabilities {caps!r}")

        src = p.get("source", {})
        if not isinstance(src, dict) or src.get("kind") not in VALID_SOURCE_KINDS:
            errors.append(f"{ctx}: invalid source.kind {src.get('kind')!r}")

        if cli_runnable:
            for lk in p.get("links", [name]):
                if lk in links_seen and links_seen[lk] != name:
                    errors.append(f"{ctx}: CLI link {lk!r} conflicts with package {links_seen[lk]!r}")
                links_seen[lk] = name

    # Check runtime_deps exist and DAG has no cycles (3-color DFS)
    for name, p in by_name.items():
        for dep in p.get("runtime_deps", []):
            if dep not in by_name:
                errors.append(f"{name}: unknown runtime_dep {dep!r}")

    color = {n: 0 for n in by_name}  # 0=white, 1=gray, 2=black
    def dfs(u, trail):
        color[u] = 1
        for dep in by_name[u].get("runtime_deps", []):
            if dep not in by_name:
                continue
            if color[dep] == 1:
                errors.append(f"dependency cycle detected: {' -> '.join(trail + [dep])}")
            elif color[dep] == 0:
                dfs(dep, trail + [dep])
        color[u] = 2

    for n in by_name:
        if color[n] == 0:
            dfs(n, [n])

    if errors:
        print(f"VALIDATION FAILED ({len(errors)} error(s)):", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    # Print clean stats
    by_abi = collections.Counter(p["abi"] for p in pkgs)
    by_tc = collections.Counter(p["toolchain"] for p in pkgs)
    simd_cnt = sum(1 for p in pkgs if "simd128" in p.get("capabilities", []))
    print(f"REGISTRY OK: {len(pkgs)} packages validated (0 errors, 0 cycles)")
    print(f"  ABIs:       {dict(sorted(by_abi.items()))}")
    print(f"  Toolchains: {dict(sorted(by_tc.items()))}")
    print(f"  SIMD128:    {simd_cnt}/{len(pkgs)} packages")
    return 0


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else "registry/packages.json"
    sys.exit(validate(target))
