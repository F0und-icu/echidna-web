import type {ComposerProvider, ComposerSelection, ComposerSettings} from '../../shared/composer.js';

const selection = ({model, effort}: ComposerSelection) => ({model, effort});
const candidates = (providers: ComposerProvider[]) => providers.filter(provider => !provider.retained)
  .map(({id, model, effort, catalog}) => ({id, model, effort, catalog:catalog === true}));

export type ModelContextRole = 'chat' | 'commander' | 'worker';
// Mirror CLI input framing. An absolute path or an unknown slash word
// starts an ordinary model turn and must receive fresh per-input context.
const controls=new Set(['/agent','/agent reload','/agent use','/audio','/capabilities','/compact','/exit',
  '/host context','/image','/memory','/model reload','/paste','/paste --task-selection','/paste --auto-context','/resume','/rsi reconcile','/session release','/stop']);
const commandsWithArgs=['/agent reload ','/agent use ','/audio ','/capabilities ','/domain ','/host context ','/image ','/model reload ','/phase '];
export function nativeCommand(text:string) {
  // Preserve paste framing and the exact spelling of state-changing commands.
  // The read-only context inspector accepts horizontal padding in the composer.
  if(/^[ \t]*\/context[ \t]*$/.test(text))return '/context';
  if(text.startsWith('/')&&(controls.has(text)||commandsWithArgs.some(prefix=>text.startsWith(prefix))))return text;
}
export const MODEL_CONTEXT_MARKER = '\n\n[Echidna Web model context; host-supplied configuration data and usage guidance]\n';

/** Display titles and offline fixtures use the task before the explicit host suffix. */
export function withoutModelContext(text: string): string {
  const boundary = text.lastIndexOf(MODEL_CONTEXT_MARKER);
  return boundary === -1 ? text : text.slice(0, boundary);
}

/** Task context uses the public model projection, never configuration documents. */
export function withModelContext(text: string, settings: ComposerSettings, role: ModelContextRole, agentInstructions=''): string {
  if (nativeCommand(text.trim())) return text;
  const context = {
    revision:settings.revision,
    resourcesRevision:settings.resourcesRevision,
    current:{
      text:{provider:settings.provider, ...selection(settings.current)},
      vision:{mode:settings.vision.mode, route:settings.vision.route, provider:settings.vision.provider,
        selection:settings.vision.current === null ? null : selection(settings.vision.current)},
      ...(settings.media?{media:{image_route:settings.media.image_route,image_capabilities:settings.media.image_capabilities,hosted_image_model:settings.media.hosted_image.model,
        ...Object.fromEntries((['image','speech','transcription'] as const).map(role=>{const selected=settings.media![role];return [role,{provider:selected.provider,model:selected.model,capability_mapping:selected.capability_mapping}];}))}}:{}),
    },
    available:{text:candidates(settings.providers), vision:candidates(settings.vision.providers),
      ...(settings.media?{media:{hosted_image:{provider:settings.provider,availability:settings.media.hosted_image.availability},
        providers:candidates(settings.media.providers),mappings:settings.media.mappings.map(({id,image,speech,transcription})=>({id,image,speech,transcription}))}}:{})},
  };
  const authority = role === 'commander'
    ? 'The user selects your own text/vision/media models and reasoning effort. Never change them through commands or files. '
      + 'You select child Sessions within the user\'s constraints. Use worker_create and native model tools directly. Only for a missing control operation, read command-context.json in your execution Project and '
      + 'append "help" to its exact argv and invoke run_command to read the current control method, even when your saved Agent methods are older. '
      + 'Do not overwrite persona or method files to refresh this interface. Design or inspect the child\'s persona and methods. '
      + 'Use native model_apply once per child before publishing. It checks availability and fit, selects the model, sets the image route and verifies the running configuration. '
      + 'Choose task_selection per child instruction. Set true on an individual task or worker.send only when ambiguous history needs an extra selection request. Default off. '
      + 'A disabled vision route applies to this Session. If a validator warns that a screenshot is missing and the acceptance criteria require one, obtain the original screenshot and have a vision-enabled child inspect it. '
      + 'For screenshots use {"worker":"reader","input":"image"} and set input_modality="image" on the task. Require status applied and a working image route. '
      + 'For a specified model go straight to model_apply. Do not repeat its checks with model_preflight. Reserve model_preflight for inspection alone or model_recommend for alternatives. When applying a recommendation pass both returned revision and resourcesRevision. '
      + 'These replace older worker.settings/models/configure sequences. For manual edits use worker.models only for a catalog provider and read settings back before task.dispatch. '
      + 'A queued selection applies at the next input boundary, not to the running attempt.'
    : role === 'worker'
    ? 'The commander selects this child Session\'s models and reasoning effort within the user\'s constraints. '
      + 'Use the applied selection; do not change it through control commands, native commands or files. '
      + 'Report a concrete capability mismatch to the commander for a decision.'
    : 'The user selects this Session\'s text/vision/media models and reasoning effort with the conversation model pickers. '
      + 'You may recommend an available choice and explain the tradeoff; do not change your own configuration through commands or files. '
      + 'For a recommended change, direct the user to the corresponding text, vision, image, speech or transcription picker. This context grants no mission coordination role.';
  return text + MODEL_CONTEXT_MARKER
    + 'Available connections and preset models are shared; each Session keeps its own model and effort. '
    + 'Current selections and available presets below are distinct. These values do not establish model quality, price or unsupported capabilities. '
    + 'For catalog providers use advertised choices; when effort support is unknown, retain the configured effort. '
    + (settings.media?'Image operations follow current.media.image_route and image_capabilities: dedicated uses only its configured generation or editing tools; '
      + (settings.media.image_route==='codex'
        ? 'For Codex subscription images call generate_image for new images and edit_image with image Artifact IDs for edits when available. '
        : 'text_model uses the current text model\'s built-in image generation tool automatically. ')
      + 'If generation is false, report that image generation is unavailable in this Session. '
      + 'An edit-only third-party provider stays selected for editing; do not fall back to the text model to generate. '
      + 'Do not replace requested model-generated images with Python, SVG or other programmatic drawing unless the user asks for that method. '
      + 'Report actual generation errors instead of silently switching methods. ':'')
    + 'Do not read login stores or expose credentials, connection URLs or complete configuration documents.\n'
    + authority + '\n' + (agentInstructions ? '\nAgent operating guide:\n' + agentInstructions + '\n' : '') + JSON.stringify(context);
}
