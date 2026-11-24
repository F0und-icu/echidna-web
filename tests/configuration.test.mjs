import assert from 'node:assert/strict';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {startDemo} from '../dist/server/demo/project.js';
import {BadRequest, Conflict} from '../dist/server/errors.js';
import {ConfigurationFile} from '../dist/server/storage/configuration.js';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'echidna-config-')));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const dir = join(root, 'configuration'), project = join(root, 'project');
  mkdirSync(dir);
  mkdirSync(project);
  const path = join(dir, 'selected.toml'), binary = join(root, 'doctor.cjs');
  writeFileSync(path, 'value = 1\n', {mode:0o600});
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const [flag, candidate, command] = process.argv.slice(2);
if (flag !== '--config' || command !== 'doctor' || process.cwd() !== ${JSON.stringify(project)}
    || path.dirname(candidate) !== ${JSON.stringify(dir)} || candidate === ${JSON.stringify(path)}
    || (fs.statSync(candidate).mode & 0o777) !== 0o600) process.exit(2);
const text = fs.readFileSync(candidate, 'utf8');
if (text.includes('reject_candidate')) { process.stderr.write(text); process.exit(1); }
if (text.includes('edit_during_validation')) fs.writeFileSync(${JSON.stringify(path)}, 'value = "edited elsewhere"');
`, {mode:0o700});
  return {dir, path, file:new ConfigurationFile(path, binary, project)};
}

test('saves the exact TOML bytes by atomic replacement and preserves file mode', async t => {
  const {dir, path, file} = fixture(t);
  chmodSync(path, 0o640);
  assert.deepEqual(file.info(), {path});
  const initial = file.read(), inode = statSync(path).ino;
  const text = '\ufeff# Editable comment\r\nvalue  =  "测试"  # untouched formatting\r\n';
  const saved = await file.save(text, initial.revision);
  assert.notEqual(saved.revision, initial.revision);
  assert.deepEqual(saved, file.read());
  assert.equal(saved.text, text);
  assert.deepEqual(readFileSync(path), Buffer.from(text));
  assert.notEqual(statSync(path).ino, inode);
  assert.equal(statSync(path).mode & 0o777, 0o640);
  assert.deepEqual(readdirSync(dir), ['selected.toml']);
});

test('invalid UTF-8, syntax or native validation preserves the source and redacts diagnostics', async t => {
  const {dir, path, file} = fixture(t);
  const initial = file.read(), secret = 'fixture-inline-sensitive';
  await assert.rejects(file.save('value = "\ud800"', initial.revision), /UTF-8/);
  await assert.rejects(file.save('# header\napi_key = "' + secret, initial.revision), error =>
    error instanceof BadRequest && /line 2/.test(error.message) && !error.message.includes(secret));
  await assert.rejects(file.save('reject_candidate = "' + secret + '"', initial.revision), error =>
    error instanceof BadRequest && /doctor/.test(error.message) && !error.message.includes(secret));
  assert.deepEqual(file.read(), initial);
  assert.deepEqual(readdirSync(dir), ['selected.toml']);
  writeFileSync(path, Buffer.from([0xff]));
  assert.throws(() => file.read(), /UTF-8/);
});

test('concurrent saves, external edits during doctor, and read-only files protect the existing version', async t => {
  const {dir, path, file} = fixture(t);
  const initial = file.read();
  const results = await Promise.allSettled(['value = 2', 'value = 3'].map(text => file.save(text, initial.revision)));
  const saved = results.filter(result => result.status === 'fulfilled');
  assert.equal(saved.length, 1);
  assert.ok(results.find(result => result.status === 'rejected').reason instanceof Conflict);
  assert.deepEqual(file.read(), saved[0].value);
  await assert.rejects(file.save('edit_during_validation = true', saved[0].value.revision), Conflict);
  assert.equal(file.read().text, 'value = "edited elsewhere"');
  chmodSync(path, 0o400);
  await assert.rejects(file.save('value = "new"', file.read().revision), /read-only|EACCES/);
  assert.equal(file.read().text, 'value = "edited elsewhere"');
  assert.equal(statSync(path).mode & 0o777, 0o400);
  assert.deepEqual(readdirSync(dir), ['selected.toml']);
});

test('Echidna doctor accepts the editable demo configuration and rejects an unknown profile',
  {skip:process.env.ECHIDNA_BIN ? false : 'Set ECHIDNA_BIN to run the native CLI contract.'}, async t => {
    const binary = process.env.ECHIDNA_BIN;
    const demo = await startDemo(binary);
    t.after(() => demo.close());
    const file = new ConfigurationFile(demo.config, binary, demo.project), initial = file.read();
    const saved = await file.save('# Offline editor fixture\n' + initial.text, initial.revision);
    const invalid = saved.text.replace('active_agent_profile = "default"', 'active_agent_profile = "nonexistent"');
    await assert.rejects(file.save(invalid, saved.revision), /doctor rejected/);
    assert.deepEqual(file.read(), saved);
  });
