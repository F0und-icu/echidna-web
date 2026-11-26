import {parse, TomlError, type TomlTable, type TomlValue} from 'smol-toml';
import {isAbsolute} from 'node:path';

// TOML diagnostics may quote entire configuration lines, including API keys.
export function parseConfig(bytes: Buffer): TomlTable {
  try {
    return parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes), {integersAsBigInt:'asNeeded'});
  } catch (error) {
    const position = error instanceof TomlError ? ' at line ' + error.line + ', column ' + error.column : '';
    throw new Error('Invalid UTF-8 TOML configuration' + position + '.');
  }
}

export function configTable(value: TomlValue | undefined, message = 'Expected a configuration table.'): TomlTable {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Date) throw new Error(message);
  return value;
}

// The native loader resolves these fields relative to its TOML file. A session copy and the
// running snapshot may live elsewhere. Preserve ".." across symlinks instead of normalizing it.
export function rebasePaths(config: TomlTable, parent: string) {
  function rebase(settings: TomlTable, key: string) {
    const value = settings[key];
    if (typeof value === 'string' && value && !isAbsolute(value)) {
      settings[key] = parent + '/' + value.replace(/^(?:\.\/)+/, '');
    }
  }
  rebase(config, 'agent_definition');
  if (config.prompts) {
    const prompts = configTable(config.prompts);
    rebase(prompts, 'personal_file');
    rebase(prompts, 'project_file');
  }
  if (config.mcp_servers) {
    for (const raw of Object.values(configTable(config.mcp_servers))) {
      const server = configTable(raw);
      if (typeof server.command !== 'string') continue;
      if (server.command.includes('/') || ['.', '..'].includes(server.command)) rebase(server, 'command');
      server.cwd ??= parent;
      rebase(server, 'cwd');
    }
  }
}
