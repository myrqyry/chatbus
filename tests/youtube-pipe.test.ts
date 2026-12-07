import {expect,it,vi} from 'vitest';
import {createYouTubePipe,parseYouTubeRoom} from '../src/companion/youtube-pipe';
import type {YouTubeInnertubeOptions} from '../src/platforms/youtube/innertube';
it('accepts only explicit YouTube targets and preserves case-sensitive video IDs',()=>{
 expect(parseYouTubeRoom('https://youtu.be/AbcdEF12_34?t=2')).toEqual({room:'AbcdEF12_34',target:{liveId:'AbcdEF12_34'}});
 expect(parseYouTubeRoom('https://www.youtube.com/@Creator/live')).toEqual({room:'@creator',target:{handle:'@creator'}});
 expect(parseYouTubeRoom('https://www.youtube.com/watch?v=AbcdEF12_34')?.room).toBe('AbcdEF12_34');
 for(const input of ['https://evil.test/watch?v=AbcdEF12_34','https://youtube.com:444/watch?v=AbcdEF12_34','foo','https://youtube.com/watch?v=AbcdEF12_34&v=xxxxxxxxxxx'])expect(parseYouTubeRoom(input)).toBeNull();
});
it('scopes actual adapter events to the selected room and aborts pending setup',async()=>{
 const close=vi.fn(),write=vi.fn();let options!:YouTubeInnertubeOptions,resolve!:()=>void;
 const owner=createYouTubePipe('AbcdEF12_34',write,async o=>{options=o;await new Promise<void>(r=>resolve=r);return {close};});
 options.onEvent({platform:'youtube',type:'message',timestamp:1,origin:'live',raw:{secret:1},message:{platform:'youtube',id:'m',user:{platform:'youtube',username:'viewer',raw:{secret:1}},timestamp:1,text:'hello',fragments:[]}});
 expect(write.mock.calls[0][0]).toMatchObject({type:'event',event:{channelName:'AbcdEF12_34',message:{channelName:'AbcdEF12_34',text:'hello'}}});
 expect(JSON.stringify(write.mock.calls)).not.toContain('secret');
 owner.close();owner.close();expect(options.signal?.aborted).toBe(true);
 resolve();await vi.waitFor(()=>expect(close).toHaveBeenCalledTimes(1));
 options.onStateChange?.('connected');expect(write).toHaveBeenCalledTimes(1);
});
