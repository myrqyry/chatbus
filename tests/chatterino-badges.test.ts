import {describe,it,expect,vi} from 'vitest';
import {createChatterinoBadgeLoader} from '../src/identity/chatterino';

const row={tooltip:'Chatterino Supporter',image1:'https://cdn.example/one.png',image2:'https://cdn.example/two.png',image3:'https://cdn.example/three.png',users:['123','456']};
describe('Chatterino public Twitch badge catalog',()=>{
 it('uses the current global fetch by default',async()=>{
  const fetcher=vi.fn(async()=>Response.json({badges:[row]}));
  vi.stubGlobal('fetch',fetcher);
  try{
   const result=await createChatterinoBadgeLoader()('123');
   expect(result).toMatchObject({ok:true,value:[{provider:'chatterino'}]});
   expect(fetcher).toHaveBeenCalledOnce();
  }finally{vi.unstubAllGlobals();}
 });
 it('coalesces all user IDs into one catalog request and preserves real scales',async()=>{
  const fetcher=vi.fn(async()=>Response.json({badges:[row]}));
  const load=createChatterinoBadgeLoader(fetcher);
  const [a,b]=await Promise.all([load('123'),load('456')]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith('https://api.chatterino.com/badges',expect.objectContaining({credentials:'omit',redirect:'error'}));
  expect(a).toEqual(b);
  expect(a).toMatchObject({ok:true,value:[{provider:'chatterino',scope:'user',title:row.tooltip,images:[{url:row.image1,scale:1},{url:row.image2,scale:2},{url:row.image3,scale:3}]}]});
  expect(await load('789')).toEqual({ok:true,value:[]});
  expect(await load('name')).toEqual({ok:true,value:[]});
  expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it('rejects unsafe images and ambiguous membership; never uses the username',async()=>{
  const load=createChatterinoBadgeLoader(async()=>Response.json({badges:[{...row,image1:'javascript:alert(1)',image2:'http://cdn.example/a.png',image3:'https://user:pass@cdn.example/a.png'},{...row,users:[123,'00123']},{...row,image1:'https://cdn.example/safe.png',users:['123']}] }));
  const result=await load('123');
  expect(result.value).toHaveLength(1);
  expect(result.value?.[0]?.images[0]?.url).toBe('https://cdn.example/safe.png');
 });
 it('bounds response size and caches failures before retry',async()=>{
  let now=0;
  const fetcher=vi.fn().mockResolvedValueOnce(new Response('x'.repeat(512*1024+1))).mockResolvedValueOnce(Response.json({badges:[row]}));
  const load=createChatterinoBadgeLoader(fetcher,()=>now);
  expect(await load('123')).toMatchObject({ok:false,value:null});
  expect(await load('456')).toMatchObject({ok:false,value:null});
  expect(fetcher).toHaveBeenCalledTimes(1);
  now=61_000;expect(await load('123')).toMatchObject({ok:true});
  expect(fetcher).toHaveBeenCalledTimes(2);
 });
});
