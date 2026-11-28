'use strict';

const $=id=>document.getElementById(id);
const ownServer=location.protocol==='http:'||location.protocol==='https:';
const queryServer=new URLSearchParams(location.search).get('server');
let base=location.hostname.endsWith('.github.io') ? (queryServer||localStorage.getItem('study-server')||'') : (ownServer?location.origin:'');
let identity=null,call=null,joining=false,lobbyBusy=false;
const peers=new Map();
const presence=()=>call && call.room;
const stored=()=> 'study-user:'+base;
const status=message=>{$('status').textContent=message;};
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text||'';return el;};
const button=(text,action)=>{
  const b=node('button',text);
  b.type='button';
  b.onclick=()=>Promise.resolve().then(action).catch(e=>status(e.message));
  return b;
};

async function api(action,input={}){
  let response;
  try{
    response=await fetch(base+'/api/'+action,{
      method:action==='health'?'GET':'POST',
      headers:action==='health'?{}:{'Content-Type':'application/json',...(identity?{Authorization:'Bearer '+identity.token}:{})},
      body:action==='health'?undefined:JSON.stringify(input)
    });
  }catch{throw new Error('공부방 서버에 연결할 수 없어. 서버 주소와 인터넷 연결을 확인해 줘.');}
  const data=await response.json().catch(()=>({}));
  if(!response.ok || (action==='health'&&!data.ok)){
    throw Object.assign(new Error(data.error||'서버 응답을 확인해 줘.'),{code:response.status});
  }
  return data;
}
function form(id,action){
  $(id).onsubmit=e=>{e.preventDefault();Promise.resolve().then(action).catch(error=>status(error.message));};
}
function row(parent,text,...actions){
  const container=node('div');
  container.className='row';
  container.append(node('span',text),...actions);
  parent.append(container);
}
function paint(state){
  $('me').textContent=state.me.name+' · 내 코드 '+state.me.id;
  $('friends').replaceChildren();
  for(const person of state.friends){
    if(person.accepted){
      const label=person.inCall?'공부방 참여 중':state.now-person.seen<15000?'온라인':'오프라인';
      row($('friends'),person.name+' · '+label);
    }else if(person.incoming){
      row($('friends'),person.name+' · 받은 요청',
        button('수락',async()=>{await api('accept',{friend:person.id});await refresh();}),
        button('거절',async()=>{await api('decline',{friend:person.id});await refresh();}));
    }else row($('friends'),person.name+' · 수락 대기');
  }
  if(!state.friends.length) row($('friends'),'친구 코드를 입력해서 추가해.');
  const checked=new Set([...$('invite').querySelectorAll(':checked')].map(x=>x.value));
  $('invite').replaceChildren();
  for(const friend of state.friends.filter(x=>x.accepted)){
    const label=node('label');
    const check=node('input');
    check.type='checkbox';check.value=friend.id;check.checked=checked.has(friend.id);
    label.append(check,' '+friend.name);
    $('invite').append(label);
  }
  if(!$('invite').children.length) $('invite').append(node('span','친구 요청을 수락하면 여기에 표시돼.'));
  $('rooms').replaceChildren();
  for(const room of state.rooms){
    row($('rooms'),room.name+' · '+room.owner+' · 통화 '+room.online+'명',
      button('입장',()=>join(room)));
  }
  if(!state.rooms.length) row($('rooms'),'초대받거나 만든 방이 여기에 나타나.');
}
async function refresh(){
  if(!identity||lobbyBusy||call) return;
  lobbyBusy=true;
  try{paint(await api('state'));}
  catch(e){
    if(e.code===401){
      localStorage.removeItem(stored());identity=null;
      $('lobby').hidden=true;$('register').hidden=false;
    }
    status(e.message);
  }finally{lobbyBusy=false;}
}
async function connect(){
  if(!base){$('serverForm').hidden=false;return;}
  await api('health');
  $('serverForm').hidden=true;
  try{identity=JSON.parse(localStorage.getItem(stored())||'null');}catch{}
  $('register').hidden=!!identity;
  $('lobby').hidden=!identity;
  await refresh();
}
form('serverForm',async()=>{
  const target=new URL($('server').value);
  if(target.protocol!=='https:') throw new Error('HTTPS 서버 주소를 입력해 줘.');
  base=target.origin;
  await connect();
  localStorage.setItem('study-server',base);
});
form('register',async()=>{
  identity=await api('register',{name:$('nickname').value});
  localStorage.setItem(stored(),JSON.stringify(identity));
  $('register').hidden=true;$('lobby').hidden=false;
  await refresh();
});
form('request',async()=>{
  await api('request',{friend:$('friendCode').value});
  $('friendCode').value='';status('친구 요청을 보냈어.');
  await refresh();
});
form('roomForm',async()=>{
  const friends=[...$('invite').querySelectorAll(':checked')].map(x=>x.value);
  await api('create',{name:$('roomName').value,friends});
  $('roomName').value='';
  for(const x of $('invite').querySelectorAll(':checked')) x.checked=false;
  status('공부방을 만들었어. 초대한 친구의 공부방 목록에도 표시돼.');
  await refresh();
});
$('copy').onclick=()=>{
  const code=identity?.id;
  if(!code)return;
  if(navigator.clipboard) navigator.clipboard.writeText(code).then(()=>status('내 친구 코드 '+code+' 복사됨.')).catch(()=>status('내 친구 코드 '+code));
  else status('내 친구 코드 '+code);
};

function tile(name,own=false){
  const card=node('div');
  card.className=own?'tile self':'tile';
  const video=node('video');
  video.autoplay=true;video.playsInline=true;
  video.muted=own||!call.speaker;
  const caption=node('p',name);
  card.append(video,caption);$('tiles').append(card);
  return {card,video,caption};
}
function setButtons(){
  $('mic').setAttribute('aria-pressed',String(call.mic));
  $('mic').textContent=call.mic?'마이크 켜짐':'마이크 꺼짐';
  $('camera').setAttribute('aria-pressed',String(call.camera));
  $('camera').textContent=call.camera?'카메라 켜짐':'카메라 꺼짐';
  $('speaker').setAttribute('aria-pressed',String(call.speaker));
  $('speaker').textContent=call.speaker?'스피커 켜짐':'스피커 꺼짐';
}
function updateSpeaker(){
  const enabled=call.speaker;
  for(const peer of peers.values()){
    peer.video.muted=!enabled;
    peer.video.play().catch(()=>{if(enabled)status('상대 소리가 안 들리면 스피커 버튼을 다시 눌러 줘.');});
  }
  setButtons();
}
$('speaker').onclick=()=>{if(call){call.speaker=!call.speaker;updateSpeaker();}};
for(const [kind,control] of [['audio','mic'],['video','camera']]){
  $(control).onclick=async()=>{
    const current=call;
    if(!current)return;
    const enabled=!current[control];
    if(!enabled){
      for(const track of current.stream.getTracks().filter(x=>x.kind===kind)) track.enabled=false;
      current[control]=false;setButtons();return;
    }
    let track=current.stream.getTracks().find(x=>x.kind===kind&&x.readyState==='live');
    $(control).disabled=true;
    try{
      if(!track){
        const added=await navigator.mediaDevices.getUserMedia({[kind]:true});
        if(call!==current){added.getTracks().forEach(t=>t.stop());return;}
        track=added.getTracks()[0];
        current.stream.addTrack(track);
        await Promise.all([...peers.values()].map(peer=>peer.transceivers[kind].sender.replaceTrack(track)));
      }
      if(call!==current)return;
      track.enabled=true;current[control]=true;setButtons();
    }catch{status((control==='mic'?'마이크':'카메라')+' 권한과 사용 가능한 기기를 확인해 줘.');}
    finally{$(control).disabled=false;}
  };
}
async function send(current,to,message){
  if(call!==current)return;
  await api('signal',{room:current.room,connection:current.connection,to,message});
}
function closePeer(id){
  const peer=peers.get(id);
  if(!peer)return;
  peer.pc.close();peer.card.remove();peers.delete(id);
}
function createPeer(person,current){
  const pc=new RTCPeerConnection({iceServers:current.ice});
  const ui=tile(person.name);
  const remote=new MediaStream();
  ui.video.srcObject=remote;
  const transceivers={};
  const peer={...ui,pc,transceivers,candidates:[]};
  peers.set(person.id,peer);
  for(const kind of ['audio','video']){
    const track=current.stream.getTracks().find(x=>x.kind===kind);
    transceivers[kind]=pc.addTransceiver(track||kind,{direction:'sendrecv'});
  }
  pc.ontrack=event=>{
    remote.addTrack(event.track);
    ui.video.play().catch(()=>{if(call===current&&current.speaker)status('상대방 소리를 들으려면 스피커 버튼을 다시 눌러 줘.');});
  };
  pc.onicecandidate=event=>{
    if(event.candidate) send(current,person.id,{candidate:event.candidate.toJSON()}).catch(()=>{});
  };
  pc.onconnectionstatechange=()=>{
    ui.caption.textContent=person.name+({connected:' · 연결됨',failed:' · 연결 실패',disconnected:' · 다시 연결 대기'}[pc.connectionState]||' · 연결 중');
    if(pc.connectionState==='failed') status('친구와 회선을 연결하지 못했어. 다른 네트워크에서는 TURN 중계 서버가 필요할 수도 있어.');
  };
  return peer;
}
async function poll(current){
  if(call!==current)return;
  try{
    const result=await api('poll',{room:current.room,connection:current.connection,cursor:current.cursor});
    if(call!==current)return;
    for(const [id,peer] of peers) if(!result.peers.some(x=>x.id===id&&x.connection===peer.connection)) closePeer(id);
    for(const person of result.peers){
      if(peers.has(person.id))continue;
      const peer=createPeer(person,current);
      peer.connection=person.connection;
      if(identity.id<person.id){
        await peer.pc.setLocalDescription(await peer.pc.createOffer());
        await send(current,person.id,{description:peer.pc.localDescription.toJSON()}).catch(()=>{});
      }
    }
    for(const message of result.signals){
      if(call!==current)return;
      current.cursor=message.id;
      const peer=peers.get(message.sender);
      if(!peer||peer.connection!==message.senderConnection)continue;
      try{
        const {description,candidate}=message.payload;
        if(description){
          await peer.pc.setRemoteDescription(description);
          for(const queued of peer.candidates.splice(0)) await peer.pc.addIceCandidate(queued).catch(()=>{});
          if(description.type==='offer'){
            await peer.pc.setLocalDescription(await peer.pc.createAnswer());
            await send(current,message.sender,{description:peer.pc.localDescription.toJSON()});
          }
        } else if(peer.pc.remoteDescription) await peer.pc.addIceCandidate(candidate);
        else peer.candidates.push(candidate);
      }catch{if(call===current)status('통화 연결 중 일부 정보를 받지 못했어. 계속 안 되면 방에 다시 들어와 줘.');}
    }
  }catch(e){
    if(call!==current)return;
    status(e.message);
    if(e.code===409||e.code===401){await leave(false);return;}
  }
  if(call===current)current.timer=setTimeout(()=>poll(current),1000);
}
async function join(room){
  if(joining||presence())return;
  if(!window.RTCPeerConnection||!navigator.mediaDevices?.getUserMedia)throw new Error('HTTPS 주소를 Safari나 Chrome에서 열어 줘.');
  joining=true;
  try{
    const stream=new MediaStream();
    const result=await api('join',{room:room.id});
    call={room:room.id,connection:result.connection,ice:result.ice,cursor:0,stream,mic:false,camera:false,speaker:false};
    $('lobby').hidden=true;$('call').hidden=false;$('callName').textContent=room.name;
    $('tiles').replaceChildren();
    const self=tile('나',true);self.video.srcObject=stream;
    setButtons();
    status('입장했어. 필요한 마이크, 카메라, 스피커를 켜 줘.');
    poll(call);
  }finally{joining=false;}
}
async function leave(notify=true){
  const current=call;
  if(!current)return;
  call=null;clearTimeout(current.timer);
  current.stream.getTracks().forEach(track=>track.stop());
  for(const id of peers.keys())closePeer(id);
  $('tiles').replaceChildren();$('call').hidden=true;$('lobby').hidden=false;
  if(notify)await api('leave',{room:current.room,connection:current.connection}).catch(e=>status(e.message));
  await refresh();
}
$('leave').onclick=()=>leave();
window.addEventListener('pagehide',()=>{if(call)leave(false);});
setInterval(refresh,4500);
connect().catch(e=>{status(e.message);$('serverForm').hidden=false;});
