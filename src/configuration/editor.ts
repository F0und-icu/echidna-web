import type {SessionSettingsDoc, SettingChange, SettingField, SettingGroup} from '../../shared/settings.js';
import type {ConfigurationUpdate} from '../../shared/composer.js';
import type {SubscriptionAttempt} from './subscription.js';
import type {GuidanceCatalog} from '../../shared/guidance.js';
import type {CatalogModel} from '../../shared/model-catalog.js';
import {api} from '../api.js';
import {at, icon, node, revealPaperContent, selectControl, waitMark, loadingPreview} from '../dom.js';
import {action, fieldRow, segments, type DraftValue} from './fields.js';
import {budgetFields} from './budget.js';
import {mcpInventory, type EditableServer} from './mcp-inventory.js';

const descriptions: Record<string,string> = {
  providers:'Connections are shared across Chat and Command Map. Each session keeps its own model and effort.',
  capabilities:'Shared model capabilities and limits. Each Session keeps its own model and reasoning selection.',
  runtime:'Request limits and compaction changes apply when this Session’s current task completes.',
  rsi:'RSI switches belong to the Agent definition. This view shows the source file, not the saved binding of an existing session.',
  context:'Drag a slider or enter a percentage to two decimal places.',
  prompts:'Choose the agent definition and files used to assemble instructions.',
  mcp:'Session connections stay with this chat. Project servers are shared across chats.',
};
const singular: Record<string,string> = {
  providers:'Provider', capabilities:'Mapping', mcp:'Server',
};
const categoryIcons: Record<string,string> = {
  providers:'domains', capabilities:'grid', runtime:'settings', rsi:'persona', context:'memory', prompts:'guidance', mcp:'work',
};
const compactTitles:Record<string,string>={context:'Context',prompts:'Prompts',mcp:'MCP',rsi:'RSI'};
const authModes: Record<string,[string,string]> = {
  api_key:['Inline API key','key'], credential_ref:['Environment variable','terminal'],
  chatgpt_subscription:['ChatGPT subscription','chat'], codex_subscription:['Codex subscription','work'],
};
const wireLabels=new Map([['responses','Responses'],['chat_completions','Chat Completions']]);
// Presets fill a new connection only. Model IDs and capabilities remain explicit.
const presets=[
  ['DeepSeek','https://api.deepseek.com'],
  ['Moonshot AI','https://api.moonshot.cn/v1'],
  ['OpenRouter','https://openrouter.ai/api/v1'],
  ['SiliconFlow','https://api.siliconflow.cn/v1'],
  ['LM Studio','http://localhost:1234/v1'],
  ['Ollama','http://localhost:11434/v1'],
];
const key = (path: string[]) => JSON.stringify(path);
const settingsScope = (section:string):SessionSettingsDoc['scope'] => ['providers','capabilities'].includes(section)?'resources':'session';

export function createSessionConfiguration(session: string, source?: {endpoint:(path:string)=>string; onAuthorized:()=>void}) {
  const endpoint=source?.endpoint??((path:string)=>path);
  const scope=source?'mission-config-'+crypto.randomUUID()+'-':'';
  const root = node('div', 'config-sheet');
  root.innerHTML = `
      <header class="config-filebar">
        <div class="config-file-icon" aria-hidden="true"><svg class="icon"><use href="#i-settings"/></svg></div>
        <div><p id="config-scope">Shared models & connections</p><strong id="config-session-title"></strong> <span id="config-session-id"></span></div>
        <button type="button" id="config-reload">Reload from disk</button>
      </header>
      <div class="config-layout">
        <aside class="config-index"><nav id="config-category" aria-label="Settings categories"></nav></aside>
        <section class="config-section" aria-labelledby="config-section-title">
          <h2 id="config-section-title"></h2><p class="config-description"></p>
          <div id="config-fields"></div>
        </section>
      </div>
      <div id="config-confirm" class="config-confirm" hidden>
        <p>Load the latest file and keep your edits, or discard them and start from disk?</p>
        <div><button id="config-cancel" type="button">Cancel</button><button id="config-discard" type="button">Discard edits</button>
        <button id="config-rebase" type="button">Reload and keep edits</button></div>
      </div>
      <footer class="config-footer"><p role="status" tabindex="-1" id="config-status"></p>
        <div id="config-actions"><button type="button" id="config-apply" hidden>Reopen to apply</button>
        <button type="button" id="config-save" class="config-primary" aria-keyshortcuts="Control+S Meta+S">Save changes</button></div>
      </footer>`;
  for(const element of root.querySelectorAll<HTMLElement>('[id]')){element.classList.add(element.id);element.id=scope+element.id;}
  for(const element of root.querySelectorAll('[aria-labelledby]'))element.setAttribute('aria-labelledby',scope+element.getAttribute('aria-labelledby'));
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => at<T>(selector.replaceAll('#config-','#'+scope+'config-'), root);
  const body = find('#config-fields'), status = find('#config-status'), confirm = find('#config-confirm');
  const pane = find('.config-section'), sessionTitle = find('#config-session-title'), sessionId = find('#config-session-id');
  const save = find<HTMLButtonElement>('#config-save'), reload = find<HTMLButtonElement>('#config-reload');
  const apply = find<HTMLButtonElement>('#config-apply');
  const nav = find('#config-category'), layout = find('.config-layout');
  reload.prepend(icon('refresh'));save.prepend(icon('check'));
  const requestedSection = new URL(location.href).searchParams.get('section');
  let section = requestedSection && Object.hasOwn(descriptions, requestedSection) ? requestedSection : 'providers';
  let documentScope=settingsScope(section);
  let doc: SessionSettingsDoc | undefined, busy = '', message = '', error = '', stale = false, ready = false;
  const selected = new Map<string,string>(), auth = new Map<string,string>(), expanded = new Set<string>();
  const changes = new Map<string,SettingChange>();
  const drafts = new Map<SessionSettingsDoc['scope'],{doc:SessionSettingsDoc;changes:SettingChange[];stale:boolean}>();
  const scrollBySection = new Map<string, number>();
  let restoreTop:number|undefined;
  const logins = new Map<string, SubscriptionAttempt>();
  let syncCatalog: (()=>void) | undefined;
  let mcp:ReturnType<typeof mcpInventory>|undefined;

  function markDrafts() {
    const local=[...changes.values()];
    for(const button of nav.querySelectorAll<HTMLButtonElement>('[data-category]')) {
      const category=button.dataset.category!,scope=settingsScope(category);
      const edits=scope===documentScope?local:drafts.get(scope)?.changes??[];
      const group=doc!.groups.find(group=>group.id===category);
      const dirty=group&&edits.some(({path})=>group.collection?path[0]===group.collection:
        group.fields.some(field=>key(field.path)===key(path)));
      button.toggleAttribute('data-dirty',!!dirty);
    }
  }

  function updateStatus() {
    const count = changes.size;
    // Valid percentage drafts contain integer bps. Keep unfinished text local, even when its row is hidden.
    const invalid = count && doc?.groups.find(group => group.id === 'context')?.fields.find(field =>
      field.unit === 'bps' && typeof changes.get(key(field.path))?.value === 'string');
    save.disabled = !doc || !count || !!invalid || !!busy || stale || !confirm.hidden;
    reload.disabled = !!busy || !confirm.hidden;
    apply.hidden = doc?.scope!=='session'||doc.update.status!=='pending_reopen';
    apply.disabled = !ready || !!busy || !confirm.hidden;
    layout.inert = !!busy || !confirm.hidden;
    const label = busy || error || (invalid ? 'Check ' + invalid.label + ' in Context budget.' : '') || message
      || (count ? count + (count === 1 ? ' unsaved change' : ' unsaved changes')
      : doc ? (doc.scope==='resources'?'Current Session · ':'')+doc.update.message : 'All changes saved');
    if (status.textContent !== label) {
      status.textContent=label;
      if(busy)status.prepend(waitMark());
    }
    status.classList.toggle('config-error', !!error || !!invalid || (!count&&doc&&['rejected','failed'].includes(doc.update.status)));
    status.classList.toggle('config-dirty', !!count && !busy && !error && !invalid);
  }

  function changed() {
    syncCatalog?.();
    markDrafts();
    status.classList.remove('editor-saved');
    message = '';
    if (!stale) error = '';
    updateStatus();
  }

  function change(field: SettingField, value: DraftValue | undefined) {
    if (value === undefined || (value === null && !field.configured) ||
        (value !== null && JSON.stringify(value) === JSON.stringify(field.value))) changes.delete(key(field.path));
    else changes.set(key(field.path), {path:field.path, value});
    changed();
  }

  function entityNames(group: SettingGroup) {
    const names = new Set(group.fields.filter(f => f.path[0] === group.collection).map(f => f.path[1]));
    for (const {path,value} of changes.values()) {
      if (path[0] !== group.collection || path.length !== 2) continue;
      if (value === null) names.delete(path[1]);
      else names.add(path[1]);
    }
    return [...names].sort();
  }

  function fieldsOf(group: SettingGroup, name: string) {
    const existing = group.fields.filter(f => f.path[0] === group.collection && f.path[1] === name);
    return existing.length ? existing : group.template!.map(f => ({...f, path:[group.collection!, name, ...f.path]}));
  }

  function row(field: SettingField) {
    const name = field.path.at(-1)!;
    const ref = name === 'capability_mapping' ? 'capabilities' : undefined;
    if (ref && field.kind === 'select') {
      const group = doc!.groups.find(g => g.id === ref)!, ids = entityNames(group);
      field = {...field, options:ids};
      if(changes.get(key(['providers',field.path[1]]))?.value!=null) {
        return fieldRow({...field,optional:true},changes.get(key(field.path))?.value,
          value=>change(field,value===null?undefined:value),renderSection,new Map([['','New text defaults']]),scope);
      }
    }
    return fieldRow(field, changes.get(key(field.path))?.value, value => change(field, value), renderSection,undefined,scope);
  }

  function subsection(title: string, fields: SettingField[], symbol?: string) {
    const block = node('section', 'config-block'), heading = node('h3', '', title);
    if (symbol) heading.prepend(icon(symbol));
    block.append(heading, ...fields.map(row));
    return block;
  }

  function catalogModel(field:SettingField,provider:string,manual:boolean) {
    const wrapper=row(field),input=wrapper.querySelector('input')!,control=input.parentElement!;
    const picker=selectControl(),notice=node('small','config-model-status');
    const search=node('input','config-model-search');
    search.type='search';search.autocomplete='off';search.spellcheck=false;
    search.setAttribute('aria-label','Filter available models');
    const refresh=action(manual?'Browse models':'Refresh models',()=>void loadModels(true),'config-text-action config-model-refresh');
    refresh.prepend(icon(manual?'search':'refresh'));
    const selected=()=>(changes.get(key(field.path))?.value??field.value) as string;
    let label='';
    function filter(){
      const term=search.value.trim().toLocaleLowerCase();
      let count=0;
      for(const option of picker.options) {
        option.hidden=!!term&&!(option.value+' '+option.title).toLocaleLowerCase().includes(term);
        if(!option.hidden&&!option.disabled)count++;
      }
      notice.textContent=term?(count===1?'1 matching model':count+' matching models'):label;
    }
    function choose(){
      picker.title=picker.value;
      if(manual)input.value=picker.value;
      if(search.value){search.value='';filter();}
      change(field,picker.value);
    }
    picker.onchange=choose;
    search.oninput=filter;
    search.onkeydown=event=>{
      if(event.isComposing||event.keyCode===229)return;
      if(event.key==='ArrowDown'){event.preventDefault();picker.focus();}
      if(event.key==='Enter'){
        event.preventDefault();
        const match=picker.querySelector<HTMLOptionElement>('option:enabled:not([hidden])');
        if(match){picker.value=match.value;choose();}
      }
    };
    const select=(models:CatalogModel[])=>{
      const current=selected();
      picker.options.length=0;
      if(!models.some(model=>model.slug===current)){
        const saved=new Option(current+(models.length?' · not in this catalog':''),current);
        saved.disabled=true;picker.add(saved);
      }
      for(const model of models) {
        const option=new Option(model.slug,model.slug);option.title=model.display_name;picker.add(option);
      }
      picker.value=current;
      picker.title=current;
      label=models.length?(manual?models.length+' available · choose one above or enter a model ID.':'Save this shared preset, then select it in a Session to apply it.'):'This connection advertises no models.';
      notice.textContent=label;
      if(models.length<=8)return;
      picker.before(search);
      search.placeholder='Filter '+models.length+' models';
    };
    picker.disabled=true;
    notice.setAttribute('role','status');
    if(manual) {
      input.placeholder='Model or deployment ID';
      picker.hidden=true;picker.setAttribute('aria-label','Available models');
      input.addEventListener('input',()=>{picker.value=input.value;});
      // The catalog API reads the saved connection, never the in-progress URL or key.
      const results=node('div'),saveFirst=node('small','config-model-status','Save connection changes to browse models.');
      results.append(picker,notice);control.append(results,saveFirst);
      syncCatalog=()=>{
        const dirty=['base_url','wire_api','api_key','credential_ref'].some(name=>changes.has(key(['providers',provider,name])));
        results.hidden=refresh.hidden=dirty;
        saveFirst.hidden=!dirty;
      };
      syncCatalog();
    }else{
      picker.id=input.id;select([]);input.replaceWith(picker);control.append(notice);
    }
    wrapper.querySelector('.config-caption')!.append(refresh);
    async function loadModels(force:boolean) {
      picker.disabled=refresh.disabled=true;search.remove();search.value='';
      notice.replaceChildren(waitMark(),'Reading available models…');
      try {
        const models=await api<CatalogModel[]>(endpoint('/api/models?'+new URLSearchParams({session,provider,...(force?{refresh:'true'}:{})})));
        select(models);picker.disabled=!models.length;picker.hidden=manual&&!models.length;
        if(manual&&models.length&&!refresh.hidden)(search.isConnected?search:picker).focus();
      } catch(cause) {
        notice.textContent=cause instanceof Error?cause.message:String(cause);
        if(manual)picker.hidden=true;
      } finally {refresh.disabled=false;}
    }
    if(!manual)void loadModels(false);
    return wrapper;
  }

  function connectionAddress(url:SettingField,wire:SettingField) {
    const protocol=fieldRow({...wire,description:undefined},changes.get(key(wire.path))?.value,
      value=>{change(wire,value);preview();},renderSection,wireLabels,scope);
    const address=row(url),input=address.querySelector('input')!,hint=node('small','config-endpoint');
    input.placeholder='https://…/v1';input.spellcheck=false;
    const control=address.querySelector('.config-control')!;
    control.append(hint);
    function preview() {
      const value=input.value.trim().replace(/\/+$/,'');
      const path=(changes.get(key(wire.path))?.value??wire.value)==='chat_completions'?'/chat/completions':'/responses';
      hint.replaceChildren();
      if(!value){hint.textContent='Enter the API base URL without '+path+'.';return;}
      const suffix=['/chat/completions','/responses'].find(s=>value.endsWith(s));
      if(suffix) {
        hint.append('This looks like a complete endpoint. ',action('Use base URL',()=>{
          change(url,value.slice(0,-suffix.length));
          change(wire,suffix==='/responses'?'responses':'chat_completions');
          renderSection();
        }));
      }else{
        const post=node('strong','','POST');
        hint.append(post,node('span','',value+path));
      }
    }
    input.addEventListener('input',preview);preview();
    return [protocol,address];
  }

  function mappingControl(field:SettingField) {
    const mapping=row({...field,description:undefined}),info=node('div','config-mapping-info');
    mapping.querySelector('.config-control')!.append(info);
    function describe() {
      const id=changes.get(key(field.path))?.value??field.value;
      if(typeof id!=='string'){
        info.textContent='Creates a text mapping with a 1M token window. Check the service limit in Capabilities after saving.';
        return;
      }
      const group=doc!.groups.find(g=>g.id==='capabilities')!;
      const values=Object.fromEntries(fieldsOf(group,id).map(f=>[f.path[2],changes.get(key(f.path))?.value??f.value]));
      const labels=[values.context_window&&values.context_window.toLocaleString()+' tokens',values.image_input&&'Vision',values.tool_call&&'Tools',values.usage_reporting&&'Usage'];
      info.replaceChildren(node('span','',labels.filter(Boolean).join(' · ')),action('Edit limits',()=>{
        selected.set('capabilities',id);choose('capabilities');
      }));
    }
    mapping.addEventListener('change',describe);describe();
    return mapping;
  }

  function providerFields(name: string, fields: SettingField[]) {
    const connection = fields.filter(f => ['wire_api','base_url','model','capability_mapping'].includes(f.path[2]));
    const get=(key:string)=>connection.find(f=>f.path[2]===key)!;
    const credentials = fields.filter(f => Object.hasOwn(authModes, f.path[2]));
    const others = fields.filter(f => !connection.includes(f) && !credentials.includes(f));
    const block = subsection('Access', [],'key');
    const modes = new Set(credentials.map(f => f.path[2]));
    const configured = credentials.find(f => {
      const edit = changes.get(key(f.path));
      return edit ? edit.value !== null : f.configured;
    });
    const mode = auth.get(name) ?? configured?.path[2] ?? 'api_key';
    const subscription = mode === 'codex_subscription' || mode === 'chatgpt_subscription';
    const bound = credentials.some(f => f.path[2] === mode && f.path[3] === 'account' && f.configured);
    const connectionBlock=subsection('Connection',[],'domains');
    const saved=changes.get(key(['providers',name]))?.value==null;
    if(!subscription)connectionBlock.append(...connectionAddress(get('base_url'),get('wire_api')));
    const model=get('model');
    connectionBlock.append((mode==='codex_subscription'&&bound)||(!subscription&&saved)?catalogModel(model,name,!subscription):row(model));
    body.append(connectionBlock);
    const wrap = node('div', 'config-row'), label = node('div', 'config-caption', 'Credential source');
    const picker = segments(scope+'config-auth-mode', 'Credential source', [...modes].map(id => [id, authModes[id][0]]), mode, value => {
      auth.set(name, value);
      if (value === 'chatgpt_subscription' || value === 'codex_subscription') {
        // OAuth installs the binding after consent. Selecting a sign-in method is only a view change.
        for (const f of credentials) changes.delete(key(f.path));
        changes.delete(key(['providers', name, 'base_url']));
        changes.delete(key(['providers', name, 'wire_api']));
        changed();
      } else {
        for (const f of credentials) {
          if (f.path[2] !== value) change(f, null);
          else if (changes.get(key(f.path))?.value === null) change(f, undefined);
        }
      }
      renderSection();
      find('#config-auth-mode input:checked').focus();
    },value=>icon(authModes[value][1]));
    wrap.append(label, picker);
    block.append(wrap);
    if (subscription) {
      const account = node('div', 'subscription-account');
      block.append(account);
      const creation = key(['providers',name]), create = changes.get(creation)?.value != null;
      const login = {session, provider:name, revision:doc!.revision, kind:mode, ...(create ? {create:true} : {})} as const;
      void import('./subscription.js').then(({subscriptionLogin}) => {
        if (account.isConnected) subscriptionLogin(account, login, bound, logins, async connected => {
          // Return through the existing page navigation, preserving this editor and its drafts.
          if (root.isConnected) {
            if(source)source.onAuthorized();
            else at<HTMLAnchorElement>('[data-view=configuration]').click();
            window.focus();
            selected.set('providers', name);
            if (section !== 'providers') choose('providers');
          }
          if (connected) {
            if (create && changes.get(creation)?.value != null) changes.delete(creation);
            await load(changes.size ? 'rebase' : 'discard');
          }
        },endpoint);
      }).catch(cause => { account.textContent = cause instanceof Error ? cause.message : String(cause); });
      if (bound) {
        const options=credentials.filter(f=>f.path[2]===mode&&!['account','auth_store'].includes(f.path[3]));
        const catalogVersion=options.find(f=>f.path[3]==='catalog_client_version');
        if(catalogVersion)block.append(row(catalogVersion));
        others.push(...options.filter(f=>f!==catalogVersion));
      }
    } else block.append(...credentials.filter(f => f.path[2] === mode).map(row));
    block.append(mappingControl(get('capability_mapping')));
    body.append(block);
    const details = node('details', 'config-advanced'), summary = node('summary', '', 'Advanced connection settings');
    details.open = expanded.has(name);
    details.ontoggle = () => {
      if (details.open) expanded.add(name);
      else expanded.delete(name);
    };
    summary.prepend(icon('settings'));
    details.append(summary, ...others.map(row));
    body.append(details);
  }

  function removeEntry(group:SettingGroup,name:string,bar:HTMLElement) {
    const noun=singular[group.id];
    const remove = action('Remove', () => {
      const question = node('p', '', 'Remove ' + noun.toLowerCase() + ' “' + name + '” when you save?');
      bar.replaceChildren(question, action('Cancel', renderSection), action('Remove ' + noun.toLowerCase(), () => {
        const path = [group.collection!, name];
        for (const [id, edit] of changes) if (edit.path[0] === path[0] && edit.path[1] === name) changes.delete(id);
        if (group.fields.some(f => f.path[0] === path[0] && f.path[1] === name)) changes.set(key(path), {path, value:null});
        if (group.id === 'providers') auth.delete(name);
        changed();
        renderSection();
      }));
    });
    remove.classList.add('config-remove');remove.prepend(icon('trash'));
    remove.setAttribute('aria-label', 'Remove ' + noun.toLowerCase());
    return remove;
  }

  function mcpFields(group:SettingGroup) {
    const inventory=mcp??=mcpInventory(endpoint('/api/mcp/servers?'+new URLSearchParams({session})));
    const names=entityNames(group),servers=new Map<string,EditableServer>();
    async function editServer(id?: string) {
      try {
        const {editMcpServer} = await import('./mcp-dialog.js');
        if (!inventory.root.isConnected || root.parentElement?.hidden || root.querySelector('dialog[open]')) return;
        const occupied = new Set([...names, ...group.fields.map(field => field.path[1])]);
        editMcpServer(root, session, doc!.revision, id, name => occupied.has(name) || inventory.has(name), fieldsOf(group, id ?? ''), field => changes.get(key(field.path))?.value, (server, edits) => {
          const path = [group.collection!, server];
          if (!id) changes.set(key(path), {path, value:{}});
          for (const field of fieldsOf(group, server)) change(field, edits.get(field.path.at(-1)!));
          renderSection();
          inventory.root.querySelector<HTMLButtonElement>('.mcp-edit[data-server="'+CSS.escape(server)+'"]')?.focus();
        },endpoint,scope);
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
        updateStatus();
      }
    }
    const add=action('Add server',()=>void editServer(),'config-add');
    add.prepend(icon('plus'));
    for(const name of names) {
      const controls=node('div','mcp-row-actions');
      const edit=action('Edit server',()=>void editServer(name),'config-text-action mcp-edit');
      edit.dataset.server=name;
      controls.append(edit,removeEntry(group,name,controls));
      const fields=fieldsOf(group,name);
      const value=(keyName:string)=>{
        const field=fields.find(field=>field.path[2]===keyName)!;
        const draft=changes.get(key(field.path));
        return draft?draft.value:field.value;
      };
      const url=value('url');
      servers.set(name,{controls,address:String(url||value('command')),
        endpoint:{transport:url?'http':'stdio',protocol:String(value('protocol_version'))},
        dirty:fields.some(field=>changes.has(key(field.path)))});
    }
    inventory.configure(add,servers);
    body.append(inventory.root);
    void inventory.load();
  }

  function entityBar(group: SettingGroup, names: string[], name: string | undefined) {
    const noun = singular[group.id], bar = node('div', 'config-entities');
    const add = action('Add ' + noun.toLowerCase(), () => {
      const editor = node('div', 'config-entity-prompt'), input = node('input');
      input.type = 'text';
      input.autocomplete = 'off';
      input.placeholder = noun + ' name';
      const preset=selectControl('config-preset');
      if(group.id==='providers'){
        preset.setAttribute('aria-label','Connection preset');preset.add(new Option('Custom API',''));
        for(const [service,url] of presets)preset.add(new Option(service,url));
        let suggested='';
        preset.onchange=()=>{
          if(!input.value||input.value===suggested){
            suggested=preset.value?preset.selectedOptions[0].text.toLowerCase().replaceAll(' ','-'):'';
            input.value=suggested;input.setCustomValidity('');
          }
        };
        editor.append(preset);
      }
      input.setAttribute('aria-label', 'New ' + noun.toLowerCase() + ' name');
      const create = () => {
        const id = input.value.trim(), path = [group.collection!, id];
        if (!id || names.includes(id)) {
          input.setCustomValidity('Enter a unique ' + noun.toLowerCase() + ' name.');
          input.reportValidity();
          return;
        }
        if (changes.get(key(path))?.value === null) changes.delete(key(path));
        else {
          changes.set(key(path), {path, value:{}});
          // New entries start from the declared schema defaults; provider mappings are created on save.
          for(const field of group.template!.filter(field=>!field.optional&&field.defaultValue!==undefined)) {
            const setting=[...path,...field.path];
            changes.set(key(setting),{path:setting,value:field.defaultValue!});
          }
          if(preset.value) {
            for(const [field,value] of [['wire_api','chat_completions'],['base_url',preset.value]]){
              const setting=[...path,field];changes.set(key(setting),{path:setting,value});
            }
          }
        }
        selected.set(group.id, id);
        changed();
        renderSection();
      };
      input.oninput = () => input.setCustomValidity('');
      input.onkeydown = event => {
        if (event.key==='Enter'&&!event.isComposing) create();
        if (event.key==='Escape') renderSection();
      };
      editor.append(input, action('Add', create), action('Cancel', renderSection));
      bar.replaceChildren(editor);
      input.focus();
    });
    add.classList.add('config-add');add.prepend(icon('plus'));
    if (name !== undefined) {
      const label = node('span', '', noun);
      const picker = segments(scope+'config-entity', noun, names.map(id => [id,id]), name, value => {
        selected.set(group.id, value);
        renderSection();
        find('#config-entity input:checked').focus();
      },()=>icon(categoryIcons[group.id]));
      bar.append(label,picker,add,removeEntry(group,name,bar));
    } else bar.append(node('span', '', 'No ' + group.title.toLowerCase() + ' configured.'), add);
    return bar;
  }

  function renderSection() {
    syncCatalog=undefined;
    find('#config-actions').hidden = section === 'rsi';
    if (section === 'rsi') {
      find('#config-section-title').textContent = 'Self-improvement (RSI)';
      find('.config-description').textContent = descriptions.rsi;
      const view = node('div');
      view.append(loadingPreview('Reading the Agent definition…'));
      body.replaceChildren(view);
      void api<GuidanceCatalog>(endpoint('/api/guidance?session=' + encodeURIComponent(session))).then(catalog => {
        const {rsi} = catalog;
        view.replaceChildren(node('h3', '', catalog.name));
        view.append(node('p', '', 'Persona and method source files can be updated and reloaded without enabling RSI. The settings below belong to the separate native RSI proposal and experiment workflow.'));
        for (const [label, enabled] of [['RSI',rsi.enabled], ['RSI persona changes',rsi.persona], ['RSI method changes',rsi.methods], ['Active improvement',rsi.improvement]] as const) {
          const row = node('div', 'config-row');
          row.append(node('span', 'config-caption', label), node('strong', '', enabled ? 'Enabled' : 'Disabled'));
          view.append(row);
        }
        view.append(node('p', '', rsi.source ? 'Source: ' + rsi.source : 'Source: built-in Agent definition (read-only).'),
          node('p', '', 'Edit [rsi] in the Agent definition. Changing RSI availability or active improvement requires a new Session; compatible source revisions use /agent reload. The native result determines whether a change was applied.'));
        if (rsi.fixedRulesFile) view.append(node('p', '', 'Fixed rules: ' + rsi.fixedRulesFile));
      }).catch(cause => { view.textContent = cause instanceof Error ? cause.message : String(cause); });
      return;
    }
    const group = doc!.groups.find(g => g.id === section)!;
    find('#config-section-title').textContent = group.title;
    find('.config-description').textContent = descriptions[section];
    body.replaceChildren();
    if(section==='mcp')return mcpFields(group);
    if (group.collection) {
      const general = group.fields.filter(f => f.path[0] !== group.collection);
      if (general.length) body.append(...general.map(row));
      const names = entityNames(group), pref = selected.get(group.id);
      const name = pref !== undefined && names.includes(pref) ? pref : names[0];
      body.append(entityBar(group, names, name));
      if (name === undefined) return;
      const fields = fieldsOf(group, name);
      if (section === 'providers') providerFields(name, fields);
      else body.append(...fields.map(row));
    } else if (section === 'context') body.append(...budgetFields(group.fields, row));
    else body.append(...group.fields.map(row));
  }

  function choose(id: string) {
    const switched = id !== section;
    if (switched) scrollBySection.set(section, pane.scrollTop);
    const top = switched ? scrollBySection.get(id) ?? 0 : pane.scrollTop;
    const nextScope=settingsScope(id);
    if(documentScope!==nextScope) {
      if(doc)drafts.set(documentScope,{doc,changes:[...changes.values()],stale});
      const draft=drafts.get(nextScope);
      changes.clear();message=error='';stale=draft?.stale??false;
      doc=draft?.changes.length?draft.doc:undefined;
      for(const change of draft?.changes??[])changes.set(key(change.path),change);
      documentScope=nextScope;
    }
    section = id;
    find('#config-scope').textContent=nextScope==='resources'?'Shared models & connections':'Session configuration';
    if (location.pathname === '/configuration' && root.isConnected) {
      const url = new URL(location.href);
      if (id === 'providers') url.searchParams.delete('section');
      else url.searchParams.set('section', id);
      history.replaceState(history.state, '', url);
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-category]')) {
      if (button.dataset.category === id) {
        button.setAttribute('aria-current', 'true');
        if (nav.scrollWidth > nav.clientWidth) nav.scrollBy({
          left:button.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - button.offsetWidth) / 2,
          behavior:switched&&!matchMedia('(prefers-reduced-motion: reduce)').matches?'smooth':'instant',
        });
      }
      else button.removeAttribute('aria-current');
    }
    if(!doc){restoreTop=top;void load();return;}
    renderSection();markDrafts();updateStatus();
    pane.scrollTop = restoreTop??top;restoreTop=undefined;
    if (switched) revealPaperContent(body);
  }

  function showDocument(next: SessionSettingsDoc) {
    doc = next;
    nav.replaceChildren();
    for (const group of [...next.groups.filter(group => group.id !== 'profiles'), {id:'rsi',title:'Self-improvement (RSI)'}]) {
      const button = action('', () => { if (group.id !== section) choose(group.id); }, 'config-nav-item');
      button.dataset.category = group.id;
      if(group.id==='providers'||group.id==='runtime')nav.append(node('span','config-nav-group',group.id==='providers'?'Shared resources':'Session'));
      button.title=group.id==='mcp'?'Project servers and Session connections':settingsScope(group.id)==='resources'?'Shared by Chat and Command Map':'Applies to this Session';
      button.append(icon(categoryIcons[group.id]),node('span','',group.title));
      if(compactTitles[group.id]){
        button.setAttribute('aria-label',group.title);
        button.append(node('span','config-short',compactTitles[group.id]));
      }
      nav.append(button);
    }
    choose(section);
  }

  async function load(mode: 'discard' | 'rebase' | 'reopened' = 'discard') {
    busy = 'Reading settings…';
    if(!doc)body.replaceChildren(node('p','',busy));
    status.classList.remove('editor-saved');
    message = error = '';
    confirm.hidden = true;
    updateStatus();
    try {
      const next = await api<SessionSettingsDoc>(endpoint('/api/settings?' + new URLSearchParams({session,scope:settingsScope(section)})));
      if (mode === 'reopened' && changes.size) {
        // Applying the saved file does not also rebase an unrelated writer's changes.
        stale = next.revision !== doc!.revision;
        doc = {...doc!, pendingReopen:next.pendingReopen,update:next.update,applied:next.applied};
        if (stale) error = 'Changed on disk. Your edits are here. Reload to review the latest file.';
        return;
      }
      if (mode === 'rebase') {
        // A removed or newly occupied name cannot safely receive an old entity edit.
        for (const group of next.groups.filter(g => g.collection)) {
          const existing = new Set(group.fields.filter(f => f.path[0] === group.collection).map(f => f.path[1]));
          for (const edit of changes.values()) {
            if (edit.path[0] !== group.collection) continue;
            const insert = changes.get(key(edit.path.slice(0, 2)))?.value;
            if (insert != null ? existing.has(edit.path[1]) : !existing.has(edit.path[1])) {
              throw new Error(group.title + ' changed on disk. Your draft is still open. Discard it to load this file.');
            }
          }
        }
        message = 'Latest file loaded. Review your edits before saving.';
      } else {
        changes.clear();
        if(next.scope==='resources')auth.clear();
      }
      showDocument(next);
      stale = false;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = '';
      updateStatus();
    }
  }

  save.onclick = async () => {
    const focused = document.activeElement;
    const row = focused?.closest<HTMLElement>('.config-row');
    const controls = 'button,input';
    const index = row && focused ? [...row.querySelectorAll(controls)].indexOf(focused) : -1;
    busy = 'Validating and saving…';
    message = error = '';
    updateStatus();
    try {
      const next = await api<SessionSettingsDoc>(endpoint('/api/settings'), 'PUT', {session, scope:doc!.scope, revision:doc!.revision, changes:[...changes.values()]});
      changes.clear();
      if(next.scope==='resources')auth.clear();
      showDocument(next);
      message = next.scope==='resources'?'Shared configuration saved. '+next.update.message
        :next.update.message;
      status.classList.add('editor-saved');
      revealPaperContent(status);
    } catch (cause) {
      stale = cause instanceof Error && 'status' in cause && cause.status === 409;
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = '';
      updateStatus();
      if (document.activeElement === document.body && root.getClientRects().length) {
        const replacement = row && index >= 0 && body.querySelector('[data-setting=' + CSS.escape(row.dataset.setting!) + ']')
          ?.querySelectorAll<HTMLElement>(controls)[index];
        if (replacement) replacement.focus({preventScroll:true});
        else if (focused === save) (save.disabled ? status : save).focus({preventScroll:true});
      }
    }
  };
  apply.onclick = async () => {
    busy = 'Reopening session…';
    status.classList.remove('editor-saved');
    message = error = '';
    updateStatus();
    try {
      await api(endpoint('/api/session'), 'POST', {id:session, reopen:true, revision:doc!.revision});
      await load('reopened');
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = '';
      updateStatus();
    }
  };
  reload.onclick = () => {
    if (!changes.size) { void load(); return; }
    confirm.hidden = false;
    updateStatus();
    find('#config-cancel').focus();
  };
  find('#config-cancel').onclick = () => { confirm.hidden = true; updateStatus(); reload.focus(); };
  find('#config-discard').onclick = () => void load();
  find('#config-rebase').onclick = () => void load('rebase');
  nav.onkeydown = event => {
    const buttons = [...nav.querySelectorAll('button')], index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft': next = (index + buttons.length - 1) % buttons.length; break;
      case 'ArrowDown':
      case 'ArrowRight': next = (index + 1) % buttons.length; break;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next].click();
    buttons[next].focus({preventScroll:true});
  };
  return {
    root,
    get dirty() { return changes.size > 0||[...drafts].some(([scope,draft])=>scope!==doc?.scope&&draft.changes.length>0); },
    get signingIn() { return logins.size > 0; },
    show() {
      if (!busy && !changes.size && !logins.size) void load();
      else if(section==='mcp')void mcp?.load();
    },
    describe(title: string | undefined, sessionReady: boolean, update?:ConfigurationUpdate|null, connectionsChanged=false) {
      const label = title || session, id = title && title !== session ? session : '';
      if (sessionTitle.textContent !== label) sessionTitle.textContent = label;
      if (sessionId.textContent !== id) sessionId.textContent = id;
      if(section==='mcp'&&(connectionsChanged||(!ready&&sessionReady))&&mcp?.root.getClientRects().length)void mcp.load();
      ready=sessionReady;
      if(doc&&update&&(doc.scope==='session'?update.revision===doc.revision:update.revision===doc.update.revision)&&
        (doc.update.status!==update.status||doc.update.message!==update.message)) {
        doc={...doc,update,pendingReopen:update.status==='pending_reopen'};
        message='';
      }
      updateStatus();
    },
    save() { if (section !== 'rsi' && !save.disabled) save.click(); },
  };
}

export function setupConfiguration(root: HTMLElement) {
  root.classList.add('config-stage');
  const empty = node('section', 'config-empty');
  const project=mcpInventory('/api/mcp/servers',true);
  empty.append(node('h2', '', 'No active session'), node('p', '', 'Open a session to see its connections and edit its settings.'),project.root);
  let id: string | null | undefined, current: ReturnType<typeof createSessionConfiguration> | undefined;
  let description:[string|undefined,boolean,ConfigurationUpdate|null|undefined];
  const drafts = new Map<string, ReturnType<typeof createSessionConfiguration>>();
  root.replaceChildren(loadingPreview('Loading session…'));

  function show() {
    root.hidden=false;
    if(id===undefined)return;
    if(id===null){root.replaceChildren(empty);void project.load();return;}
    if(!current){
      current=drafts.get(id)??createSessionConfiguration(id);
      drafts.delete(id);
      root.replaceChildren(current.root);
    }
    current.show();
    current.describe(...description);
  }

  window.addEventListener('keydown', event => {
    if (root.hidden || !current || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    current.save();
  });
  window.addEventListener('beforeunload', event => {
    if (current?.dirty || current?.signingIn || [...drafts.values()].some(draft => draft.dirty || draft.signingIn)) { event.preventDefault(); event.returnValue = ''; }
  });
  return {
    show,
    setSession(next: string | null, title?: string, ready = false, update?:ConfigurationUpdate|null, connectionsChanged=false) {
      description=[title,ready,update];
      if(next===id){
        if(!root.hidden)current?.describe(...description,connectionsChanged);
        return;
      }
      // Detach the previous editor immediately. A hidden page needs only
      // the new identity until opened, never another Session's draft.
      current?.root.querySelector<HTMLDialogElement>('dialog[open]')?.close();
      if (id && (current?.dirty || current?.signingIn)) drafts.set(id, current);
      current=undefined;
      id=next;
      if(root.hidden)root.replaceChildren();
      else show();
    },
    hide() { current?.root.querySelector<HTMLDialogElement>('dialog[open]')?.close(); root.hidden = true; },
  };
}
