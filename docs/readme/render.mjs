// Rebuild the README animations from their SVG sources. Requires Chromium and ffmpeg.
// node docs/readme/render.mjs --chrome /path/to/chrome
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {parseArgs,promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const {values,positionals}=parseArgs({options:{chrome:{type:'string'}},allowPositionals:true});
if(!values.chrome)throw new Error('Pass --chrome /path/to/chrome.');
const folder=dirname(fileURLToPath(import.meta.url));
const names=positionals.length?positionals:['banner','architecture','architecture-mobile'];
const run=promisify(execFile),browser=await chromium.launch({executablePath:values.chrome});
const frames=96,fps=12;
try {
  for(const name of names){
    if(!['banner','architecture','architecture-mobile'].includes(name))throw new Error('Unknown README asset: '+name);
    const source=await readFile(join(folder,name+'.svg'),'utf8');
    const stage=await mkdtemp(join(tmpdir(),'echidna-readme-frames-'));
    const page=await browser.newPage({deviceScaleFactor:1});
    try {
      await page.setContent('<!doctype html><style>html,body{margin:0;overflow:hidden;background:#131318}svg{display:block}</style>'+source);
      const size=await page.evaluate(()=>{
        const svg=document.querySelector('svg');svg.pauseAnimations();svg.setCurrentTime(0);
        return {width:svg.viewBox.baseVal.width,height:svg.viewBox.baseVal.height};
      });
      await page.setViewportSize(size);
      await page.evaluate(()=>document.fonts.ready);
      for(let frame=0;frame<frames;frame++){
        await page.evaluate(t=>{document.querySelector('svg').setCurrentTime(t);},frame/fps);
        const png=await page.screenshot({type:'png'});
        await writeFile(join(stage,String(frame).padStart(3,'0')+'.png'),png);
        if(frame===0)await writeFile(join(folder,name+'-still.png'),png);
      }
      await run('ffmpeg',['-hide_banner','-loglevel','error','-y','-framerate',String(fps),'-i',join(stage,'%03d.png'),
        '-filter_complex','[0:v]split[a][b];[a]palettegen=max_colors=160:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
        '-loop','0',join(folder,name+'.gif')]);
      console.log('Rendered '+name+': '+size.width+'×'+size.height+', 8s / '+frames+' frames.');
    }finally{await page.close();await rm(stage,{recursive:true,force:true});}
  }
}finally{await browser.close();}
