import {execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import type {SubscriptionStatus} from '../../shared/subscription.js';
import {BadRequest, Conflict} from '../errors.js';
import {parseRecord} from './protocol.js';

const run = promisify(execFile);

export async function subscriptionCommand(binary: string, cwd: string, config: string, provider: string,
    signal: AbortSignal, authorize?: (url: string) => void): Promise<SubscriptionStatus> {
  const login = !!authorize;
  const args = ['--config',config,'auth',login ? 'login' : 'status','--provider',provider];
  if (login) args.push('--no-browser');
  const native = run(binary, args, {cwd, signal, maxBuffer:64 * 1024});
  const stderr = createInterface({input:native.child.stderr!});
  let nextIsUrl = false, opened = false, launchError = '';
  function fail(message: string) {
    launchError = message;
    native.child.kill();
  }
  stderr.on('line', line => {
    if (!authorize || opened) return;
    if (!nextIsUrl) { nextIsUrl = line === 'Open this URL to authorize Echidna:'; return; }
    nextIsUrl = false;
    const url = URL.parse(line);
    if (!url || url.origin !== 'https://auth.openai.com' || url.username || url.password || url.hash
        || ['access_token','refresh_token','id_token','code','code_verifier','client_secret'].some(key => url.searchParams.has(key))
        || !['/oauth/authorize','/api/accounts/authorize'].includes(url.pathname)) {
      fail('Echidna returned an unexpected sign-in address.');
      return;
    }
    opened = true;
    authorize(url.href);
  });
  let stdout: string;
  try {
    ({stdout} = await native);
  } catch {
    if (signal.aborted) throw new Conflict('Subscription request interrupted.');
    // CLI diagnostics can contain authorization parameters and responses from the identity service.
    throw new BadRequest(launchError || (login ? 'Echidna could not complete subscription sign-in.' : 'Echidna could not read subscription status.'));
  } finally {
    stderr.close();
  }
  if (login && !opened) throw new Error('Echidna finished without starting browser sign-in.');
  let result: Record<string,unknown>;
  try { result = parseRecord(stdout); }
  catch { throw new Error('Echidna returned an invalid subscription status.'); }
  const {account,state} = result;
  if (typeof account !== 'string' || (state !== 'connected' && state !== 'disconnected' && state !== 'login_required')) {
    throw new Error('Echidna returned an invalid subscription status.');
  }
  return {account,state};
}
