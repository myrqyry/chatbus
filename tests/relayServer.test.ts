// @vitest-environment node
import {createServer} from 'node:http';
import {connect as connectTcp} from 'node:net';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {WebSocket} from 'ws';
import {attachChatbusRelayServer} from '../src/relay/server';
import type {ChatBusConnectionSpec} from '../src/bus';

const listen=(server:ReturnType<typeof createServer>)=>new Promise<number>((resolve,reject)=>{
  server.once('error',reject);server.listen(0,'127.0.0.1',()=>{
    const address=server.address();if(!address||typeof address==='string')return reject(new Error('no port'));
    resolve(address.port);
  });
});
const closeServer=(server:ReturnType<typeof createServer>)=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));

const nextPackets=(ws:WebSocket,count:number)=>new Promise<any[]>((resolve,reject)=>{
  const packets:any[]=[];const timer=setTimeout(()=>reject(new Error('packet timeout')),3000);
  ws.on('message',raw=>{packets.push(JSON.parse(String(raw)));if(packets.length>=count){clearTimeout(timer);resolve(packets);}});
});

describe('Chatbus relay server',()=>{
  const servers:ReturnType<typeof createServer>[]=[];
  afterEach(async()=>{for(const server of servers.splice(0))if(server.listening)await closeServer(server);});

  it('keeps provider options server-side and relays normalized events/state',async()=>{
    let eventSink:((event:any)=>void)|undefined;let stateSink:((state:any)=>void)|undefined;
    const resolved:ChatBusConnectionSpec={platform:'kick',options:{channel:'nickwhite'}};
    const connect=vi.fn(async(spec:ChatBusConnectionSpec,callbacks:{onEvent:(event:any)=>void;onStateChange:(state:any)=>void})=>{
      expect(spec).toMatchObject(resolved);expect(spec.options.signal).toBeInstanceOf(AbortSignal);eventSink=callbacks.onEvent;stateSink=callbacks.onStateChange;return {close:vi.fn()};
    });
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,path:'/api/chatbus/live',resolveConnection:async request=>{
      expect(request).toEqual({platform:'kick',target:'nickwhite'});return resolved;
    },connect});
    const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:`http://127.0.0.1:${port}`}});
    const packets=nextPackets(ws,3);
    await new Promise<void>((resolve,reject)=>{ws.once('open',()=>resolve());ws.once('error',reject);});
    ws.send(JSON.stringify({type:'connect',platform:'kick',target:'nickwhite'}));
    await vi.waitFor(()=>expect(connect).toHaveBeenCalledTimes(1));
    stateSink?.('connected');
    eventSink?.({type:'message',platform:'kick',timestamp:1,message:{id:'m1',platform:'kick',user:{platform:'kick',username:'u'},text:'hi',fragments:[{type:'text',text:'hi'}],timestamp:1}});
    expect(await packets).toEqual([
      {type:'ready',protocol:1},
      {type:'state',state:'connected'},
      expect.objectContaining({type:'event',event:expect.objectContaining({type:'message',message:expect.objectContaining({id:'m1',text:'hi'})})}),
    ]);
    ws.close();relay.close();
  });

  it('isolates a backlogged socket without dropping ordered events on a healthy socket',async()=>{
    const sinks=new Map<string,(state:any)=>void>();
    const closes=new Map<string,ReturnType<typeof vi.fn>>();
    const connect=vi.fn(async(spec:ChatBusConnectionSpec,callbacks:{onStateChange:(state:any)=>void})=>{
      if(spec.platform!=='kick')throw new Error('unexpected platform');
      const channel=spec.options.channel;
      const close=vi.fn();closes.set(channel,close);sinks.set(channel,callbacks.onStateChange);
      return {close};
    });
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,maxBufferedBytes:1024,
      resolveConnection:request=>({platform:'kick',options:{channel:request.target}}),connect});
    const open=async(target:string)=>{
      const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:`http://127.0.0.1:${port}`}});
      await new Promise<void>((resolve,reject)=>{ws.once('open',()=>resolve());ws.once('error',reject);});
      ws.send(JSON.stringify({type:'connect',platform:'kick',target}));
      await vi.waitFor(()=>expect(sinks.has(target)).toBe(true));
      return ws;
    };
    const slow=await open('slow');const healthy=await open('healthy');
    try{
      const slowClosed=new Promise<number>(resolve=>slow.once('close',resolve));
      const packets=nextPackets(healthy,2);
      // Simulate ws's measured backlog at the transport boundary, while using real sockets.
      const backlog=vi.spyOn(WebSocket.prototype,'bufferedAmount','get').mockReturnValueOnce(1024);
      try{sinks.get('slow')!('connected');}finally{backlog.mockRestore();}
      sinks.get('healthy')!('connecting');
      sinks.get('healthy')!('connected');
      expect(await packets).toEqual([{type:'state',state:'connecting'},{type:'state',state:'connected'}]);
      await vi.waitFor(()=>expect(closes.get('slow')).toHaveBeenCalledTimes(1),{timeout:500});
      expect(await slowClosed).toBe(1006);
      expect(closes.get('healthy')).not.toHaveBeenCalled();
      expect(healthy.readyState).toBe(WebSocket.OPEN);
    }finally{slow.terminate();healthy.terminate();relay.close();}
  });

  it('bounds real TCP backpressure while an independent client keeps receiving in order',async()=>{
    const sinks=new Map<string,(event:any)=>void>();
    const closes=new Map<string,ReturnType<typeof vi.fn>>();
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,maxBufferedBytes:128*1024,
      resolveConnection:request=>({platform:'kick',options:{channel:request.target}}),
      connect:async(spec,callbacks)=>{
        if(spec.platform!=='kick')throw Error('unexpected platform');
        const channel=spec.options.channel;
        const close=vi.fn();closes.set(channel,close);sinks.set(channel,callbacks.onEvent);
        return {close};
      }});
    const clients:WebSocket[]=[];
    const open=async(target:string)=>{
      const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{origin:`http://127.0.0.1:${port}`});
      clients.push(ws);
      await new Promise<void>((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
      ws.send(JSON.stringify({type:'connect',platform:'kick',target}));
      await vi.waitFor(()=>expect(sinks.has(target)).toBe(true));
      return ws;
    };
    try{
      const slow=await open('slow'),healthy=await open('healthy');
      const received:number[]=[];
      healthy.on('message',raw=>{
        const p=JSON.parse(String(raw));
        if(p.type==='event')received.push(Number(p.event.message.id));
      });
      slow.pause(); // actual TCP receive stall, not a bufferedAmount mock
      const text='x'.repeat(16*1024);
      let sent=0;
      for(;sent<1024&&!closes.get('slow')!.mock.calls.length;){
        const end=sent+2;
        for(;sent<end;sent++){
          const event={type:'message',platform:'kick',timestamp:sent,message:{
            id:String(sent),platform:'kick',user:{platform:'kick',username:'u'},text,
            fragments:[{type:'text',text}],timestamp:sent}};
          sinks.get('slow')!(event);sinks.get('healthy')!(event);
        }
        await vi.waitFor(()=>expect(received).toHaveLength(sent),{interval:1,timeout:1000});
      }
      expect(closes.get('slow')).toHaveBeenCalledOnce();
      expect(closes.get('healthy')).not.toHaveBeenCalled();
      expect(received).toEqual(Array.from({length:sent},(_,i)=>i));
      expect(healthy.readyState).toBe(WebSocket.OPEN);
      console.log('Actual slow TCP consumer isolated after',sent,'events');
    }finally{for(const ws of clients){ws.resume();ws.terminate();}relay.close();}
  },15000);

  it('rejects a single outbound packet exceeding the UTF-8 byte budget',async()=>{
    let errorSink!:(error:Error)=>void;
    const close=vi.fn();
    const connect=vi.fn(async(_spec:ChatBusConnectionSpec,callbacks:{onError:(error:Error)=>void})=>{
      errorSink=callbacks.onError;return {close};
    });
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,maxBufferedBytes:128,
      resolveConnection:()=>({platform:'kick',options:{channel:'x'}}),connect});
    const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:`http://127.0.0.1:${port}`}});
    try{
      await new Promise<void>((resolve,reject)=>{ws.once('open',()=>resolve());ws.once('error',reject);});
      ws.send(JSON.stringify({type:'connect',platform:'kick',target:'x'}));
      await vi.waitFor(()=>expect(connect).toHaveBeenCalledTimes(1));
      const closed=new Promise<number>(resolve=>ws.once('close',resolve));
      const messages:string[]=[];ws.on('message',raw=>messages.push(String(raw)));
      errorSink(new Error('é'.repeat(80)));
      await vi.waitFor(()=>expect(close).toHaveBeenCalledTimes(1),{timeout:500});
      expect(await closed).toBe(1006);
      expect(messages).toEqual([]);
    }finally{ws.terminate();relay.close();}
  });

  it('releases a late provider handle when outbound overflow happens during connect',async()=>{
    let finish!:(handle:{close:()=>void})=>void;
    const close=vi.fn();
    const connect=vi.fn((_spec:ChatBusConnectionSpec,callbacks:{onError:(error:Error)=>void})=>{
      callbacks.onError(new Error('x'.repeat(256)));
      return new Promise<{close:()=>void}>(resolve=>{finish=resolve;});
    });
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,maxBufferedBytes:128,
      resolveConnection:()=>({platform:'kick',options:{channel:'x'}}),connect});
    const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:`http://127.0.0.1:${port}`}});
    try{
      await new Promise<void>((resolve,reject)=>{ws.once('open',()=>resolve());ws.once('error',reject);});
      const closed=new Promise<number>(resolve=>ws.once('close',resolve));
      ws.send(JSON.stringify({type:'connect',platform:'kick',target:'x'}));
      expect(await closed).toBe(1006);
      expect(connect).toHaveBeenCalledTimes(1);
      finish({close});
      await vi.waitFor(()=>expect(close).toHaveBeenCalledTimes(1),{timeout:500});
    }finally{ws.terminate();relay.close();}
  });

  it('rejects invalid outbound byte budgets before mounting the relay',()=>{
    const server=createServer();
    for(const maxBufferedBytes of [0,-1,NaN,Infinity,1.5]){
      expect(()=>attachChatbusRelayServer({server,maxBufferedBytes,
        resolveConnection:()=>({platform:'kick',options:{channel:'x'}})})).toThrow(RangeError);
    }
    expect(server.listenerCount('upgrade')).toBe(0);
  });

  it('rejects cross-origin browser upgrades before a provider connection exists',async()=>{
    const connect=vi.fn();const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,path:'/api/chatbus/live',resolveConnection:async()=>({platform:'kick',options:{channel:'x'}}),connect});
    const result=await new Promise<string>(resolve=>{
      const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:'https://evil.example'}});
      ws.once('unexpected-response',(_req,res)=>{resolve(String(res.statusCode));res.resume();});
      ws.once('error',()=>resolve('error'));
    });
    expect(result).toBe('403');expect(connect).not.toHaveBeenCalled();relay.close();
  });

  it('releases a provider handle that resolves after the relay client disconnects',async()=>{
    let finish!: (handle:{close:()=>void})=>void;
    const close=vi.fn();
    let signal:AbortSignal|undefined;
    const connect=vi.fn((spec:ChatBusConnectionSpec)=>{signal=spec.options.signal;return new Promise<{close:()=>void}>(resolve=>{finish=resolve;});});
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,resolveConnection:()=>({platform:'kick',options:{channel:'x'}}),connect});
    const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:`http://127.0.0.1:${port}`}});
    try{
      await new Promise<void>((resolve,reject)=>{ws.once('open',()=>resolve());ws.once('error',reject);});
      ws.send(JSON.stringify({type:'connect',platform:'kick',target:'x'}));
      await vi.waitFor(()=>expect(connect).toHaveBeenCalledTimes(1));
      await new Promise<void>(resolve=>{ws.once('close',()=>resolve());ws.close();});
      expect(signal?.aborted).toBe(true);
      finish({close});
      await vi.waitFor(()=>expect(close).toHaveBeenCalledTimes(1),{timeout:500});
    }finally{ws.terminate();relay.close();}
  });

  it('does not start a provider after the relay client leaves during host resolution',async()=>{
    let finish!: (spec:ChatBusConnectionSpec)=>void;
    const resolveConnection=vi.fn(()=>new Promise<ChatBusConnectionSpec>(resolve=>{finish=resolve;}));
    const connect=vi.fn(async()=>({close:vi.fn()}));
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,resolveConnection,connect});
    const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:`http://127.0.0.1:${port}`}});
    try{
      await new Promise<void>((resolve,reject)=>{ws.once('open',()=>resolve());ws.once('error',reject);});
      ws.send(JSON.stringify({type:'connect',platform:'kick',target:'x'}));
      await vi.waitFor(()=>expect(resolveConnection).toHaveBeenCalledTimes(1));
      await new Promise<void>(resolve=>{ws.once('close',()=>resolve());ws.close();});
      finish({platform:'kick',options:{channel:'x'}});
      await new Promise(resolve=>setImmediate(resolve));
      expect(connect).not.toHaveBeenCalled();
    }finally{ws.terminate();relay.close();}
  });

  it('rejects malformed upgrade URLs cleanly when sole listener and preserves host health',async()=>{
    const connect=vi.fn(async()=>({close:vi.fn()}));
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,path:'/api/chatbus/live',resolveConnection:()=>({platform:'kick',options:{channel:'x'}}),connect});
    try{
      const sendRawUpgrade=(target:string)=>new Promise<string>((resolve,reject)=>{
        const chunks:Buffer[]=[];
        const sock=connectTcp({host:'127.0.0.1',port});
        const timer=setTimeout(()=>{sock.destroy();reject(new Error('raw upgrade timeout'));},2000);
        sock.once('error',err=>{clearTimeout(timer);reject(err);});
        sock.on('data',chunk=>chunks.push(chunk));
        sock.once('close',()=>{clearTimeout(timer);resolve(Buffer.concat(chunks).toString('utf8'));});
        sock.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      const malformed=await sendRawUpgrade('//[');
      expect(malformed).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
      const protocolRelative=await sendRawUpgrade('//evil.example/api/chatbus/live');
      expect(protocolRelative).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
      expect(connect).not.toHaveBeenCalled();

      // Host remains healthy for subsequent valid upgrades.
      const ws=new WebSocket(`ws://127.0.0.1:${port}/api/chatbus/live`,{headers:{Origin:`http://127.0.0.1:${port}`}});
      try{
        const [ready]=await nextPackets(ws,1);
        expect(ready).toEqual({type:'ready',protocol:1});
      }finally{ws.terminate();}
    }finally{relay.close();}
  });

  it('leaves malformed upgrade sockets intact when another upgrade listener is attached',async()=>{
    const connect=vi.fn(async()=>({close:vi.fn()}));
    const server=createServer();servers.push(server);const port=await listen(server);
    const relay=attachChatbusRelayServer({server,path:'/api/chatbus/live',resolveConnection:()=>({platform:'kick',options:{channel:'x'}}),connect});
    let siblingSawIntactSocket=false;
    const sibling=(_req:unknown,socket:{destroyed:boolean;write:(s:string)=>void;destroy:()=>void})=>{
      siblingSawIntactSocket=!socket.destroyed;
      socket.write('HTTP/1.1 418 Teapot\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
    };
    server.on('upgrade',sibling);
    try{
      const response=await new Promise<string>((resolve,reject)=>{
        const chunks:Buffer[]=[];
        const sock=connectTcp({host:'127.0.0.1',port});
        const timer=setTimeout(()=>{sock.destroy();reject(new Error('raw upgrade timeout'));},2000);
        sock.once('error',err=>{clearTimeout(timer);reject(err);});
        sock.on('data',chunk=>chunks.push(chunk));
        sock.once('close',()=>{clearTimeout(timer);resolve(Buffer.concat(chunks).toString('utf8'));});
        sock.write(`GET //[ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      expect(siblingSawIntactSocket).toBe(true);
      expect(response).toMatch(/^HTTP\/1\.1 418 Teapot\r\n/);
      expect(connect).not.toHaveBeenCalled();
    }finally{server.off('upgrade',sibling);relay.close();}
  });

});
