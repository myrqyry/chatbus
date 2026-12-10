import {describe,it,expect} from 'vitest';
import {parseRelayCommand,parseRelayServerPacket,RELAY_PROTOCOL_VERSION} from '../src/relay/protocol';

describe('Chatbus relay protocol',()=>{
  it('accepts one bounded provider target connection request',()=>{
    expect(parseRelayCommand(JSON.stringify({type:'connect',platform:'kick',target:' NickWhite '}))).toEqual({
      type:'connect',platform:'kick',target:'NickWhite',protocol:RELAY_PROTOCOL_VERSION,
    });
  });

  it('rejects unsupported platforms, blank/oversized targets, and malformed JSON',()=>{
    for(const input of [
      '{',
      JSON.stringify({type:'connect',platform:'custom',target:'x'}),
      JSON.stringify({type:'connect',platform:'kick',target:'   '}),
      JSON.stringify({type:'connect',platform:'kick',target:'x'.repeat(501)}),
      JSON.stringify({type:'wat'}),
    ]) expect(()=>parseRelayCommand(input)).toThrow();
  });

  it('carries TikTok targets through the existing relay protocol without credentials',()=>{
    expect(parseRelayCommand(JSON.stringify({type:'connect',protocol:1,platform:'tiktok',target:'@creator',apiKey:'not forwarded'}))).toEqual({
      type:'connect',protocol:1,platform:'tiktok',target:'@creator',
    });
  });

});

it('rejects explicitly unsupported protocol versions',()=>{
 expect(()=>parseRelayCommand(JSON.stringify({type:'connect',protocol:2,platform:'kick',target:'fixture'}))).toThrow(/protocol/i);
});

it('accepts typed server packets and reports missing or invalid fields',()=>{
 expect(parseRelayServerPacket(JSON.stringify({type:'ready',protocol:1}))).toEqual({type:'ready',protocol:1});
 expect(()=>parseRelayServerPacket(JSON.stringify({type:'state',state:'unknown'}))).toThrow();
 expect(()=>parseRelayServerPacket(JSON.stringify({type:'event',event:{type:'message'}}))).toThrow();
 expect(()=>parseRelayServerPacket('null')).toThrow();
});
