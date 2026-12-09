import {describe,expect,it} from 'vitest';
import {parseApprovedEmoteSource,getEmotePixelProxyUrl,PUBLIC_EMOTE_PROXY_ENDPOINT} from '../src/emotes/pixel-proxy';

describe('shared readable emote endpoint',()=>{
  it.each([
    'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0',
    'https://static-cdn.jtvnw.net/badges/v1/123/2',
    'https://cdn.betterttv.net/emote/573d38b50ffbf6cc5cc38dc9/2x',
    'https://cdn.betterttv.net/emote/abcdef/2x.gif',
    'https://cdn.frankerfacez.com/emote/128054/2',
    'https://cdn.7tv.app/emote/abcd/2x.webp',
    'https://cdn.7tv.gg/emote/abcd/2x.webp',
    'https://d2egosedh0nm8l.cloudfront.net/emotes/4148074/fullsize',
  ])('supports approved provider artwork %s',source=>{
    expect(parseApprovedEmoteSource(source)?.href).toBe(source);
    expect(getEmotePixelProxyUrl(source)).toBe('https://sketchy-chat.vercel.app/api/emote?url='+encodeURIComponent(source));
    expect(getEmotePixelProxyUrl(source,'same-origin')).toBe('/api/emote?url='+encodeURIComponent(source));
  });
  it.each([
    'http://cdn.betterttv.net/emote/id/2x',
    'https://cdn.betterttv.net.evil.example/emote/id/2x',
    'https://cdn.betterttv.net:8080/emote/id/2x',
    'https://user@cdn.betterttv.net/emote/id/2x',
    'https://cdn.betterttv.net/emote/id/2x#fragment',
    'https://cdn.betterttv.net/emote/id/../private',
    'https://cdn.betterttv.net/emote/id/%2e%2e/private',
    'https://cdn.betterttv.net/emote/abc%2fsecret/2x',
    'https://cdn.betterttv.net/private',
    'https://d2egosedh0nm8l.cloudfront.net/emotes/abc/fullsize',
    'https://d2egosedh0nm8l.cloudfront.net/private',
    'https://example.org/emote/id/2x',
    'data:image/png;base64,AAAA',
    'https://cdn.betterttv.net/emote/id/2x?'+ 'a'.repeat(161),
  ])('does not construct a proxy for %s',source=>{
    expect(parseApprovedEmoteSource(source)).toBeNull();
    expect(getEmotePixelProxyUrl(source)).toBeNull();
  });
  it('publishes the existing endpoint without changing provider asset URLs',()=>{
    expect(PUBLIC_EMOTE_PROXY_ENDPOINT).toBe('https://sketchy-chat.vercel.app/api/emote');
  });
});
