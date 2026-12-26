import {fstatSync,mkdirSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {Conflict} from '../errors.js';
import {ProjectFiles} from '../storage/project-files.js';
import {AccessLost} from '../storage/operator-scope.js';

// Nonblocking OS locks count concurrent workbench processes too. A crash
// releases locks without guessing whether an idle terminal is disposable.
function slots(scope:string,reserve:boolean) {
  const files=new ProjectFiles();
  // GUI and shell launches may use different temporary directories.
  const root=join(realpathSync(homedir()),'.local/state/echidna-web/terminal-slots');
  mkdirSync(root,{mode:0o700,recursive:true});
  try {
    const directory=files.directory(root),info=fstatSync(directory);
    if(info.uid!==process.geteuid!()||(info.mode&0o077)!==0)throw new AccessLost();
    function available(prefix:string,limit:number) {
      let count=0;
      for(let i=0;i<limit;i++) {
        if(files.tryTerminalSlot(directory,prefix+'-'+i)){
          count++;
          if(reserve)break;
        }
      }
      return count;
    }
    const projectFree=available(scope,2),globalFree=available('global',4);
    if(reserve&&(!projectFree||!globalFree))
      throw new Conflict('All '+(!projectFree?'project':'local')+' terminal slots are in use. Close a terminal explicitly or cancel.');
    return {projectFree,globalFree,files};
  }catch(error){files.close();throw error;}
}
export function reserve(scope:string) {return slots(scope,true).files;}
export function remaining(scope:string) {
  const {projectFree,globalFree,files}=slots(scope,false);
  files.close();
  return {projectFree,globalFree};
}
