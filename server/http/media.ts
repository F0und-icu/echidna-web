import {createReadStream} from 'node:fs';
import type {FastifyReply,FastifyRequest} from 'fastify';
import type {MediaFile} from '../storage/media.js';
import {BadRequest} from '../errors.js';

export function mediaQuery(value:unknown):string {
  if(typeof value!=='string'||!value)throw new BadRequest('Expected a media source.');
  return value;
}

export function serveMedia(request:FastifyRequest,reply:FastifyReply,file:MediaFile,immutable=false) {
  const etag='"'+file.hash+'"';
  reply.type(file.type).headers({'ETag':etag,'Accept-Ranges':'bytes',
    'Cache-Control':immutable?'private, max-age=31536000, immutable':'private, no-cache',
    'Content-Disposition':"inline; filename*=UTF-8''"+encodeURIComponent(file.name),
    'Content-Security-Policy':"sandbox; default-src 'none'; style-src 'unsafe-inline'"});
  if(request.headers['if-none-match']===etag)return reply.code(304).send();
  const range=request.headers.range;
  if(range&&(!request.headers['if-range']||request.headers['if-range']===etag)) {
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);
    let start=0,end=file.bytes-1;
    if(match&&(match[1]||match[2])) {
      if(match[1]){start=Number(match[1]);if(match[2])end=Math.min(Number(match[2]),end);}
      else start=Math.max(0,file.bytes-Number(match[2]));
    }
    if(!match||!match[1]&&!match[2]||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=file.bytes) {
      return reply.code(416).header('Content-Range','bytes */'+file.bytes).send();
    }
    return reply.code(206).header('Content-Range',`bytes ${start}-${end}/${file.bytes}`).header('Content-Length',end-start+1)
      .send(createReadStream(file.path,{start,end}));
  }
  return reply.header('Content-Length',file.bytes).send(createReadStream(file.path));
}
