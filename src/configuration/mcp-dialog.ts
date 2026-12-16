import type {SettingField} from '../../shared/settings.js';
import {api} from '../api.js';
import {icon, node} from '../dom.js';
import {action, fieldRow, segments, type DraftValue} from './fields.js';

const transports = {
  stdio:['command', 'args', 'env', 'cwd'],
  http:['url', 'credential_ref'],
};
type Transport = keyof typeof transports;
const stdioVersion = '2025-11-25';

export function editMcpServer(root: HTMLElement, session: string, revision: string, id: string | undefined, occupied: (name:string)=>boolean, fields: SettingField[],
                             draftOf: (field: SettingField) => DraftValue | undefined,
                             stage: (id: string, edits: ReadonlyMap<string, DraftValue>) => void, endpoint=(path:string)=>path,scope='') {
  const byKey = new Map(fields.map(field => [field.path.at(-1)!, field]));
  const edits = new Map<string, DraftValue>();
  for (const [key, field] of byKey) {
    const draft = draftOf(field);
    if (draft !== undefined) edits.set(key, draft);
  }
  const value = (key: string) => edits.has(key) ? edits.get(key) : byKey.get(key)!.value;
  let transport: Transport = value('url') ? 'http' : 'stdio';
  const dialog = node('dialog', 'mcp-dialog'), form = node('form');
  dialog.setAttribute('aria-labelledby', scope+'mcp-title');
  const header = node('header'), title = node('h2', '', id ? 'Edit MCP server' : 'Add MCP server');
  title.id = scope+'mcp-title';
  const close = action('', () => dialog.close(), 'mcp-close');
  close.setAttribute('aria-label', 'Close server settings');
  close.append(icon('close'));
  header.append(title, close);
  const body = node('div', 'mcp-form-body'), nameLabel = node('label', 'mcp-name', 'Server name'), name = node('input');
  name.value = id ?? '';
  name.required = true;
  name.autofocus = !id;
  name.readOnly = id !== undefined;
  name.autocomplete = 'off';
  name.oninput = () => name.setCustomValidity('');
  name.pattern = '[A-Za-z0-9_\\-]{1,32}';
  name.title = 'Use 1–32 ASCII letters, digits, underscores or hyphens.';
  nameLabel.append(name);
  const route = segments(scope+'mcp-transport', 'Transport', [['stdio','Stdio'], ['http','HTTP']], transport, choice => {
    transport = choice as Transport;
    draw();
  },value=>icon(value==='http'?'domains':'terminal'));
  const connection = node('div', 'mcp-connection'), options = node('div');
  const buttons = node('footer'), result = node('small');
  result.setAttribute('role','status');
  const test = node('button', '', 'Test connection');
  test.type = 'button';
  test.title = 'Initialize the server and read its tool list using these settings';
  test.prepend(icon('domains'));
  const submit = node('button', 'config-primary', id ? 'Keep changes' : 'Add server');
  submit.type = 'submit';
  buttons.append(result, test, submit);
  body.append(nameLabel, route, connection, options);
  form.append(header, body, buttons);
  dialog.append(form);
  root.append(dialog);
  function field(key: string) {
    let spec = byKey.get(key)!, draft = edits.get(key);
    if (key === 'protocol_version') {
      if (transport === 'stdio') spec = {...spec, options:[stdioVersion]};
      draft = transport === 'stdio' ? stdioVersion : value(key) ?? stdioVersion;
    }
    if (key === 'credential_ref') spec = {...spec, description:'Environment variable named CYBER_AGENT_MCP_*_API_KEY.'};
    return fieldRow(spec, draft, next => {
      result.textContent = '';
      if (next === undefined) edits.delete(key);
      else edits.set(key, next);
    }, draw,undefined,scope);
  }
  function draw() {
    connection.replaceChildren(...transports[transport].map(field));
    const endpoint = connection.querySelector('input')!;
    endpoint.required = true;
    endpoint.autofocus = !!id;
    options.replaceChildren(...['protocol_version', 'timeout_ms', 'startup_timeout_ms'].map(field));
  }
  function proposal() {
    const server = name.value.trim();
    if (!server || (!id && occupied(server))) {
      name.setCustomValidity(!server ? 'Enter a server name.' : 'This server name is already in use.');
      name.reportValidity();
      return;
    }
    const proposed = new Map(edits);
    for (const key of transports[transport === 'stdio' ? 'http' : 'stdio']) {
      if (byKey.get(key)!.configured) proposed.set(key, null);
      else proposed.delete(key);
    }
    proposed.set('protocol_version', transport === 'stdio' ? stdioVersion : value('protocol_version') ?? stdioVersion);
    return {server, proposed};
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (test.disabled) return;
    const next = proposal();
    if (!next) return;
    dialog.close();
    stage(next.server, next.proposed);
  };
  form.addEventListener('input', () => { result.textContent = ''; });
  test.onclick = async () => {
    if (!form.reportValidity()) return;
    const next = proposal();
    if (!next) return;
    test.disabled = submit.disabled = body.inert = true;
    result.dataset.state = 'pending';
    result.textContent = 'Connecting…';
    try {
      const changes = [...next.proposed].map(([key, value]) => ({path:['mcp_servers',next.server,key],value}));
      await api(endpoint('/api/mcp/test'),'POST',{session,revision,server:next.server,changes});
      result.dataset.state = 'connected';
      result.textContent = 'Connected · Tool list received.';
    } catch (error) {
      result.dataset.state = 'failed';
      result.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      test.disabled = submit.disabled = body.inert = false;
      if (dialog.open && document.activeElement === document.body) test.focus();
    }
  };
  form.onkeydown = event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      form.requestSubmit();
    }
  };
  dialog.onclose = () => dialog.remove();
  draw();
  dialog.showModal();
}
