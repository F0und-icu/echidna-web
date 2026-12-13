import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {closeSync, constants, fchmodSync, fstatSync, fsync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'smol-toml';
import type {ConfigDocument, ConfigInfo} from '../../shared/configuration.js';
import {parseConfig, rebasePaths} from '../config.js';
import {BadRequest, Conflict, errorMessage} from '../errors.js';

const flush=promisify(fsync);

export class ConfigurationFile {
  constructor(private readonly path: string, private readonly binary: string, private readonly project: string,
              readonly origin = dirname(path)) {}

  info(): ConfigInfo { return {path:this.path}; }

  private snapshot(writable: boolean) {
    const flags = (writable ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const fd = openSync(this.path, flags);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) throw new BadRequest('The selected configuration must be a regular file.');
      if (writable && !(stat.mode & 0o222)) throw new BadRequest('The selected configuration is read-only.');
      const bytes = readFileSync(fd);
      return {bytes, mode:stat.mode, revision:this.revision(bytes)};
    } finally { closeSync(fd); }
  }

  revision(bytes: Buffer): string {
    return createHash('sha256').update(this.path).update('\0').update(bytes).digest('hex');
  }

  read(): ConfigDocument {
    const {bytes, revision} = this.snapshot(false);
    try {
      const text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
      return {...this.info(), text, revision};
    } catch (error) {
      throw new BadRequest('The configuration must contain valid UTF-8 text.', {cause:error});
    }
  }

  private currentMode(revision: string): number {
    const current = this.snapshot(true);
    if (current.revision !== revision) throw new Conflict('Configuration changed on disk. Reload before saving.');
    return current.mode;
  }

  async save(text: string, revision: string, beforeCommit?: () => void): Promise<ConfigDocument> {
    this.currentMode(revision);
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.toString('utf8') !== text) throw new BadRequest('Expected valid UTF-8 configuration text.');
    let config;
    try { config = parseConfig(bytes); }
    catch (error) { throw new BadRequest(errorMessage(error)); }

    // Doctor resolves relative config paths from this file's directory. Its diagnostics may quote secrets.
    const candidate = join(dirname(this.path), '.echidna-config-' + randomUUID() + '.toml');
    const fd = openSync(candidate, 'wx', 0o600);
    try {
      writeFileSync(fd, bytes);
      let native = candidate;
      let nativeFd: number | undefined;
      try {
        if (this.origin !== dirname(this.path)) {
          rebasePaths(config, this.origin);
          native = candidate + '.doctor.toml';
          nativeFd = openSync(native, 'wx', 0o600);
          writeFileSync(nativeFd, stringify(config));
        }
        const child = spawn(this.binary, ['--config', native, 'doctor'], {cwd:this.project, stdio:'ignore'});
        // Doctor reads the completed candidate while it is flushed. Keep
        // both files open until both operations settle, including on error.
        const [doctor, synced]=await Promise.allSettled([once(child,'close'),flush(fd)]);
        if(doctor.status==='rejected')throw doctor.reason;
        const [code, signal] = doctor.value;
        if (signal) throw new Error('Echidna doctor was interrupted by ' + signal + '.');
        if (code !== 0) throw new BadRequest('Echidna doctor rejected the configuration. Check its fields and references.');
        if(synced.status==='rejected')throw synced.reason;
      } finally {
        if (nativeFd !== undefined) { closeSync(nativeFd); unlinkSync(native); }
      }

      // Recheck after doctor, then publish without yielding to another request.
      const mode = this.currentMode(revision);
      beforeCommit?.();
      fchmodSync(fd, mode & 0o7777);
      renameSync(candidate, this.path);
    } catch (error) {
      unlinkSync(candidate);
      throw error;
    } finally { closeSync(fd); }
    return {...this.info(), text, revision:this.revision(bytes)};
  }
}
