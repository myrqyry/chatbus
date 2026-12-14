// Controlled transport only; the actual Chatbus IRC adapter handles all frames.
globalThis.WebSocket=class {
 static OPEN=1;
 readyState=0;
 constructor(url){
  if(url!=='wss://irc-ws.chat.twitch.tv:443' && !url.startsWith('wss://irc-ws.chat.twitch.tv'))throw Error('Unexpected fixture destination');
  setTimeout(()=>{this.readyState=1;this.onopen?.({});},5);
 }
 send(line){
  if(line.startsWith('JOIN ')){
   setTimeout(()=>{
    if(this.readyState!==1)return;
    this.onmessage?.({data:':tmi.twitch.tv 001 justinfan12345 :Welcome\r\n@room-id=10 :tmi.twitch.tv ROOMSTATE #garden\r\n'});
    if(this.readyState!==1)return;
    this.onmessage?.({data:'@id=message-1;user-id=42;room-id=10;tmi-sent-ts=1792200000000 :fox!fox@fox PRIVMSG #garden :Hello fixture\r\n'});
   },5);
  }
 }
 close(){this.readyState=3;this.onclose?.({code:1000});}
};
