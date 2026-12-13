import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify, type TomlTable} from 'smol-toml';
import type {SubscriptionKind} from '../../shared/subscription.js';
import {configTable, parseConfig, rebasePaths} from '../config.js';
import {BadRequest, Conflict} from '../errors.js';
import {subscriptionCommand} from '../cli/subscription.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {advance, forkProviderMapping} from './composer.js';

export interface SubscriptionLogin {
  provider: string;
  kind?: SubscriptionKind;
  create: boolean;
  revision: string;
}
const endpoints = {chatgpt_subscription:'https://api.openai.com/v1', codex_subscription:'https://chatgpt.com/backend-api/codex'};

export async function prepareSubscription(file: ConfigurationFile, archive: string, login: SubscriptionLogin) {
  const current = file.read();
  if (current.revision !== login.revision) throw new Conflict('Settings changed. Reload before signing in.');
  const config = parseConfig(Buffer.from(current.text)), providers = configTable(config.providers);
  const {provider:id, kind, create} = login;
  if (create) {
    if (Object.hasOwn(providers,id)) throw new Conflict('This provider already exists. Reload before signing in.');
    if (!kind || !/^[a-zA-Z0-9._-]+$/.test(id)) throw new BadRequest('Choose a valid provider name and subscription.');
    const profile = configTable(configTable(config.agent_profiles)[String(config.active_agent_profile)]);
    const primary = configTable(providers[String(profile.primary)]), added: TomlTable = Object.create(null);
    for (const key of ['binding','model','capability_mapping','connect_timeout_ms','read_timeout_ms']) {
      if (primary[key] !== undefined) added[key] = primary[key];
    }
    added.generation = 1;
    providers[id] = added;
  } else if (!Object.hasOwn(providers,id)) throw new BadRequest('Choose a saved provider.');
  const entry = configTable(providers[id]);
  if (!kind && !entry.chatgpt_subscription && !entry.codex_subscription) throw new BadRequest('Select a subscription for this provider.');
  const changed = !!kind && !entry[kind];
  if (kind && changed) {
    const privateDir = join(await realpath(archive),'subscriptions');
    await mkdir(privateDir,{mode:0o700,recursive:true});
    const fingerprint = createHash('sha256').update(current.path).update('\0').update(kind).update('\0').update(id).digest('hex').slice(0,32);
    const account = /^[a-zA-Z0-9._-]{1,64}$/.test(id) && id !== '.' && id !== '..' ? id : 'account-' + fingerprint;
    for (const key of ['api_key','credential_ref','chatgpt_subscription','codex_subscription']) delete entry[key];
    entry.base_url = endpoints[kind];
    entry.wire_api = 'responses';
    entry[kind] = Object.assign(Object.create(null), {account, auth_store:join(privateDir,fingerprint)});
    const mappings = configTable(config.capability_mappings), mapping = configTable(mappings[String(entry.capability_mapping)]);
    if (mapping.incremental_input || mapping.max_output_tokens !== undefined) {
      const copy = forkProviderMapping(id,entry,mappings);
      copy.incremental_input = false;
      delete copy.max_output_tokens;
    } else if (!create) entry.generation = advance(entry.generation);
  }
  return {current,config,changed};
}

export async function authorizeSubscription(binary: string, project: string, archive: string, origin: string,
    config: TomlTable, provider: string, signal: AbortSignal, authorize: (url: string) => void) {
  const stage = await mkdtemp(join(archive,'.subscription-'));
  try {
    const path = join(stage,'login.toml'), native = parseConfig(Buffer.from(stringify(config)));
    rebasePaths(native,origin);
    await writeFile(path,stringify(native),{mode:0o600,flag:'wx'});
    const status = await subscriptionCommand(binary,project,path,provider,signal,authorize);
    if (status.state !== 'connected') throw new BadRequest('The subscription did not grant access.');
    return status;
  } finally { await rm(stage,{force:true,recursive:true}); }
}
