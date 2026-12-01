import type {ConversationCursor} from '../../shared/conversation.js';
import {BadRequest} from '../errors.js';

/** The legacy view stays complete; delta readers explicitly name their immutable prefix. */
export function conversationRead(query:Record<string,unknown>):ConversationCursor|null|undefined {
  const first=(value:unknown)=>Array.isArray(value)?value[0]:value;
  const mode=first(query.messages),id=first(query.cursor),after=first(query.after);
  if(mode===undefined&&id===undefined&&after===undefined)return undefined;
  if(mode!=='delta')throw new BadRequest('Use messages=delta to read a conversation suffix.');
  if(id===undefined&&after===undefined)return null;
  if(typeof id!=='string'||!id||typeof after!=='string'||!/^\d+$/.test(after)||!Number.isSafeInteger(Number(after))) {
    throw new BadRequest('Expected a conversation cursor and nonnegative integer prefix.');
  }
  return {id,after:Number(after)};
}
