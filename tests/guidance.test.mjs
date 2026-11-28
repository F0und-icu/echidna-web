import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {startDemo} from '../dist/server/demo/project.js';
import {BadRequest, Conflict} from '../dist/server/errors.js';
import {GuidanceFiles} from '../dist/server/storage/guidance.js';

const manifest = [
  'schema_version = 1', 'id = "editor"', 'name = "Writing editor"', '',
  '[instructions]', 'persona_file = "persona.md"', 'work_file = "work.md"',
  'method_files = ["notes/style.md"]', '',
  '[context]', 'personal = "none"', 'project = "none"', 'memory = "none"', '', '[tools]', '',
].join('\n');
const groups = {
  domains:['source', 'web', 'mobile', 'binary'],
  phases:['mapping', 'hypothesis', 'experiment', 'verification', 'evidence_curation'],
};

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'echidna-guidance-test-')));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const config = join(root, 'config', 'current.toml');
  mkdirSync(dirname(config));
  function create(name, file = 'agent.toml') {
    const dir = join(root, name);
    mkdirSync(join(dir, 'notes'), {recursive:true});
    writeFileSync(join(dir, file), manifest);
    for (const path of ['persona.md', 'work.md', 'notes/style.md', 'unlisted.md']) {
      writeFileSync(join(dir, path), '# Writing notes\n', {mode:0o640});
    }
    return dir;
  }
  function select(path) { writeFileSync(config, 'agent_definition = ' + JSON.stringify(path) + '\n'); }
  const dir = create('writer');
  select('../writer');
  return {root, config, dir, create, select, files:new GuidanceFiles(config)};
}

function entry(files, group) {
  return files.list().documents.find(doc => doc.group === group);
}

test('uses the original config and declared Markdown, supporting directories and named manifests', t => {
  const {files, dir, select, create} = fixture(t);
  const original = files.list();
  assert.equal(original.name, 'Writing editor');
  assert.equal(original.builtin, false);
  assert.deepEqual(original.research,{enabled:false,domain:null,phase:null});
  assert.deepEqual(original.rsi, {source:join(dir,'agent.toml'),enabled:false,persona:false,methods:false,improvement:false,fixedRulesFile:null});
  assert.deepEqual(original.documents.map(doc => [doc.group, doc.path]), [
    ['persona','persona.md'], ['work','work.md'], ['methods','notes/style.md'],
  ]);
  assert.throws(() => files.read('../writer/unlisted.md'), BadRequest);
  const method = entry(files, 'methods');
  assert.equal(files.read(method.id).text, readFileSync(join(dir, method.path), 'utf8'));
  create('other', 'definition.toml');
  select('../other/definition.toml');
  assert.notEqual(entry(files, 'methods').id, method.id);
  assert.throws(() => files.read(method.id), BadRequest);
  assert.throws(() => files.save(method.id, 'Draft.', 'stale'), Conflict);
  select('../writer/agent.toml');
  assert.deepEqual(files.list(), original);

  writeFileSync(join(dir, 'agent.toml'), manifest.replace('"notes/style.md"', '"private.txt"'));
  writeFileSync(join(dir, 'private.txt'), 'Separate text');
  assert.deepEqual(files.list().documents.map(doc => doc.group), ['persona', 'work']);
});

test('maps declared domain and phase keys, methods and fixed rules to editable documents', t => {
  const {files, dir} = fixture(t);
  let text = manifest + '\n[rsi]\npersona = true\nmethods = true\nimprovement = true\nfixed_rules_file = "fixed.md"\n'
    + '\n[research]\ndomain = "source"\nphase = "mapping"\n';
  writeFileSync(join(dir, 'fixed.md'), 'Keep the heading.\n');
  for (const [group, keys] of Object.entries(groups)) {
    text += '\n[research.' + (group === 'phases' ? 'phase' : 'domain') + '_prompt_files]\n';
    for (const key of keys) {
      text += key + ' = "notes/' + key + '.md"\n';
      writeFileSync(join(dir, 'notes', key + '.md'), '# Draft ' + key + '\n');
    }
  }
  writeFileSync(join(dir, 'agent.toml'), text);
  const docs = files.list().documents;
  assert.deepEqual(files.list().research,{enabled:true,domain:'source',phase:'mapping'});
  assert.deepEqual(files.list().rsi, {source:join(dir,'agent.toml'),enabled:true,persona:true,methods:true,improvement:true,fixedRulesFile:'fixed.md'});
  assert.deepEqual(docs.filter(doc => doc.group === 'domains').map(doc => doc.label), ['Source', 'Web', 'Mobile', 'Binary']);
  assert.equal(docs.filter(doc => doc.group === 'phases').length, 5);
  for (const {id, path} of docs) {
    const current = files.read(id);
    const next = 'Review the draft.\r\n';
    assert.deepEqual(files.save(id, next, current.revision), files.read(id));
    assert.equal(readFileSync(join(dir, path), 'utf8'), next);
  }
  assert.equal(readFileSync(join(dir, 'agent.toml'), 'utf8'), text);
  writeFileSync(join(dir,'agent.toml'),text.replaceAll('.md','.txt'));
  assert.deepEqual(files.list().research,{enabled:true,domain:'source',phase:'mapping'},'Research state does not depend on Markdown filename extensions');
  assert.equal(files.list().documents.length,0);
});

test('preserves bytes and permissions with an atomic save and rejects stale disk, binding and remapped files', t => {
  const {files, dir} = fixture(t);
  const {id, path} = entry(files, 'work'), disk = join(dir, path);
  const initial = files.read(id), inode = statSync(disk).ino;
  const text = '\ufeff# 草稿\r\n\r\nUpdated text  \r\n';
  const next = files.save(id, text, initial.revision);
  assert.deepEqual(files.read(id), next);
  assert.deepEqual(readFileSync(disk), Buffer.from(text));
  assert.equal(statSync(disk).mode & 0o777, 0o640);
  assert.notEqual(statSync(disk).ino, inode);
  assert.deepEqual(files.save(id, next.text, next.revision), next);
  assert.throws(() => files.save(id, 'Changed in another tab.', initial.revision), Conflict);
  writeFileSync(disk, '# Changed on disk');
  assert.throws(() => files.save(id, next.text, next.revision), Conflict);
  const current = files.read(id);
  writeFileSync(join(dir, 'agent.toml'), manifest + '\n# Edited manifest\n');
  assert.throws(() => files.save(id, next.text, current.revision), Conflict);
  const newer = files.read(id);
  writeFileSync(join(dir, 'agent.toml'), manifest.replace('work_file = "work.md"', 'work_file = "unlisted.md"'));
  assert.throws(() => files.save(id, next.text, newer.revision), Conflict);
  assert.equal(readFileSync(disk, 'utf8'), current.text);
  assert.equal(readFileSync(join(dir, 'unlisted.md'), 'utf8'), initial.text);
});

test('rejects path traversal, escaping symlinks and Markdown aliases to other file types', t => {
  const {files, root, dir, select} = fixture(t);
  const {id, path} = entry(files, 'methods');
  const saved = files.read(id);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'style.md'), 'Keep private.');
  renameSync(join(dir,'notes'), join(dir,'moved'));
  symlinkSync(outside, join(dir,'notes'));
  assert.throws(() => files.read(id), /inside/);
  assert.throws(() => files.save(id, 'New text.', saved.revision), /inside/);
  assert.equal(readFileSync(join(outside,'style.md'), 'utf8'), 'Keep private.');
  unlinkSync(join(dir,'notes'));
  symlinkSync('moved', join(dir,'notes'));
  assert.deepEqual(files.read(id).text, saved.text);
  unlinkSync(join(dir,path));
  symlinkSync('../agent.toml', join(dir,path));
  assert.throws(() => files.read(id), /Markdown/);
  writeFileSync(join(dir,'agent.toml'), manifest.replace('notes/style.md', '../outside/style.md'));
  assert.throws(() => files.list(), /relative resource path/);
  copyFileSync(join(dir,'agent.toml'), join(outside,'agent.toml'));
  unlinkSync(join(dir,'agent.toml'));
  symlinkSync(join(outside,'agent.toml'), join(dir,'agent.toml'));
  assert.throws(() => files.list(), /inside/);
  select('../writer/agent.toml');
  assert.throws(() => files.list(), /inside/);
});

test('retains source after read-only, invalid UTF-8, empty and byte-limit failures, including repeated slots', t => {
  const {files, dir} = fixture(t);
  const {id, path} = entry(files, 'methods'), disk = join(dir,path);
  const doc = files.read(id);
  for (const text of ['\r\n  ', '\ud800', '大'.repeat(22_000)]) {
    assert.throws(() => files.save(id, text, doc.revision), BadRequest);
  }
  chmodSync(disk, 0o400);
  assert.throws(() => files.save(id, 'Edit.', doc.revision), /read-only|EACCES/);
  chmodSync(disk, 0o640);
  assert.deepEqual(files.read(id), doc);
  writeFileSync(join(dir, 'agent.toml'), manifest.replace('"notes/style.md"', Array(5).fill('"notes/style.md"').join(', ')));
  const revision = files.read(id).revision;
  assert.throws(() => files.save(id, 'a'.repeat(54_000), revision), /together exceed/);
  assert.equal(readFileSync(disk, 'utf8'), doc.text);
  assert.deepEqual(readdirSync(join(dir,'notes')), ['style.md']);
  writeFileSync(disk, Buffer.from([0xff]));
  assert.throws(() => files.read(id), /UTF-8/);
});

test('installed CLI reads a saved writing definition and exports read-only built-in guidance offline',
  {skip:process.env.ECHIDNA_BIN ? false : 'Set ECHIDNA_BIN for the native template and loader.'}, async t => {
    const binary = process.env.ECHIDNA_BIN, demo = await startDemo(binary);
    t.after(() => demo.close());
    const files = new GuidanceFiles(demo.config, binary);
    const doc = files.read(entry(files, 'work').id);
    files.save(doc.id, 'Review the latest field notes.\n', doc.revision);
    execFileSync(binary, ['--config', demo.config, 'agent', 'check', join(demo.root, 'writer')], {cwd:demo.project, stdio:'ignore'});
    writeFileSync(demo.config, readFileSync(demo.config, 'utf8').replace('agent_definition = "./writer"', ''));
    const catalog = files.list();
    assert.equal(catalog.builtin, true);
    assert.equal(catalog.documents.filter(doc => doc.group === 'domains').length, 4);
    assert.equal(catalog.documents.filter(doc => doc.group === 'phases').length, 5);
    const builtin = files.read(catalog.documents[0].id);
    assert.ok(builtin.text.length > 0);
    assert.deepEqual(files.list(), catalog);
    assert.throws(() => files.save(builtin.id, 'Changed.', builtin.revision), /read-only/);
  });
