import {BadRequest} from '../errors.js';

export function object(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new BadRequest('Expected a JSON object.');
  return value as Record<string,unknown>;
}
export function text(value:unknown,label:string):string {
  if(typeof value!=='string'||!value.trim()||value.includes('\0'))throw new BadRequest('Expected '+label+'.');
  return value;
}
export function optionalText(value:unknown,label:string) { return value===undefined?undefined:text(value,label); }
export function strings(value:unknown,label:string):string[] {
  if(!Array.isArray(value))throw new BadRequest('Expected '+label+' as a string array.');
  return value.map(item=>text(item,label));
}
export function boolean(value:unknown,fallback=false) {
  if(value===undefined)return fallback;
  if(typeof value!=='boolean')throw new BadRequest('Expected a boolean.');
  return value;
}
export function identifier(value:unknown) {
  const id=text(value,'a worker ID');
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id))throw new BadRequest('Worker IDs use 1–64 lowercase letters, numbers, hyphens or underscores.');
  return id;
}
export function member<T extends {id:string}>(items:T[],value:unknown,label:string):T {
  const id=text(value,label),result=items.find(item=>item.id===id);
  if(!result)throw new BadRequest('Unknown '+label+': '+id);
  return result;
}
