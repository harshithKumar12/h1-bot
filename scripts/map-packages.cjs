const fs = require('fs');
const path = require('path');
const root = process.argv[2] || '.';
const pkgs = [];
function safeStat(p) { try { return fs.statSync(p); } catch (e) { return null; } }
function scan(dir) {
  let entries;
  try { entries = fs.readdirSync(dir); } catch (e) { return; }
  for (const d of entries) {
    const full = path.join(dir, d);
    const st = safeStat(full);
    if (!st || !st.isDirectory()) continue;
    if (d === 'node_modules' || d === '.git' || d === 'dist' || d === '.next') continue;
    const pf = path.join(full, 'package.json');
    let p = null;
    try { p = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch (e) {}
    if (p && p.name) {
      const ws = [...Object.keys(p.dependencies||{}), ...Object.keys(p.devDependencies||{}), ...Object.keys(p.peerDependencies||{})]
        .filter(k=>k.startsWith('@opencode/'));
      pkgs.push({dir: full, name: p.name, desc: (p.description||'').slice(0,48), private: p.private===false?'pub':'priv', version: p.version, ws: ws.map(x=>x.replace('@opencode/',''))});
    }
    if (d === '.git') continue;
    scan(full);
  }
}
scan(root);
for (const p of pkgs.sort((a,b)=>a.name.localeCompare(b.name))) {
  console.log(`${p.name} | ${p.version} | ${p.private} | ${p.desc} | ws:[${p.ws.join(',')}] | ${p.dir.replace(root+'\\','')}`);
}
console.log(`TOTAL: ${pkgs.length} packages`);
