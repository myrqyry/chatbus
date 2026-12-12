import type { ChatMessage } from '../../types/chat';
import type { Emote } from '../../types/emotes';
import { parseApprovedEmoteSource } from '../../emotes/pixel-proxy';

type Platform = 'twitch' | 'kick' | 'youtube';
type Part = {type:'text';text:string}|{type:'emote';text:string;source:string;imageUrl:string;zeroWidth:boolean};
type Span = {name:string;type:string;startIndex:number;endIndex:number;imageUrl:string};

// Preserve provider identity and original CDN assets. Never forward arbitrary
// custom URLs, proxy routes, badges or mismatched emote IDs.
function approved(emote:Emote,platform:Platform):string|undefined {
  if(typeof emote.url!=='string'||typeof emote.id!=='string'||!emote.id||emote.id.length>128)return;
  if(emote.provider==='youtube'){
    if(platform==='youtube'&&/^https:\/\/yt3\.ggpht\.com\/[A-Za-z0-9_-]+(?:=[A-Za-z0-9_-]+)?$/.test(emote.url)&&emote.url.length<=700)return emote.url;
    return;
  }
  const url=parseApprovedEmoteSource(emote.url);
  if(!url||url.search)return;
  const path=url.pathname.split('/');
  const native=emote.provider===platform;
  if(native&&platform==='twitch'&&url.hostname==='static-cdn.jtvnw.net'&&path[1]==='emoticons'&&path[2]==='v2'&&path[3]===emote.id&&path.length===7)return emote.url;
  if(native&&platform==='kick'&&url.hostname==='d2egosedh0nm8l.cloudfront.net'&&path[2]===emote.id)return emote.url;
  if(path[1]!=='emote'||path[2]!==emote.id)return;
  if(emote.provider==='7tv'&&['cdn.7tv.app','cdn.7tv.gg'].includes(url.hostname)||
     emote.provider==='bttv'&&url.hostname==='cdn.betterttv.net'||
     emote.provider==='ffz'&&url.hostname==='cdn.frankerfacez.com')return emote.url;
}

/** Reconstruct positions from normalized fragments, never search the entire
 * message for an emote name. A lost whitespace separator between layered
 * emotes is recovered from the original text. Ambiguity falls back to text. */
export function projectMessageEmotes(message:ChatMessage,platform:Platform){
  const text=message.text;
  const plain=()=>({parts:[{type:'text',text}] as Part[],emotes:[] as Span[]});
  const parts:Part[]=[],emotes:Span[]=[];
  let cursor=0;
  const appendText=(value:string)=>{
    if(!value)return;
    const last=parts.at(-1);
    if(last?.type==='text')last.text+=value;
    else parts.push({type:'text',text:value});
  };
  const append=(value:string,emote?:Emote)=>{
    if(!value||!text.startsWith(value,cursor))return false;
    const startIndex=cursor;
    cursor+=value.length;
    const imageUrl=emote&&emote.modifier!=='hidden'&&emote.code===value?approved(emote,platform):undefined;
    if(imageUrl&&emote){
      parts.push({type:'emote',text:value,source:emote.provider,imageUrl,zeroWidth:emote.zeroWidth||emote.modifier==='overlay'});
      emotes.push({name:value,type:emote.provider,startIndex,endIndex:cursor-1,imageUrl});
    }else appendText(value);
    return true;
  };
  if(!Array.isArray(message.fragments)||message.fragments.length>512)return plain();
  for(const fragment of message.fragments){
    if(fragment.type==='emote'){
      if(!append(fragment.text,fragment.emote))return plain();
      const pending=[...fragment.overlays,...fragment.modifiers];
      if(pending.length>64)return plain();
      while(pending.length){
        const space=/^\s+/u.exec(text.slice(cursor))?.[0];
        if(space&&!append(space))return plain();
        // Match a whole token in original order. Equal codes with conflicting
        // identities/roles are ambiguous and must not be guessed.
        const token=/^\S+/u.exec(text.slice(cursor))?.[0];
        const matches=pending.filter(e=>e.code===token);
        if(!token||matches.length!==1)return plain();
        const layer=matches[0]!;
        pending.splice(pending.indexOf(layer),1);
        if(!append(token,layer))return plain();
      }
    }else if(!append(fragment.text))return plain();
    if(parts.length>256||emotes.length>128)return plain();
  }
  // The wire projection duplicates URLs in parts and positional arrays.
  // Fall back before an emote-heavy message can exceed the frame budget.
  return cursor===text.length && Buffer.byteLength(JSON.stringify({parts,emotes}))<=32000?{parts,emotes}:plain();
}

export function compatibilityMessageParts(message:ChatMessage,platform:Platform){
  const {parts,emotes}=projectMessageEmotes(message,platform);
  if(platform==='kick')return {parts};
  if(platform==='youtube')return {parts,emotes};
  // Modern Twitch documentation uses Pascal case; independent widgets
  // also consume the pinned SDK's camel-case names. Keep exact aliases
  // of the same validated span, not alternative positions or assets.
  const aliases={parts,emotes:emotes.map(e=>({...e,Name:e.name,Type:e.type,StartIndex:e.startIndex,EndIndex:e.endIndex,ImageUrl:e.imageUrl}))};
  return Buffer.byteLength(JSON.stringify(aliases))<=32000?aliases:{parts:[{type:'text',text:message.text}],emotes:[]};
}
