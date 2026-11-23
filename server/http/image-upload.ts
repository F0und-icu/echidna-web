import {createWriteStream} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import type {FastifyRequest} from 'fastify';
import {BadRequest} from '../errors.js';

export const uploadLimit = 32 * 1024 * 1024;
const formError = 'Expected one session, one text message and one image.';
type Upload = {session:string; text:string; image:{path:string; name:string}};

export async function withImage(request: FastifyRequest, send: (data: Upload) => Promise<void>) {
  const temp = await mkdtemp(join(tmpdir(), 'echidna-upload-'));
  const path = join(temp, 'image');
  let name: string | undefined, text: string | undefined, session: string | undefined;
  let textBytes = 0;
  try {
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (name !== undefined || part.fieldname !== 'image') {
          part.file.resume();
          throw new BadRequest(formError);
        }
        name = basename(part.filename.replaceAll('\\', '/'));
        if (!name || name === '.' || name === '..' || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) {
          part.file.resume();
          throw new BadRequest('Select an image file with a readable name.');
        }
        await pipeline(part.file, createWriteStream(path, {flags:'wx', mode:0o600}));
        if (part.file.truncated) throw new BadRequest('Images must be 32 MiB or smaller.');
      } else {
        if (typeof part.value !== 'string') throw new BadRequest(formError);
        textBytes += Buffer.byteLength(part.value);
        if (textBytes > uploadLimit || part.valueTruncated) throw new BadRequest('Image upload text fields must total 32 MiB or less.');
        if (part.fieldname === 'session' && session === undefined) session = part.value;
        else if (part.fieldname === 'text' && text === undefined) text = part.value;
        else throw new BadRequest(formError);
      }
    }
    if (session === undefined || text === undefined || name === undefined) throw new BadRequest(formError);
    await send({session, text, image:{path, name}});
  } finally { await rm(temp, {recursive:true, force:true}); }
}
