import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Job } from '../src/types';

export function previewFile(jobs: Job[], id: string) {
  const job=jobs.find(j=>j.jobId===id && j.status==='done');
  if (!job?.file || !fs.existsSync(job.file) || path.dirname(path.resolve(job.file))!==path.resolve(job.directory) || fs.lstatSync(job.file).isSymbolicLink()) throw new Error('This file has moved or been deleted. Download it again to preview it.');
  return {file:job.file,type:job.format==='mp3'?'audio/mpeg':'video/mp4'};
}
export function mediaResponse(jobs: Job[], request: Request): Response {
  try {
    const url=new URL(request.url);
    if(url.hostname!=='saved' || !['GET','HEAD'].includes(request.method)) return new Response(null,{status:403});
    const {file,type}=previewFile(jobs,decodeURIComponent(url.pathname.slice(1)));
    const size=fs.statSync(file).size;
    const range=request.headers.get('range');
    let start=0,end=size-1;
    if (range) {
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(!match || (!match[1]&&!match[2])) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});
      if(!match[1]) start=Math.max(0,size-Number(match[2]));
      else {start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]));}
      if(!Number.isSafeInteger(start)||start>end) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});
    }
    const headers={'Content-Type':type,'Content-Length':String(end-start+1),'Accept-Ranges':'bytes','Cache-Control':'no-store',...(range?{'Content-Range':`bytes ${start}-${end}/${size}`}:{})};
    return new Response(request.method==='HEAD'?null:Readable.toWeb(fs.createReadStream(file,{start,end})) as ReadableStream,{status:range?206:200,headers});
  } catch {return new Response('Saved file unavailable',{status:404});}
}
