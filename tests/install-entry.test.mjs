import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const entry = fileURLToPath(new URL('../scripts/install.sh', import.meta.url));
const upstream = 'https://raw.githubusercontent.com/F0und-icu/echidna-agent/main/scripts/install-workbench.sh';

async function fixture(t, downloadStatus = 0, installStatus = 0) {
  const root = await mkdtemp(join(tmpdir(), 'echidna install entry-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const bin = join(root, 'bin');
  const temporary = join(root, 'temporary');
  await mkdir(bin);
  await mkdir(temporary);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    TMPDIR: temporary,
    CURL_ARGUMENTS: join(root, 'curl-arguments'),
    DOWNLOAD_BODY: join(root, 'upstream.sh'),
    DOWNLOAD_STATUS: String(downloadStatus),
    INSTALL_ARGUMENTS: join(root, 'install-arguments'),
    INSTALL_STATUS: String(installStatus),
  };
  await writeFile(join(bin, 'curl'), `#!/usr/bin/env bash
set -eu
printf '%s\\0' "$@" > "$CURL_ARGUMENTS"
cp "$DOWNLOAD_BODY" "$4"
exit "$DOWNLOAD_STATUS"
`, {mode: 0o755});
  await writeFile(env.DOWNLOAD_BODY, `#!/usr/bin/env bash
set -eu
printf '%s\\0' "$@" > "$INSTALL_ARGUMENTS"
printf 'installer stdout\\n'
printf 'installer stderr\\n' >&2
exit "$INSTALL_STATUS"
`);
  return {env, temporary, run: args => spawnSync('bash', [entry, ...args], {env, encoding: 'utf8'})};
}

async function argumentsAt(path) {
  return (await readFile(path, 'utf8')).split('\0').slice(0, -1);
}

test('Web install entry forwards exact arguments and cleans up the downloaded installer', async t => {
  const {env, temporary, run} = await fixture(t);
  const args = ['--prefix', '/a path/Echidna', '--bin-dir', '/another path/bin', '--harness-ref', 'main', '--web-ref', 'v1.0'];
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'installer stdout\n');
  assert.equal(result.stderr, 'installer stderr\n');
  assert.deepEqual(await argumentsAt(env.INSTALL_ARGUMENTS), args);
  const curlArgs = await argumentsAt(env.CURL_ARGUMENTS);
  assert.deepEqual(curlArgs.slice(0, 3), ['-fsSL', upstream, '-o']);
  assert.equal(curlArgs.length, 4);
  assert.ok(curlArgs[3].startsWith(join(temporary, 'echidna-install.')));
  assert.deepEqual(await readdir(temporary), []);
});

test('failed downloads do not execute partial scripts and retain their exit status', async t => {
  const {env, temporary, run} = await fixture(t, 22);
  const result = run(['--help']);
  assert.equal(result.status, 22);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.equal(existsSync(env.INSTALL_ARGUMENTS), false);
  assert.deepEqual(await readdir(temporary), []);
});

test('upstream installer failures remain visible and clean up the download', async t => {
  const {temporary, run} = await fixture(t, 0, 17);
  const result = run(['--help']);
  assert.equal(result.status, 17);
  assert.equal(result.stdout, 'installer stdout\n');
  assert.equal(result.stderr, 'installer stderr\n');
  assert.deepEqual(await readdir(temporary), []);
});
