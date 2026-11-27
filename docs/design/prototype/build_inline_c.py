import base64, json, sys, pathlib
D = pathlib.Path(sys.argv[1])
js = (D/'map.js').read_text(encoding='utf-8')
old = """  const [world, meta, buf] = await Promise.all([
    fetch('world.json').then(r => r.json()),
    fetch('data/slo-height.json').then(r => r.json()),
    fetch('data/slo-height.bin').then(r => r.arrayBuffer()),
  ]);"""
new = """  const world = window.__WORLD__, meta = window.__HMETA__;
  const bin = atob(window.__HBIN__); const buf = new ArrayBuffer(bin.length); const u8 = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);"""
assert old in js, 'fetch block not found'
js = js.replace(old, new).replace('export async function start', 'async function start') + '\nstart();\n'
css = (D/'map.css').read_text(encoding='utf-8')
world = (D/'world.json').read_text(encoding='utf-8')
meta = (D/'data'/'slo-height.json').read_text(encoding='utf-8')
b64 = base64.b64encode((D/'data'/'slo-height.bin').read_bytes()).decode()
src = (D/'demo-c.dev.html').read_text(encoding='utf-8')
src = src.replace('<link rel="stylesheet" href="map.css">', '<style>\n' + css + '\n</style>')
data = '<script>window.__WORLD__=' + world + ';window.__HMETA__=' + meta + ';window.__HBIN__="' + b64 + '";</script>'
src = src.replace("<script type=\"module\">import { start } from './map.js'; start();</script>", data + '\n<script type="module">\n' + js + '\n</script>')
assert 'map.js' not in src and 'map.css' not in src
(D/'demo-c.html').write_text(src, encoding='utf-8')
print('ok', len(src)//1024, 'KB')
