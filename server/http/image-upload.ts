import {createWriteStream} from 'node:fs';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, extname, join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import type {FastifyRequest} from 'fastify';
import {BadRequest} from '../errors.js';

export const uploadLimit = 32 * 1024 * 1024;
const formError = 'Expected one session, one text message and one image or audio file.';
export type Attachment = {path:string;name:string;kind:'image'|'audio'};
type Upload = {session:string; text:string; image:Attachment};

export async function withImage<T>(request: FastifyRequest, send: (data: Upload) => Promise<T>) {
  const temp = await mkdtemp(join(tmpdir(), 'echidna-upload-'));
  let image: Attachment | undefined, text: string | undefined, session: string | undefined;
  let textBytes = 0;
  try {
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (image !== undefined || part.fieldname !== 'image'&&part.fieldname!=='audio') {
          part.file.resume();
          throw new BadRequest(formError);
        }
        const kind=part.fieldname as Attachment['kind'];
        const name = basename(part.filename.replaceAll('\\', '/'));
        if (!name || name === '.' || name === '..' || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) {
          part.file.resume();
          throw new BadRequest('Select an image or audio file with a readable name.');
        }
        const path = join(temp, 'attachment'+extname(name));
        await pipeline(part.file, createWriteStream(path, {flags:'wx', mode:0o600}));
        const limit=kind==='audio'?25*1024*1024:uploadLimit;
        if (part.file.truncated || (await stat(path)).size>limit) throw new BadRequest(kind==='audio'?'Audio files must be 25 MiB or smaller.':'Images must be 32 MiB or smaller.');
        image={path,name,kind};
      } else {
        if (typeof part.value !== 'string') throw new BadRequest(formError);
        textBytes += Buffer.byteLength(part.value);
        if (textBytes > uploadLimit || part.valueTruncated) throw new BadRequest('Image upload text fields must total 32 MiB or less.');
        if (part.fieldname === 'session' && session === undefined) session = part.value;
        else if (part.fieldname === 'text' && text === undefined) text = part.value;
        else throw new BadRequest(formError);
      }
    }
    if (session === undefined || text === undefined || image === undefined) throw new BadRequest(formError);
    // The consumer must finish copying the upload before the temporary directory is removed.
    return await send({session, text, image});
  } finally { await rm(temp, {recursive:true, force:true}); }
}
