import {parse, TomlError, type TomlTable, type TomlValue} from 'smol-toml';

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
