import type {Terminal} from '@xterm/xterm';
import type {TerminalReport} from '../../shared/terminal.js';
import {icon,node} from '../dom.js';

const theme={
  background:'#102624',foreground:'#e2efeb',cursor:'#a7f1cb',selectionBackground:'#365d56',
  black:'#091c1b',green:'#a7e5bc',red:'#ffab8b',yellow:'#eccc91',blue:'#9fc7f9',magenta:'#e1b1d8',cyan:'#74ddd0'
};

export function terminalScreen(host:HTMLElement) {
  let terminal:Terminal|undefined,fit:ResizeObserver|undefined,offset=0;
  const latest=node('button','term-action term-latest');
  latest.type='button';
  latest.title='Latest output';
  latest.setAttribute('aria-label',latest.title);
  latest.append(icon('down'),node('span','',latest.title));
  latest.hidden=true;
  latest.onclick=()=>terminal?.scrollToBottom();

  function release(){
    fit?.disconnect();terminal?.dispose();host.replaceChildren();
    terminal=undefined;fit=undefined;offset=0;latest.hidden=true;
  }

  async function display(view:NonNullable<TerminalReport['preview']>,signal:AbortSignal){
    if(!terminal){
      const script='/assets/terminal/xterm.js',addon='/assets/terminal/fit.js';
      const [{Terminal},{FitAddon}]=await Promise.all([
        import(script) as Promise<typeof import('@xterm/xterm')>,import(addon) as Promise<typeof import('@xterm/addon-fit')>
      ]);
      if(signal.aborted)return;
      const term=terminal=new Terminal({theme,disableStdin:true,cursorBlink:false,scrollback:1000,
        fontFamily:'"SFMono-Regular", Menlo, Consolas, monospace',fontSize:13,lineHeight:1.22});
      const addonFit=new FitAddon();
      term.loadAddon(addonFit);
      term.open(host);
      term.onScroll(()=>{
        const {viewportY,baseY}=term.buffer.active;
        latest.hidden=viewportY===baseY;
      });
      // Fitting only changes the viewer. A browser must never resize the Agent's PTY.
      fit=new ResizeObserver(()=>{if(host.clientWidth&&host.clientHeight)addonFit.fit();});
      fit.observe(host);addonFit.fit();
    }
    if(view.start!==offset)terminal.reset();
    if(view.data)terminal.write(Uint8Array.from(atob(view.data),c=>c.charCodeAt(0)));
    offset=view.next;
  }
  return {display,release,latest,offset:()=>offset};
}
