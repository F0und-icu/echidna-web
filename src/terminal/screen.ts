import type {Terminal} from '@xterm/xterm';
import type {OperatorTerminal,TerminalConnection,TerminalScreen} from '../../shared/terminal.js';
import {request} from '../api.js';

export async function terminalRequest<T>(body?:object,signal?:AbortSignal) {
  const response=await request('/api/terminals',body?'POST':'GET',body,signal);
  return response.json() as Promise<T>;
}

const theme={
  background:'#112f2c',foreground:'#edf8ee',cursor:'#b6ebbd',selectionBackground:'#36665e',
  black:'#091c1b',green:'#a7e5bc',red:'#ffab8b',yellow:'#eccc91',blue:'#9fc7f9',magenta:'#e1b1d8',cyan:'#74ddd0'
};

export function terminalScreen(host:HTMLElement,observed:(state:OperatorTerminal)=>void,fail:(error:unknown)=>void) {
  type View={id:string;stop:AbortController;lease?:string;terminal?:Terminal;fit?:ResizeObserver;pending:Promise<void>};
  let current:View|undefined;

  function release(){
    if(!current)return;
    const {id,lease,stop,terminal,fit,pending}=current;
    current=undefined;
    stop.abort();fit?.disconnect();terminal?.dispose();host.replaceChildren();
    // Let already typed keys finish on their own connection. No queued
    // character or control ever follows the user into another terminal.
    if(lease)void pending.then(()=>terminalRequest({action:'detach',id,lease}))
      .catch(error=>console.error('Could not detach the previous terminal view.',error));
  }

  async function open(source:TerminalConnection|TerminalScreen){
    release();
    const stop=new AbortController();
    const connection='lease' in source?source:undefined;
    current={id:'terminal' in source?source.terminal.id:source.id,stop,lease:connection?.lease,pending:Promise.resolve()};
    const active=current;
    const script='/assets/terminal/xterm.js',addon='/assets/terminal/fit.js';
    const [{Terminal},{FitAddon}]=await Promise.all([
      import(script) as Promise<typeof import('@xterm/xterm')>,import(addon) as Promise<typeof import('@xterm/addon-fit')>
    ]);
    if(stop.signal.aborted)return;
    const term=active.terminal=new Terminal({theme,disableStdin:true,cursorBlink:false,scrollback:1000,
      fontFamily:'"SFMono-Regular", Menlo, Consolas, monospace',fontSize:13,lineHeight:1.22,allowProposedApi:false});
    const fit=new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    let failed=false;
    function send(payload:object){
      if(!connection||stop.signal.aborted)return;
      active.pending=active.pending.then(async()=>{
        if(failed)return;
        await terminalRequest({ ...connection,...payload });
      }).catch(error=>{
        failed=true;
        if(!stop.signal.aborted)fail(error);
        else console.error('Input failed in the previous terminal view.',error);
      });
    }
    if(connection){
      term.onResize(({cols,rows})=>send({action:'resize',cols,rows}));
      term.onData(text=>{
        if(!term.options.disableStdin&&document.activeElement===term.textarea)send({action:'write',text});
      });
    }
    active.fit=new ResizeObserver(()=>{if(host.clientWidth&&host.clientHeight)fit.fit();});
    active.fit.observe(host);fit.fit();
    let after=0,initial=true;
    while(!stop.signal.aborted){
      const reply:TerminalScreen='terminal' in source?source:
        await terminalRequest({action:'read',...source,after},AbortSignal.any([stop.signal,AbortSignal.timeout(8000)]));
      if(stop.signal.aborted)return;
      if(reply.start>after||(!reply.terminal.reserved&&after>0))term.reset();
      after=reply.next;
      if(reply.data)await new Promise<void>(resolve=>term.write(Uint8Array.from(atob(reply.data),c=>c.charCodeAt(0)),resolve));
      if(stop.signal.aborted)return;
      observed(reply.terminal);
      if(!connection||reply.terminal.state!=='live'){
        term.options.disableStdin=true;term.options.cursorBlink=false;term.blur();
        if(!reply.terminal.reserved)active.lease=undefined;
        return;
      }
      if(initial){
        initial=false;
        term.options.disableStdin=false;
        term.options.cursorBlink=!matchMedia('(prefers-reduced-motion: reduce)').matches;
        term.focus();
      }
    }
  }
  function display(source:TerminalConnection|TerminalScreen) {
    const opening=open(source),owner=current;
    void opening.catch(error=>{if(owner===current&&current)fail(error);});
  }
  function interrupt(){
    if(!current?.lease||!current.terminal||current.terminal.options.disableStdin)return;
    current.terminal.focus();
    current.terminal.input('\x03');
  }
  return {display,release,interrupt,selected:()=>current?.id};
}
