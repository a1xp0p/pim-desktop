// Общее ядро звонков PIM Desktop и Android. Сеанс остаётся в штатном транспорте чата.
function pimCalls(send, native = async()=>{}, host=document.body, mobile=false) {
 let active=null, incoming=null, enabled=false, owner=null, picker=null;
 const box=document.createElement('section');
 box.className='pimCall';box.hidden=true;host.append(box);
 box.innerHTML='<div class="pcTop"><strong></strong><button type="button" data-do="mini">Свернуть</button></div><div class="pcInfo" role="status"></div><div class="pcGrid"></div><div class="pcUsers"></div><div class="pcControls"></div>';
 const el=q=>box.querySelector(q), controls=el('.pcControls'),grid=el('.pcGrid'),users=el('.pcUsers');
 function button(parent,title,action,style=''){
  const b=document.createElement('button');b.type='button';b.textContent=title;b.className=style;
  b.onclick=async()=>{b.disabled=true;try{await action()}catch(e){info(String(e))}finally{b.disabled=false}};
  parent.append(b);return b
 }
 function info(text){el('.pcInfo').textContent=text}
 function title(text){el('strong').textContent=text}
 el('[data-do]').onclick=()=>{el('[data-do]').textContent=box.classList.toggle('pcMini')?'Развернуть':'Свернуть'};
 function reset(){
  box.classList.remove('pcMini');el('[data-do]').textContent='Свернуть';
  grid.replaceChildren();users.replaceChildren();controls.replaceChildren();box.hidden=true;info('')
 }
 function stop(c){
  if(!c||active!==c)return;
  active=null;clearTimeout(c.timer);c.pc?.close();c.mic?.stop();c.picture?.stop();
  for(const v of grid.querySelectorAll('video,audio'))v.srcObject=null;
  native('stop').catch(()=>{});reset()
 }
 function dismiss(){
  if(incoming){clearTimeout(incoming.timeout);clearInterval(incoming.ring);incoming.audio?.close().catch(()=>{});incoming=null}
  if(!active)reset()
 }
 function close(){
  picker?.close();enabled=false;owner=null;dismiss();stop(active)
 }
 async function leave(c){
  stop(c);
  if(c.room)await send(c.s,{action:'leave',id:c.room.id}).catch(()=>{})
 }
 function update(s,list){
  if(owner!==s){close();owner=s}
  enabled=Array.isArray(list);
  if(active)return;
  const r=list?.find(r=>r.slot===null&&r.people.length<r.limit);
  if(!r){if(incoming)dismiss();return}
  if(incoming?.id===r.id)return;
  picker?.close();dismiss();incoming={id:r.id};box.hidden=false;title('Входящий вызов · '+person(s,r.from));
  info(r.to.startsWith('@')?(r.video?'Видеоконференция':'Аудиоконференция')+' · '+(s.rooms?.get(r.to)?.name||'Группа'):r.video?'Видеозвонок':'Аудиозвонок');
  button(controls,'Ответить',()=>begin(s,null,false,r),'pcYes');
  if(r.video)button(controls,'С камерой',()=>begin(s,null,true,r));
  button(controls,'Отклонить',async()=>{dismiss();await send(s,{action:'decline',id:r.id})},'pcEnd');
  // Негромкий одиночный сигнал. В фоне Android уведомляет штатная служба.
  try{
   const a=incoming.audio=new AudioContext();
   const ring=()=>{const o=a.createOscillator(),g=a.createGain();o.frequency.value=480;g.gain.value=.035;
    o.connect(g).connect(a.destination);o.start();o.stop(a.currentTime+.32)};
   ring();incoming.ring=setInterval(ring,2600);incoming.timeout=setTimeout(()=>{if(incoming?.id===r.id)clearInterval(incoming.ring)},45000)
  }catch{}
 }
 // Имя может совпадать у нескольких людей. Для маршрутизации используем только логин.
 function person(s,id){
  const name=s.displayNames?.get(id);
  return name&&name!==id?name+' ('+id+')':id
 }
 function reveal(){
  box.classList.remove('pcMini');el('[data-do]').textContent='Свернуть'
 }
 // Выбор адресата не открывает чат и не меняет текущий черновик.
 function dial(s,createGroup){
  if(active||incoming)return reveal();
  if(!enabled||owner!==s||picker)return;
  const dialog=picker=document.createElement('dialog');
  dialog.className='pcDial';
  dialog.innerHTML='<h2>Звонки PIM</h2><input type="search" aria-label="Поиск" placeholder="Имя, логин или группа" autofocus><select aria-label="Кому позвонить" size="8"></select><p role="status"></p><div class="buttons"></div>';
  const [query,list,hint,actions]=dialog.querySelectorAll('input,select,p,div');
  function start(video){
   if(!s.rooms.has(list.value)||owner!==s)return;
   dialog.close();return begin(s,list.value,video)
  }
  const audio=button(actions,'',()=>start(false),'primary'),video=button(actions,'',()=>start(true));
  button(actions,'+ Группа',()=>{dialog.close();createGroup()});
  button(actions,'Закрыть',()=>dialog.close());
  function describe(){
   const id=list.value,g=s.rooms.get(id),group=id.startsWith('@');
   audio.textContent=group?'Аудиоконференция':'Позвонить';
   video.textContent=group?'Видеоконференция':'Видеозвонок';
   audio.disabled=video.disabled=!g||group&&g.members.length<2;
   hint.textContent=!g?'Нет совпадений':group?'Вызов получат все участники группы. До 6 человек одновременно. Состав группы · '+g.members.map(k=>person(s,k)).join(', '):s.present?.has(id)?'В сети PIM':'Нет отметки о присутствии в сети'
  }
  function filter(){
   const term=query.value.trim().toLowerCase(),previous=list.value;
   list.replaceChildren();
   for(const [id,g] of s.rooms){
    const label=id.startsWith('@')?'Группа · '+g.name:person(s,id);
    if(label.toLowerCase().includes(term))list.add(new Option(label,id,false,id===previous))
   }
   if(list.selectedIndex<0&&list.length)list.selectedIndex=0;
   describe()
  }
  query.oninput=filter;list.onchange=describe;filter();
  dialog.onclose=()=>{dialog.remove();if(picker===dialog)picker=null};
  document.body.append(dialog);dialog.showModal()
 }
 function buttons(parent,s,to){
  if(!enabled||!s)return;
  const group=to.startsWith('@');
  button(parent,group?'Аудиоконференция':'Позвонить',()=>begin(s,to,false));
  button(parent,group?'Видеоконференция':'Видеозвонок',()=>begin(s,to,true))
 }
 function media(tag,stream,muted=false){
  const v=document.createElement(tag);v.autoplay=true;v.playsInline=true;v.muted=muted;v.srcObject=stream;
  v.play().catch(()=>{if(!v.isConnected||muted)return;
   const b=button(controls,'Включить звук',async()=>{await v.play();b.remove()})});
  return v
 }
 function draw(c){
  const r=c.room;
  title((r.to.startsWith('@')?'Конференция · '+(c.s.rooms?.get(r.to)?.name||'Группа'):person(c.s,r.from===c.s.user?r.to:r.from))+' · '+r.people.length);
  const key=JSON.stringify(r.people);
  if(c.peopleKey===key)return;c.peopleKey=key;
  users.replaceChildren();
  for(const p of r.people){
   const badge=document.createElement('span');badge.textContent=person(c.s,p.name)+(p.muted?' · без звука':'')+(p.screen?' · экран':'');
   users.append(badge);
   if(r.from===c.s.user&&p.slot!==r.slot)button(badge,'Исключить',()=>send(c.s,{action:'remove',id:r.id,target:p.name}))
  }
  for(const [slot,tile] of c.tiles){
   const p=r.people.find(p=>p.slot===slot);
   tile.hidden=!p||(!p.video&&!p.screen);tile.lastChild.textContent=p?.name||''
  }
 }
 function tile(c,slot,track){
  const t=document.createElement('div'),v=media('video',new MediaStream([track]),true);
  t.append(v,document.createElement('span'));t.hidden=true;grid.append(t);c.tiles.set(slot,t);
  v.ondblclick=()=>v.requestFullscreen?.().catch(()=>{});
  c.peopleKey=null;draw(c)
 }
 // Пользователь сам выбирает окно. После окончания показа камера автоматически не включается.
 async function picture(c,kind){
  if(active!==c)return;
  let next=null;
  if(kind&&kind!==c.kind){
   const stream=kind==='screen'?await navigator.mediaDevices.getDisplayMedia({video:{frameRate:10},audio:false}):
    await navigator.mediaDevices.getUserMedia({video:{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:24}},audio:false});
   next=stream.getVideoTracks()[0];
   if(active!==c){next.stop();return}
   next.onended=()=>{if(c.picture===next)picture(c,null).catch(e=>info(String(e)))}
  }
  try{if(c.video)await c.video.replaceTrack(next)}catch(e){next?.stop();throw e}
  if(active!==c){next?.stop();return}
  c.picture?.stop();c.picture=next;c.kind=next?kind:null;
  c.camera.textContent=c.kind==='camera'?'Выключить камеру':'Камера';
  if(c.share)c.share.textContent=c.kind==='screen'?'Остановить показ':'Экран';
  c.tiles.get(c.room.slot)?.remove();c.tiles.delete(c.room.slot);
  if(next)tile(c,c.room.slot,next);
  c.applied=null
 }
 async function connect(c){
  c.pc?.close();grid.replaceChildren();c.tiles.clear();c.applied=null;c.previous=new Map();
  // Сервер отдаёт временный пароль только при входе в комнату. При повторном
  // offer сохраняем его в объекте звонка. ICE проверяет UDP и резервные пути.
  c.iceServers??=c.room.iceServers||[];
  c.route='';
  const options={bundlePolicy:'max-bundle',iceServers:c.iceServers};
  try{c.pc=new RTCPeerConnection(options)}
  catch(e){
   // Ошибка разбора резервного адреса в старом WebView не должна отключать прямые звонки.
   if(!c.iceServers.length)throw e;
   c.pc=new RTCPeerConnection({...options,iceServers:[]})
  }
  const pc=c.pc;
  c.relayReady=false;
  pc.addEventListener('icecandidate',e=>{
   if(pc===c.pc&&e.candidate?.type==='relay')c.relayReady=true
  });
  c.connectAt=Date.now();
  const room=c.room;
  pc.ontrack=e=>{
   if(active!==c||pc!==c.pc)return;
   const slot=Math.floor(Number(e.transceiver.mid)/2);
   if(e.track.kind==='audio')grid.append(media('audio',new MediaStream([e.track])));
   else tile(c,slot,e.track)
  };
  // Одинаковая нумерация дорожек у всех участников исключает пересогласование при входе.
  for(let i=0;i<room.limit;i++){
   const mine=i===room.slot,opt={direction:mine?'sendonly':'recvonly'};
   const a=pc.addTransceiver(mine?c.mic:'audio',opt);
   const v=pc.addTransceiver(mine&&c.picture?c.picture:'video',opt);
   if(mine){c.audio=a.sender;c.video=v.sender}
  }
  const offer=await pc.createOffer();
  // Запрашиваем FEC и DTX только для Opus. ICE Lite узнаёт адрес клиента из его проверок.
  offer.sdp=offer.sdp.replace(/(a=fmtp:\d+ [^\r\n]*useinbandfec=1[^\r\n]*)/g,'$1;usedtx=1');
  await pc.setLocalDescription(offer);
  if(active!==c)return;
  const answer=await send(c.s,{action:'offer',id:room.id,offer:offer.sdp});
  if(active!==c)return;
  if(answer.ended){stop(c);return}
  await pc.setRemoteDescription(answer);
  if(active!==c)return;
  if(c.picture&&active===c)tile(c,room.slot,c.picture);
  await adapt(c)
 }
 // Резкое снижение и медленное повышение качества защищают речь при колебаниях полосы.
 async function adapt(c){
  const stats=await c.pc.getStats();if(active!==c)return;
  // При смене сети в статистике могут оставаться несколько номинированных пар.
  const selected=[...stats.values()].find(v=>v.type==='transport'&&v.selectedCandidatePairId)?.selectedCandidatePairId;
  let loss=0,rtt=0,jitter=0,kbps=0;
  for(const v of stats.values()){
   if(v.type==='candidate-pair'&&v.state==='succeeded'&&(selected?v.id===selected:v.nominated)){
    const local=stats.get(v.localCandidateId);
    if(local)c.route=local.candidateType==='relay'?(local.relayProtocol==='tls'||local.url?.startsWith('turns:')?'TURN TLS':'TURN TCP'):'UDP';
    rtt=Math.round((v.currentRoundTripTime||0)*1000);kbps=(v.availableOutgoingBitrate||0)/1000
   }
   if(v.type==='remote-inbound-rtp')loss=Math.max(loss,v.fractionLost||0);
   if(v.type==='inbound-rtp'){
    jitter=Math.max(jitter,Math.round((v.jitter||0)*1000));
    const old=c.previous.get(v.id);c.previous.set(v.id,v);
    if(old){const lost=v.packetsLost-old.packetsLost,total=lost+v.packetsReceived-old.packetsReceived;
     if(total>0)loss=Math.max(loss,lost/total)}
   }
  }
  const desired=loss>.09||jitter>120||rtt>650||kbps&&kbps<80?0:
   loss>.04||rtt>400||jitter>70||kbps&&kbps<200?1:
   loss>.015||rtt>230||kbps&&kbps<400?2:3;
  if(desired<=c.auto){c.auto=desired;c.good=0}else if(++c.good>=5){c.auto++;c.good=0}
  const q=c.quality=Math.min(c.auto,+c.mode.value);
  const state=c.pc.connectionState;
  const seconds=c.room.answered?Math.max(0,Math.floor(Date.now()/1000)-c.room.answered):0;
  const duration=Math.floor(seconds/60)+' мин '+seconds%60+' с';
  info((state!=='connected'?'Соединение…':!c.room.answered?'Вызов…':duration)+' · '+(q>=2&&!c.picture&&!c.room.people.some(p=>p.video)?'Голос':['Экономия','Голос','Видео 240p','Видео HD'][q])+(c.route?' · '+c.route:'')+(c.route==='UDP'&&c.iceServers.length?(c.relayReady?' · резерв TURN доступен':c.pc.iceGatheringState==='complete'?' · нет резерва TURN':''):'')+' · RTT '+rtt+' мс · потери '+Math.round(loss*100)+'% · джиттер '+jitter+' мс'+(kbps?' · '+Math.round(kbps)+' Кбит/с':''));
  if(c.applied===q)return;
  for(const sender of [c.audio,c.video]){
   const p=sender.getParameters(),e=p.encodings?.[0];if(!e)continue;
   if(sender===c.audio)e.maxBitrate=[10000,16000,22000,32000][q];
   else{
    e.active=q>=2;e.maxBitrate=q===3?1100000:180000;
    e.maxFramerate=c.kind==='screen'?6:q===3?24:12;
    e.scaleResolutionDownBy=Math.max(1,(c.picture?.getSettings().height||720)/(c.kind==='screen'?900:q===3?720:240))
   }
   await sender.setParameters(p)
  }
  c.applied=q
 }
 async function tick(c){
  if(active!==c)return;
  try{
   const r=await send(c.s,{action:'poll',id:c.room.id,quality:c.quality,muted:!c.mic.enabled,video:!!c.picture&&c.quality>=2,screen:c.kind==='screen'&&c.quality>=2});
   if(active!==c)return;
   if(r.ended){stop(c);return}
   c.last=Date.now();c.room=r;draw(c);
   if(c.pc.connectionState==='connected'){c.connectAt=Date.now();c.retry=0;await adapt(c)}
   else if(Date.now()-c.connectAt>8500){
    if(++c.retry>3){await leave(c);failed('Не удалось установить медиасвязь. Проверьте доступность UDP или TURN на сервере.');return}
    info('Восстанавливаем соединение…');await connect(c)
   }
  }catch(e){
   if(active!==c)return;
   if(/AUTH|REVOKED|401|403/.test(String(e))||Date.now()-c.last>20000){stop(c);failed('Соединение завершено');return}
   info('Повтор подключения · '+String(e))
  }
  if(active===c)c.timer=setTimeout(()=>tick(c),1500)
 }
 function failed(e){reset();box.hidden=false;title('Звонок PIM');info(String(e));button(controls,'Закрыть',reset)}
 async function begin(s,to,video,r=null){
  if(active||incoming&&!r)return reveal();
  if(owner!==s||!enabled)return;
  dismiss();reset();box.hidden=false;title('Подключение');info('Проверяем микрофон…');
  const c=active={s,tiles:new Map(),quality:2,auto:2,good:0,retry:0,last:Date.now()};
  button(controls,'Завершить',()=>leave(c),'pcEnd');
  try{
   const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1}});
   if(active!==c){stream.getTracks().forEach(t=>t.stop());return}
   c.mic=stream.getAudioTracks()[0];
   await native('start');
   if(active!==c){if(!active)await native('stop');return}
   c.room=await send(s,r?{action:'join',id:r.id}:{action:'start',to,video});
   if(active!==c){if(c.room.id)await leave(c);return}
   if(c.room.ended){stop(c);return}
   draw(c);
   const mute=button(controls,'Выключить микрофон',()=>{c.mic.enabled=!c.mic.enabled;mute.textContent=c.mic.enabled?'Выключить микрофон':'Включить микрофон'});
   if(mobile){
    const route=button(controls,'Громкая связь',async()=>{
     await native(c.loud?'normal':'speaker');c.loud=!c.loud;
     route.textContent=c.loud?'Обычный звук':'Громкая связь'
    })
   }
   c.camera=button(controls,'Камера',()=>picture(c,'camera'));
   if(navigator.mediaDevices.getDisplayMedia)c.share=button(controls,'Экран',()=>picture(c,'screen'));
   c.mode=document.createElement('select');c.mode.setAttribute('aria-label','Качество связи');
   for(const [k,v] of [['Авто',3],['Только голос',1],['Экономия',0]])c.mode.add(new Option(k,v));
   controls.append(c.mode);
   if(video)await picture(c,'camera').catch(()=>info('Камера недоступна, продолжим голосом'));
   if(active!==c)return;
   await connect(c);tick(c)
  }catch(e){if(active===c){void leave(c);failed(e)}}
 }
 // В фоне Android сохраняем только голос. Возврат в приложение не включает камеру сам.
 if(mobile)document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&active?.picture)picture(active,null).catch(()=>stop(active))
 });
 window.addEventListener('pagehide',close);
 return {update,buttons,dial,close,begin,leave:()=>active&&leave(active),state:()=>active}
}
