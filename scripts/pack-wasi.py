#!/usr/bin/env python3
"""Package wasm32-wasip1 binaries into lpkg/ss-compatible tarballs and merge parallel worker outputs.

Modes:
  1) Package one WASI binary:
     pack-wasi.py pack --name rg --version 14.1.1 --summary "ripgrep fast search" \
       --wasm target/wasm32-wasip1/release/rg.wasm --js runtime/ls-wasi.js \
       --link rg --link ripgrep --out-dir dist/rg

  2) Merge all worker outputs into a release directory (index.json + SHA256SUMS + catalog.json):
     pack-wasi.py merge --in-dir artifacts --out-dir release-out --tag aot-v1
"""
import argparse
import glob
import gzip
import hashlib
import io
import json
import os
import shutil
import sys
import tarfile


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def make_targz(members) -> bytes:
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0, filename="", compresslevel=9) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.GNU_FORMAT) as tf:
            for name, data in members:
                ti = tarfile.TarInfo(name)
                ti.size = len(data)
                ti.mtime = 0
                ti.mode = 0o644
                ti.uid = 0
                ti.gid = 0
                ti.uname = "root"
                ti.gname = "root"
                tf.addfile(ti, io.BytesIO(data))
    return buf.getvalue()


def cmd_pack(args):
    os.makedirs(args.out_dir, exist_ok=True)
    with open(args.wasm, "rb") as f:
        wasm_bytes = f.read()
    if len(wasm_bytes) < 8 or wasm_bytes[:4] != b"\x00asm":
        sys.exit(f"ERROR: {args.wasm} is not a valid WebAssembly binary")

    with open(args.js, "rb") as f:
        js_bytes = f.read()

    links = args.link or [args.name]
    manifest = {
        "depends": [],
        "files": {
            f"{args.name}.js": sha256_bytes(js_bytes),
            f"{args.name}.wasm": sha256_bytes(wasm_bytes),
        },
        "format": 1,
        "kind": "program",
        "links": links,
        "name": args.name,
        "packs": [],
        "pages": args.pages,
        "summary": args.summary,
        "version": args.version,
    }
    manifest_bytes = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()
    tar_bytes = make_targz([
        ("manifest.json", manifest_bytes),
        (f"{args.name}.js", js_bytes),
        (f"{args.name}.wasm", wasm_bytes),
    ])

    tar_name = f"{args.name}-{args.version}.tar.gz"
    tar_path = os.path.join(args.out_dir, tar_name)
    with open(tar_path, "wb") as f:
        f.write(tar_bytes)

    # Also emit raw .wasm.gz for direct browser/WASI fetch
    wasm_gz_name = f"{args.name}.wasm.gz"
    wasm_gz_path = os.path.join(args.out_dir, wasm_gz_name)
    with open(wasm_gz_path, "wb") as raw_f:
        with gzip.GzipFile(fileobj=raw_f, mode="wb", mtime=0, filename="", compresslevel=9) as gz:
            gz.write(wasm_bytes)

    entry = {
        "abi": args.abi,
        "category": args.category,
        "cli_runnable": args.abi in ("wasip1", "wasip1-byson"),
        "depends": [],
        "file": tar_name,
        "kind": "program",
        "license": args.license,
        "links": links,
        "name": args.name,
        "packs": [],
        "pages": args.pages,
        "sha256": sha256_bytes(tar_bytes),
        "size": len(tar_bytes),
        "summary": args.summary,
        "toolchain": args.toolchain,
        "version": args.version,
        "wasm_gz": wasm_gz_name,
        "wasm_gz_size": os.path.getsize(wasm_gz_path),
        "wasm_raw_size": len(wasm_bytes),
    }
    meta_path = os.path.join(args.out_dir, f"{args.name}.meta.json")
    with open(meta_path, "w") as f:
        json.dump(entry, f, indent=2, sort_keys=True)
        f.write("\n")

    print(
        f"PACKED {args.name} {args.version}: "
        f"raw={len(wasm_bytes)/1024:.1f} KiB, "
        f"wasm.gz={entry['wasm_gz_size']/1024:.1f} KiB, "
        f"tar.gz={len(tar_bytes)/1024:.1f} KiB -> {tar_path}"
    )


def cmd_merge(args):
    os.makedirs(args.out_dir, exist_ok=True)
    meta_files = sorted(glob.glob(os.path.join(args.in_dir, "**", "*.meta.json"), recursive=True))
    if not meta_files:
        sys.exit(f"ERROR: No *.meta.json files found under {args.in_dir}")

    packages_by_name = {}
    if args.prev_catalog and os.path.isfile(args.prev_catalog):
        with open(args.prev_catalog) as f:
            prev = json.load(f)
        for p in prev.get("packages", []):
            packages_by_name[p["name"]] = p

    sums_by_file = {}
    if args.prev_sums and os.path.isfile(args.prev_sums):
        with open(args.prev_sums) as f:
            for line in f:
                parts = line.strip().split(None, 1)
                if len(parts) == 2:
                    sums_by_file[parts[1].strip()] = parts[0].strip()

    for mf in meta_files:
        with open(mf) as f:
            entry = json.load(f)
        src_dir = os.path.dirname(mf)
        tar_src = os.path.join(src_dir, entry["file"])
        if not os.path.isfile(tar_src):
            print(f"WARNING: missing tarball {tar_src}, skipping {entry['name']}", file=sys.stderr)
            continue
        shutil.copy2(tar_src, os.path.join(args.out_dir, entry["file"]))
        wgz = entry.get("wasm_gz")
        if wgz and os.path.isfile(os.path.join(src_dir, wgz)):
            shutil.copy2(os.path.join(src_dir, wgz), os.path.join(args.out_dir, wgz))
        packages_by_name[entry["name"]] = entry

    sorted_pkgs = [packages_by_name[k] for k in sorted(packages_by_name)]

    # lpkg-compatible index.json
    lpkg_pkgs = []
    for p in sorted_pkgs:
        lpkg_pkgs.append({
            "depends": p["depends"],
            "file": p["file"],
            "kind": p["kind"],
            "links": p["links"],
            "name": p["name"],
            "packs": p["packs"],
            "pages": p["pages"],
            "sha256": p["sha256"],
            "size": p["size"],
            "summary": p["summary"],
            "version": p["version"],
        })

    index_path = os.path.join(args.out_dir, "index.json")
    with open(index_path, "w") as f:
        json.dump({"format": 1, "packages": lpkg_pkgs}, f, indent=2, sort_keys=True)
        f.write("\n")

    # Rich weblinux.dev catalog.json
    catalog_path = os.path.join(args.out_dir, "catalog.json")
    with open(catalog_path, "w") as f:
        json.dump({"format": 1, "tag": args.tag, "count": len(sorted_pkgs), "packages": sorted_pkgs}, f, indent=2, sort_keys=True)
        f.write("\n")

    # Update SHA256SUMS for every newly written/updated file in out_dir
    for fn in sorted(os.listdir(args.out_dir)):
        if fn in ("SHA256SUMS", "SHA256SUMS.ed25519"):
            continue
        fp = os.path.join(args.out_dir, fn)
        if os.path.isfile(fp):
            sums_by_file[fn] = sha256_file(fp)

    with open(os.path.join(args.out_dir, "SHA256SUMS"), "w") as f:
        for fn in sorted(sums_by_file):
            f.write(f"{sums_by_file[fn]}  {fn}\n")

    print(f"MERGED {len(sorted_pkgs)} total packages ({len(meta_files)} new/updated) into {args.out_dir} (tag={args.tag})")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_pack = sub.add_parser("pack")
    p_pack.add_argument("--name", required=True)
    p_pack.add_argument("--version", required=True)
    p_pack.add_argument("--summary", required=True)
    p_pack.add_argument("--wasm", required=True)
    p_pack.add_argument("--js", default="runtime/ls-wasi.js")
    p_pack.add_argument("--link", action="append", default=[])
    p_pack.add_argument("--pages", type=int, default=64)
    p_pack.add_argument("--abi", default="wasip1")
    p_pack.add_argument("--license", default="Unknown")
    p_pack.add_argument("--category", default="cli")
    p_pack.add_argument("--toolchain", default="wasi")
    p_pack.add_argument("--out-dir", required=True)
    p_pack.set_defaults(func=cmd_pack)

    p_merge = sub.add_parser("merge")
    p_merge.add_argument("--in-dir", required=True)
    p_merge.add_argument("--out-dir", required=True)
    p_merge.add_argument("--tag", default="aot-v1")
    p_merge.add_argument("--prev-catalog", default="")
    p_merge.add_argument("--prev-sums", default="")
    p_merge.set_defaults(func=cmd_merge)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
