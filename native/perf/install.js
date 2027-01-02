// SPDX-License-Identifier: GPL-3.0-only
// Optional post-patch for disposable, pinned fullview build trees.
'use strict';
const path = require('path'), fs = require('fs');
function install(root, options) {
  const changes = new Map();
  for (const name of options) {
    if (!['tiles','gpu','vpp'].includes(name)) throw Error('Unknown experiment ' + name);
    const dir = path.join(root,'native',name === 'tiles' ? 'cluster-render' : 'waze-on-cluster');
    const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g,'\n');
    function edit(file, patch) {
      const p = path.join(dir,file);
      let text = changes.has(p) ? changes.get(p) : read(p);
      patch((from,to) => {
        if (!text.includes(from) || text.indexOf(from) !== text.lastIndexOf(from)) throw Error(file+' ambiguous or missing: '+from);
        text = text.replace(from,()=>to);
      });
      changes.set(p,text);
    }
    function copy(file, dest) {
      const p = path.join(dir,dest);
      if (fs.existsSync(p)) throw Error('Use a fresh build tree: '+p);
      changes.set(p,read(path.join(__dirname,name,file)));
    }
    require('./'+name+'/install')(edit,copy);
  }
  for (const [file,text] of changes) fs.writeFileSync(file,text);
}
if (require.main === module) {
  if (process.argv.length < 4) throw Error('Usage: node native/perf/install.js <patched-tree> [tiles] [gpu] [vpp]');
  install(process.argv[2],process.argv.slice(3));
}
module.exports = install;
