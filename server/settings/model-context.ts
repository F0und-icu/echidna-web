import type {ComposerProvider, ComposerSelection, ComposerSettings} from '../../shared/composer.js';

const selection = ({model, effort}: ComposerSelection) => ({model, effort});
const candidates = (providers: ComposerProvider[]) => providers.filter(provider => !provider.retained)
  .map(({id, model, effort, catalog}) => ({id, model, effort, catalog:catalog === true}));

export type ModelContextRole = 'chat' | 'commander' | 'worker';
export const MODEL_CONTEXT_MARKER = '\n\n[Echidna Web model context; host-supplied configuration data and usage guidance]\n';

/** Display titles and offline fixtures use the task before the explicit host suffix. */
export function withoutModelContext(text: string): string {
  const boundary = text.lastIndexOf(MODEL_CONTEXT_MARKER);
  return boundary === -1 ? text : text.slice(0, boundary);
}

/** Task context uses the public model projection, never configuration documents. */
export function withModelContext(text: string, settings: ComposerSettings, role: ModelContextRole, agentInstructions=''): string {
  if (text.trimStart().startsWith('/')) return text;
  const context = {
    revision:settings.revision,
    resourcesRevision:settings.resourcesRevision,
    current:{
      text:{provider:settings.provider, ...selection(settings.current)},
      vision:{mode:settings.vision.mode, route:settings.vision.route, provider:settings.vision.provider,
        selection:settings.vision.current === null ? null : selection(settings.vision.current)},
    },
    available:{text:candidates(settings.providers), vision:candidates(settings.vision.providers)},
  };
  const authority = role === 'commander'
    ? 'The user selects your own text/vision models and reasoning effort. Never change them through commands or files. '
      + 'You select child Sessions within the user\'s constraints. Read command-context.json in your execution Project; '
      + 'append "help" to its exact argv and invoke run_command to read the current control method, even when your saved Agent methods are older. '
      + 'Do not overwrite persona or method files to refresh this interface. Design or inspect the child\'s persona and methods, then call worker.settings; '
      + 'use worker.models only for a catalog provider; call worker.configure with both returned revision and resourcesRevision; '
      + 'read settings back before task.dispatch. A queued selection applies at the next input boundary, not to the running attempt.'
    : role === 'worker'
    ? 'The commander selects this child Session\'s models and reasoning effort within the user\'s constraints. '
      + 'Use the applied selection; do not change it through control commands, native commands or files. '
      + 'Report a concrete capability mismatch to the commander for a decision.'
    : 'The user selects this Session\'s text/vision models and reasoning effort with the conversation model pickers. '
      + 'You may recommend an available choice and explain the tradeoff; do not change your own configuration through commands or files. '
      + 'For a recommended change, direct the user to the text or vision model picker and its effort choice. This context grants no mission coordination role.';
  return text + MODEL_CONTEXT_MARKER
    + 'Available connections and preset models are shared; each Session keeps its own model and effort. '
    + 'Current selections and available presets below are distinct. These values do not establish model quality, price or unsupported capabilities. '
    + 'For catalog providers use advertised choices; when effort support is unknown, retain the configured effort. '
    + 'Do not read login stores or expose credentials, connection URLs or complete configuration documents.\n'
    + authority + '\n' + (agentInstructions ? '\nAgent operating guide:\n' + agentInstructions + '\n' : '') + JSON.stringify(context);
}
