import assert from 'node:assert/strict';
import test from 'node:test';
import { promptMessages } from '../public/assets/requests/prompt.js';

const prompt = 'Summarize the field notes.';
const transcript = [{role: 'user', text: prompt}];
const inputText = text => ({type: 'input_text', text});

test('primary request keeps the exact composed instructions and role text in wire order', () => {
  const instructions = 'Use memory_read before memory_write.\n\nYou are a concise field notes editor.\n';
  const wire = {
    instructions, tools: [{name: 'read_file'}], previous_response_id: 'wire-id',
    input: [
      {type: 'message', role: 'user', content: [
        inputText('{"kind":"project_snapshot_full"}'), inputText('# Field notes\n'),
        inputText('Input chat:project-example'), inputText(prompt),
        {type: 'input_image', image_url: 'data:image/png;base64,dGVzdA=='},
      ]},
      {type: 'reasoning', content: [{type: 'reasoning_text', text: 'internal'}]},
      {type: 'function_call', role: 'assistant', content: [{type: 'output_text', text: 'arguments'}]},
      {type: 'function_call_output', output: 'notes payload'},
      {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Review is Friday.'}]},
    ],
  };
  assert.deepEqual(promptMessages(JSON.stringify(wire), transcript), [
    {role: 'system', text: instructions}, {role: 'user', text: prompt},
    {role: 'assistant', text: 'Review is Friday.'},
  ]);
});

test('selector shows only its actual operator input, including a bounded excerpt', () => {
  const input = {text: 'Summarize', inspected_bytes: 9, total_bytes: 26,
    source_origin: 'operator_input', source_authority: 'operator_assertion'};
  const project = () => promptMessages(JSON.stringify({input: [{role: 'user', content: [
    inputText('TASK_CONTEXT_CANDIDATES_V1\n' + JSON.stringify({input, context: [{excerpt: 'private notes'}]})),
  ]}]}), transcript);
  assert.deepEqual(project(), [{role: 'user', text: 'Summarize'}]);
  input.source_origin = 'session_projection';
  assert.deepEqual(project(), []);
});

test('operator JSON stays readable, tool context remains hidden and missing data stays empty', () => {
  const text = '{ "user": "data" }';
  const wire = JSON.stringify({input: [
    {role: 'developer', content: 'Answer briefly.'},
    {role: 'user', content: text},
    {role: 'user', content: 'TASK_CONTEXT_CANDIDATES_V1\nmalformed'},
    {role: 'tool', content: text},
  ]});
  assert.deepEqual(promptMessages(wire, [{role: 'user', text}]), [
    {role: 'developer', text: 'Answer briefly.'}, {role: 'user', text},
  ]);
  assert.deepEqual(promptMessages(wire), [{role: 'developer', text: 'Answer briefly.'}]);
  for (const missing of [null, '', 'invalid raw private text', '{}']) {
    assert.deepEqual(promptMessages(missing), []);
  }
});
