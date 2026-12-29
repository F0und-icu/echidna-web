import {copyFile,mkdir} from 'node:fs/promises';

await mkdir('public/assets/terminal',{recursive:true});
for(const [source,output] of [
  ['markdown-it/dist/browser/markdown-it.esm.min.mjs','guidance/markdown-it.js'],
  ['@xterm/xterm/lib/xterm.mjs','terminal/xterm.js'],
  ['@xterm/xterm/css/xterm.css','terminal/xterm.css'],
  ['@xterm/xterm/LICENSE','terminal/xterm-LICENSE.txt'],
  ['@xterm/addon-fit/LICENSE','terminal/fit-LICENSE.txt'],
  ['@xterm/addon-fit/lib/addon-fit.mjs','terminal/fit.js']
])await copyFile('node_modules/'+source,'public/assets/'+output);
