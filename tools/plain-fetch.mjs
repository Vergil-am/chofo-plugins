// fetch() over node:https, sending only the headers given (undici adds sec-fetch-mode, which the app doesn't).
import https from 'node:https';import http from 'node:http';import zlib from 'node:zlib';
export async function plainFetch(url,o={}){
  let method=o.method||'GET',body=o.body,redirected=false;
  for(let hop=0;hop<11;hop++){
    const u=new URL(url);const headers=Object.fromEntries(new Headers(o.headers||{}));headers['accept-encoding']='gzip';
    if(body==null)delete headers['content-type'];
    if(body!=null)headers['content-length']=Buffer.byteLength(body);else if(method==='POST')headers['content-length']=0;
    const r=await new Promise((ok,no)=>{const q=(u.protocol==='http:'?http:https).request(u,{method,headers,signal:o.signal||undefined},ok);q.setTimeout(20000,()=>q.destroy(new Error('timeout')));q.on('error',no);q.end(body??undefined)});
    const loc=r.headers.location;
    if(o.redirect!=='manual'&&r.statusCode>=300&&r.statusCode<400&&loc){r.resume();url=new URL(loc,url).href;redirected=true;if(r.statusCode===303||(method==='POST'&&r.statusCode<303)){method='GET';body=null}continue}
    const chunks=[];for await(const c of r)chunks.push(c);let b=Buffer.concat(chunks);if(r.headers['content-encoding']==='gzip')b=zlib.gunzipSync(b);
    const h=new Headers();for(let i=0;i<r.rawHeaders.length;i+=2)h.append(r.rawHeaders[i],r.rawHeaders[i+1]);
    const res=new Response([204,205,304].includes(r.statusCode)?null:b,{status:r.statusCode,headers:h});
    Object.defineProperty(res,'url',{value:url});Object.defineProperty(res,'redirected',{value:redirected});return res;
  }throw new Error('too many redirects')}
