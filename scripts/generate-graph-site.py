#!/usr/bin/env python3
"""Generate a zero-dependency interactive Dependency & ABI Graph + Package Explorer for GitHub Pages.

Reads:
  - registry/packages.json (authoritative declarative specs, ABIs, capabilities, licenses, deps)
  - Optional live catalog.json (for exact compiled gzip & raw Wasm sizes)
Writes:
  - docs/index.html
"""
import argparse
import json
import os
import urllib.request


def load_live_catalog(path_or_url: str) -> dict:
    if not path_or_url:
        return {}
    try:
        if path_or_url.startswith(("http://", "https://")):
            req = urllib.request.Request(path_or_url, headers={"User-Agent": "weblinux-packs-graph/1.0"})
            with urllib.request.urlopen(req, timeout=15) as r:
                data = json.loads(r.read().decode("utf-8"))
        elif os.path.isfile(path_or_url):
            with open(path_or_url, encoding="utf-8") as f:
                data = json.load(f)
        else:
            return {}
        return {p["name"]: p for p in data.get("packages", [])}
    except Exception as e:
        print(f"Note: could not load live catalog ({e}); continuing with registry metadata only.")
        return {}


HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>weblinux-packs — Native AOT Wasm Registry & Dependency Graph</title>
  <style>
    :root {
      --bg: #0b0f17; --card: #121826; --card2: #182032; --border: #243047;
      --fg: #e6edf7; --muted: #93a4be; --accent: #3b82f6; --green: #22c55e;
      --amber: #f59e0b; --purple: #a855f7; --cyan: #06b6d4;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f6f8fc; --card: #ffffff; --card2: #f1f5fb; --border: #d8e1ee;
        --fg: #0f172a; --muted: #475569; --accent: #2563eb; --green: #16a34a;
        --amber: #d97706; --purple: #7c3aed; --cyan: #0891b2;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.5; }
    .wrap { max-width: 1180px; margin: 0 auto; padding: 24px 16px 48px; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; padding-bottom: 18px; border-bottom: 1px solid var(--border); }
    h1 { margin: 0; font-size: 24px; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 14px; margin-top: 4px; }
    .links { display: flex; gap: 10px; flex-wrap: wrap; }
    .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--fg); text-decoration: none; font-size: 13px; cursor: pointer; }
    .btn:hover { border-color: var(--accent); }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin: 20px 0; }
    .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
    .kpi-label { font-size: 12px; color: var(--muted); }
    .kpi-val { font-size: 26px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: 4px; }
    .controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 18px 0; }
    input, select { background: var(--card); color: var(--fg); border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; font-size: 13px; }
    input { flex: 1 1 240px; }
    .tabs { display: flex; gap: 8px; margin: 16px 0; }
    .tab { padding: 7px 14px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--muted); cursor: pointer; font-size: 13px; font-weight: 500; }
    .tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
    .panel { background: var(--card); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { background: var(--card2); color: var(--muted); font-size: 12px; font-weight: 600; }
    tr:last-child td { border-bottom: none; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; font-family: ui-monospace, monospace; }
    .abi-wasip1 { background: rgba(34,197,94,0.16); color: var(--green); }
    .abi-wasip1-byson { background: rgba(6,182,212,0.16); color: var(--cyan); }
    .abi-web-wasm { background: rgba(168,85,247,0.16); color: var(--purple); }
    .cap { display: inline-block; padding: 1px 6px; margin: 1px 2px 1px 0; border-radius: 5px; background: var(--card2); border: 1px solid var(--border); font-size: 11px; font-family: ui-monospace, monospace; color: var(--muted); }
    .tree { padding: 16px; display: flex; flex-direction: column; gap: 10px; }
    details.node { border: 1px solid var(--border); border-radius: 10px; background: var(--card2); overflow: hidden; }
    details.node > summary { padding: 10px 14px; cursor: pointer; font-weight: 600; font-size: 14px; display: flex; justify-content: space-between; align-items: center; }
    .chips { padding: 10px 14px; display: flex; flex-wrap: wrap; gap: 6px; background: var(--card); border-top: 1px solid var(--border); }
    .chip { padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--card2); font-size: 12px; font-family: ui-monospace, monospace; }
    .copy { padding: 3px 8px; font-size: 11px; border-radius: 6px; border: 1px solid var(--border); background: var(--card2); color: var(--fg); cursor: pointer; }
    .copy:hover { border-color: var(--accent); }
    .hide { display: none; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>weblinux-packs — AOT WebAssembly Registry &amp; Dependency Graph</h1>
        <div class="sub">Single-source declarative registry for <strong>weblinux.dev</strong> &amp; <strong>Byson / LinShell</strong> · Zero OS×CPU matrix (universal <code>wasm32</code>)</div>
      </div>
      <div class="links">
        <a class="btn" href="https://weblinux.dev" target="_blank">Launch weblinux.dev ↗</a>
        <a class="btn" href="https://github.com/SubhamSubhasisPatra/weblinux-packs" target="_blank">GitHub Repo ↗</a>
        <a class="btn" href="https://github.com/SubhamSubhasisPatra/weblinux-packs/releases/tag/aot-v1" target="_blank">Release aot-v1 ↗</a>
      </div>
    </header>

    <section class="kpis" id="kpis"></section>

    <div class="tabs">
      <button class="tab active" data-view="graph">Folding ABI &amp; Dependency Graph</button>
      <button class="tab" data-view="table">Package Catalog Table</button>
    </div>

    <div class="controls">
      <input id="q" type="search" placeholder="Search packages, categories, toolchains, licenses..." />
      <select id="f-abi">
        <option value="all">All ABIs</option>
        <option value="wasip1">wasip1 (CLI runnable)</option>
        <option value="wasip1-byson">wasip1-byson (sockets/threads)</option>
        <option value="web-wasm">web-wasm (browser SDK)</option>
      </select>
      <select id="f-tc">
        <option value="all">All Toolchains</option>
      </select>
      <select id="f-cat">
        <option value="all">All Categories</option>
      </select>
    </div>

    <div id="view-graph" class="panel">
      <div class="tree" id="tree"></div>
    </div>

    <div id="view-table" class="panel hide" style="overflow-x:auto;">
      <table>
        <thead>
          <tr>
            <th>Package</th>
            <th>ABI</th>
            <th>Category</th>
            <th>Toolchain &amp; Caps</th>
            <th>Gzip Size</th>
            <th>License</th>
            <th>Install</th>
          </tr>
        </thead>
        <tbody id="tbody"></tbody>
      </table>
    </div>
  </div>

  <script>
    const DATA = __DATA_JSON__;
    const PKGS = DATA.packages;

    const fmtSize = b => !b ? '—' : b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : Math.round(b / 1024) + ' KB';

    // Populate filter dropdowns
    const tcs = [...new Set(PKGS.map(p => p.toolchain))].sort();
    const cats = [...new Set(PKGS.map(p => p.category))].sort();
    tcs.forEach(t => document.getElementById('f-tc').insertAdjacentHTML('beforeend', `<option value="${t}">${t}</option>`));
    cats.forEach(c => document.getElementById('f-cat').insertAdjacentHTML('beforeend', `<option value="${c}">${c}</option>`));

    // KPIs
    const cliCount = PKGS.filter(p => p.cli_runnable).length;
    const webCount = PKGS.filter(p => !p.cli_runnable).length;
    const simdCount = PKGS.filter(p => (p.capabilities || []).includes('simd128')).length;
    const totalGz = PKGS.reduce((s, p) => s + (p.wasm_gz_size || 0), 0);
    document.getElementById('kpis').innerHTML = `
      <div class="kpi"><div class="kpi-label">Total Registered Packages</div><div class="kpi-val">${PKGS.length}</div></div>
      <div class="kpi"><div class="kpi-label">Runnable WASI CLIs (wasip1)</div><div class="kpi-val" style="color:var(--green)">${cliCount}</div></div>
      <div class="kpi"><div class="kpi-label">Browser SDKs (web-wasm)</div><div class="kpi-val" style="color:var(--purple)">${webCount}</div></div>
      <div class="kpi"><div class="kpi-label">Wasm SIMD128 Enabled</div><div class="kpi-val" style="color:var(--cyan)">${simdCount}</div></div>
      <div class="kpi"><div class="kpi-label">Total Artifactory Size (gz)</div><div class="kpi-val">${fmtSize(totalGz)}</div></div>
    `;

    function filtered() {
      const q = document.getElementById('q').value.trim().toLowerCase();
      const abi = document.getElementById('f-abi').value;
      const tc = document.getElementById('f-tc').value;
      const cat = document.getElementById('f-cat').value;
      return PKGS.filter(p => {
        if (abi !== 'all' && p.abi !== abi) return false;
        if (tc !== 'all' && p.toolchain !== tc) return false;
        if (cat !== 'all' && p.category !== cat) return false;
        if (q && !(p.name + ' ' + p.summary + ' ' + p.category + ' ' + p.toolchain + ' ' + p.license).toLowerCase().includes(q)) return false;
        return true;
      });
    }

    function render() {
      const list = filtered();
      // 1) Folding ABI -> Category -> Packages graph
      const byAbi = {};
      list.forEach(p => {
        byAbi[p.abi] = byAbi[p.abi] || {};
        byAbi[p.abi][p.category] = byAbi[p.abi][p.category] || [];
        byAbi[p.abi][p.category].push(p);
      });
      const treeEl = document.getElementById('tree');
      treeEl.innerHTML = Object.keys(byAbi).sort().map(abi => {
        const catsObj = byAbi[abi];
        const count = Object.values(catsObj).reduce((s, a) => s + a.length, 0);
        const desc = DATA.abis[abi] || '';
        const catBlocks = Object.keys(catsObj).sort().map(cat => {
          const items = catsObj[cat];
          return `
            <details class="node" open style="margin:8px 12px;">
              <summary><span>${cat} (${items.length})</span><span style="font-size:12px;color:var(--muted)">${fmtSize(items.reduce((s,x)=>s+(x.wasm_gz_size||0),0))}</span></summary>
              <div class="chips">
                ${items.map(p => `<span class="chip" title="${p.summary} | ${p.toolchain} | ${p.license}"><strong>${p.name}</strong> <span style="color:var(--muted)">${p.version} · ${fmtSize(p.wasm_gz_size)}</span></span>`).join('')}
              </div>
            </details>`;
        }).join('');
        return `
          <details class="node" open>
            <summary>
              <span><span class="badge abi-${abi}">${abi}</span> &nbsp;${count} packages</span>
              <span style="font-size:12px;color:var(--muted);font-weight:400">${desc}</span>
            </summary>
            <div style="padding:6px 0 10px;background:var(--card);border-top:1px solid var(--border)">${catBlocks}</div>
          </details>`;
      }).join('') || '<div style="padding:20px;color:var(--muted)">No matching packages.</div>';

      // 2) Table
      document.getElementById('tbody').innerHTML = list.map(p => `
        <tr>
          <td><strong class="mono">${p.name}</strong> <span class="mono" style="color:var(--muted)">${p.version}</span><div style="font-size:12px;color:var(--muted)">${p.summary}</div></td>
          <td><span class="badge abi-${p.abi}">${p.abi}</span></td>
          <td>${p.category}</td>
          <td><div class="mono" style="font-size:12px">${p.toolchain}</div><div>${(p.capabilities||[]).map(c=>`<span class="cap">${c}</span>`).join('')}</div></td>
          <td class="mono">${fmtSize(p.wasm_gz_size)}</td>
          <td class="mono" style="font-size:12px">${p.license}</td>
          <td>${p.cli_runnable ? `<button class="copy" onclick="navigator.clipboard.writeText('aot install ${p.name}');this.textContent='Copied!'">aot install ${p.name}</button>` : `<span style="font-size:11px;color:var(--muted)">Web SDK</span>`}</td>
        </tr>`).join('');
    }

    ['q', 'f-abi', 'f-tc', 'f-cat'].forEach(id => document.getElementById(id).addEventListener('input', render));
    document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const v = btn.dataset.view;
      document.getElementById('view-graph').classList.toggle('hide', v !== 'graph');
      document.getElementById('view-table').classList.toggle('hide', v !== 'table');
    }));
    render();
  </script>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--registry", default="registry/packages.json")
    ap.add_argument("--catalog", default="https://github.com/SubhamSubhasisPatra/weblinux-packs/releases/download/aot-v1/catalog.json")
    ap.add_argument("--out", default="docs/index.html")
    args = ap.parse_args()

    with open(args.registry, encoding="utf-8") as f:
        reg = json.load(f)

    live = load_live_catalog(args.catalog)
    merged_pkgs = []
    for p in reg["packages"]:
        item = dict(p)
        lp = live.get(p["name"])
        if lp:
            item["wasm_gz_size"] = lp.get("wasm_gz_size", 0)
            item["wasm_raw_size"] = lp.get("wasm_raw_size", 0)
        merged_pkgs.append(item)

    payload = {
        "schema_version": reg["schema_version"],
        "release_tag": reg["release_tag"],
        "abis": reg.get("abis", {}),
        "packages": merged_pkgs,
    }
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    html = HTML_TEMPLATE.replace("__DATA_JSON__", json.dumps(payload))
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"Generated {args.out} ({len(merged_pkgs)} packages, {len(html)/1024:.1f} KiB)")


if __name__ == "__main__":
    main()
