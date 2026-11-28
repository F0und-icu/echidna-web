import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import koffi from 'koffi';
import {BadRequest,Conflict} from '../dist/server/errors.js';
import {Memory,memoryPath,memoryScope} from '../dist/server/storage/memory.js';

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'echidna-memory-documents-'))),control=join(root,'.echidna');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(control);writeFileSync(join(control,'project.toml'),'project_id = "fixture"\n');
  const put=(path,text)=>{
    const destination=join(control,'memory',path);
    mkdirSync(join(destination,'..'),{recursive:true});writeFileSync(destination,text);
    return destination;
  };
  return {root,control,put,memory:new Memory(root,128)};
}

test('missing memory remains uncreated; a notes-only scope lists its actual documents',t=>{
  const {root,control,put,memory}=fixture(t);
  const missing=memory.read('project',null,'project');
  assert.deepEqual(missing.documents,[]);assert.equal(missing.path,'core.md');
  assert.ok(missing.available&&missing.writable&&!missing.present);
  assert.equal(missing.revision,createHash('sha256').update(join(root,'memory')+'\0-').digest('hex'));
  assert.equal(existsSync(join(control,'memory')),false);
  put('notes/checks.md','# Checks\n\nThe result was verified.');
  const core=memory.read('project',null,'project');
  assert.deepEqual(core.documents,['notes/checks.md']);assert.equal(core.revision,missing.revision);
  assert.ok(core.available&&core.writable&&!core.present);
  const note=memory.read('project',null,'project','notes/checks.md');
  assert.equal(note.path,'notes/checks.md');assert.equal(note.text,'# Checks\n\nThe result was verified.');
  assert.ok(note.available&&note.present&&!note.writable);
  assert.equal(existsSync(join(control,'memory/core.md')),false);
});

test('document listings include only supported files in stable order and refresh after external edits',t=>{
  const {control,put,memory}=fixture(t);
  for(const path of ['notes/z.md','failed-paths.md','notes/A.md','core.md','decisions.md','notes/a-1_2.md'])put(path,path);
  for(const path of ['notes/.md','notes/中文.md','notes/readme.txt','notes/nested/hidden.md','other.md'])put(path,'ignored');
  const first=memory.read('project',null,'project','notes/z.md');
  assert.deepEqual(first.documents,['core.md','decisions.md','failed-paths.md','notes/A.md','notes/a-1_2.md','notes/z.md']);
  unlinkSync(join(control,'memory/notes/A.md'));put('notes/new.md','fresh');put('notes/z.md','edited');
  const next=memory.read('project',null,'project','notes/z.md');
  assert.deepEqual(next.documents,['core.md','decisions.md','failed-paths.md','notes/a-1_2.md','notes/new.md','notes/z.md']);
  assert.equal(next.text,'edited');assert.notEqual(next.revision,first.revision);
  const missing=memory.read('project',null,'project','notes/A.md');
  assert.deepEqual(missing.documents,next.documents);assert.equal(missing.path,'notes/A.md');
  assert.ok(!missing.available&&!missing.present&&!missing.writable);assert.equal(missing.text,'');
});

test('project and Agent document lists stay isolated and revisions bind the selected path',t=>{
  const {put,memory}=fixture(t);
  put('notes/project.md','project');put('agents/one/notes/one.md','same');put('agents/two/notes/two.md','same');
  put('agents/one/decisions.md','same');
  assert.deepEqual(memory.read('project','one','agent').documents,['notes/project.md']);
  const one=memory.read('agent','one','agent','notes/one.md');
  assert.deepEqual(one.documents,['decisions.md','notes/one.md']);assert.equal(one.text,'same');
  const two=memory.read('agent','two','agent','notes/two.md');
  assert.deepEqual(two.documents,['notes/two.md']);assert.notEqual(one.revision,two.revision);
  assert.notEqual(one.revision,memory.read('agent','one','agent','decisions.md').revision);
  assert.equal(memory.read('agent','two','agent','notes/one.md').available,false);
  const unbound=memory.read('agent',null,'project','decisions.md');
  assert.equal(unbound.path,'decisions.md');assert.deepEqual(unbound.documents,[]);
  assert.ok(!unbound.available&&!unbound.writable);
});

test('non-core documents do not inherit the Core size limit or read unselected document bodies',t=>{
  const {put,memory}=fixture(t);
  const text='# Full record\n'+'Detailed evidence.\n'.repeat(300);
  put('core.md','x'.repeat(129));put('notes/large.md',text);put('notes/invalid.md',Buffer.from([0xff]));
  const large=memory.read('project',null,'project','notes/large.md');
  assert.equal(large.text,text);assert.deepEqual(large.documents,['core.md','notes/invalid.md','notes/large.md']);
  assert.throws(()=>memory.read('project',null,'project'),/128 UTF-8 bytes/);
  assert.throws(()=>memory.read('project',null,'project','notes/invalid.md'),/valid UTF-8/);
});

test('document path validation rejects traversal, nesting and unsupported names before filesystem access',t=>{
  const {control,memory}=fixture(t);
  assert.equal(memoryPath(),'core.md');assert.equal(memoryScope('project'),'project');assert.equal(memoryScope('agent'),'agent');
  for(const path of ['',null,1,[],{},'../core.md','/core.md','notes/.md','notes/../core.md','notes/nested/file.md',
    'notes/note.md/','notes/中文.md','notes/note.MD','notes/note.txt','notes/note.md\0','notes\\note.md','other.md']) {
    assert.throws(()=>memory.read('project',null,'project',path),BadRequest,String(path));
  }
  for(const scope of [undefined,null,'','other',[]])assert.throws(()=>memoryScope(scope),BadRequest);
  assert.equal(existsSync(join(control,'memory')),false);
});

test('enumeration and reads reject symlinked notes directories and matching file candidates',t=>{
  const {root,control,put,memory}=fixture(t);
  const external=join(root,'external');mkdirSync(external);writeFileSync(join(external,'private.md'),'private');
  put('core.md','core');const notes=join(control,'memory/notes');symlinkSync(external,notes);
  assert.throws(()=>memory.read('project',null,'project'),BadRequest);
  assert.throws(()=>memory.read('project',null,'project','notes/private.md'),BadRequest);
  unlinkSync(notes);mkdirSync(notes);
  for(const path of ['decisions.md','notes/linked.md']) {
    const link=join(control,'memory',path);symlinkSync(join(external,'private.md'),link);
    assert.throws(()=>memory.read('project',null,'project'),BadRequest);
    assert.throws(()=>memory.read('project',null,'project',path),BadRequest);
    unlinkSync(link);
  }
  mkdirSync(join(notes,'directory.md'));
  assert.throws(()=>memory.read('project',null,'project'),/regular file/);
  assert.equal(readFileSync(join(external,'private.md'),'utf8'),'private');
});

test('FIFO document candidates fail without blocking or mutating Core Memory',t=>{
  const {control,put,memory}=fixture(t);put('core.md','original');
  const revision=memory.read('project',null,'project').revision;
  mkdirSync(join(control,'memory/notes'));
  const mkfifo=koffi.load(null).func('int mkfifo(const char *, unsigned int)');
  assert.equal(mkfifo(join(control,'memory/notes/pipe.md'),0o600),0);
  assert.throws(()=>memory.read('project',null,'project'),/regular file/);
  assert.throws(()=>memory.write('project',null,'project','replacement',revision),/regular file/);
  assert.equal(readFileSync(join(control,'memory/core.md'),'utf8'),'original');
});

test('Core writes preserve revision compatibility, keep notes, and add only the newly created Core file',t=>{
  const {root,control,put,memory}=fixture(t);put('notes/evidence.md','evidence');
  const first=memory.read('project',null,'project');
  const saved=memory.write('project',null,'project','core',first.revision);
  assert.equal(saved.path,'core.md');assert.deepEqual(saved.documents,['core.md','notes/evidence.md']);
  assert.equal(saved.revision,createHash('sha256').update(join(root,'memory')+'\0+core').digest('hex'));
  assert.deepEqual(saved,memory.read('project',null,'project'));
  assert.throws(()=>memory.write('project',null,'project','overwrite',first.revision),Conflict);
  assert.equal(readFileSync(join(control,'memory/notes/evidence.md'),'utf8'),'evidence');
});

test('legacy control directories expose the same note files without creating modern control storage',t=>{
  const {root,control,put,memory}=fixture(t);put('notes/legacy.md','legacy');
  renameSync(control,join(root,'.cyber-agent'));
  const note=memory.read('project',null,'project','notes/legacy.md');
  assert.equal(note.text,'legacy');assert.deepEqual(note.documents,['notes/legacy.md']);
  assert.equal(existsSync(control),false);
});
