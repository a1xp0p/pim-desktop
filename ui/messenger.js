'use strict';
// Вложение приходит из PIM или Telegram в Base64.
function decodeChatBytes(encoded){
 const binary=atob(encoded),bytes=new Uint8Array(binary.length);
 for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i);
 return bytes
}
// Загружаем только видимые растровые изображения. При ошибке остаётся обычная
// кнопка скачивания. Текст сообщения и внешние ссылки не служат источником картинки.
function previewChatImage(button,file,load){
 const ext=/\.(jpe?g|png|gif|webp|bmp|avif)$/i.exec(file.name)?.[1];
 if(!ext)return;
 const list=$('messages');
 const observer=new IntersectionObserver(async entries=>{
  if(!entries.some(entry=>entry.isIntersecting))return;
  observer.disconnect();
  let url;
  try{
   const bytes=await load();
   if(!button.isConnected)return;
   const type='image/'+ext.toLowerCase().replace(/^jpg$/,'jpeg');
   url=URL.createObjectURL(new Blob([bytes],{type}));
   const img=new Image();img.alt=file.name;img.src=url;
   await img.decode();
   if(!button.isConnected)return;
   const end=list.scrollHeight-list.scrollTop-list.clientHeight<45;
   button.title='Скачать · '+file.name;button.classList.add('chatImage');button.replaceChildren(img);
   if(end)list.scrollTop=list.scrollHeight
  }catch{button.title='Просмотр недоступен. Скачать файл'}
  finally{if(url)URL.revokeObjectURL(url)}
 },{root:list,rootMargin:'150px'});
 observer.observe(button)
}
// Серверные диалоги живут только в текущем сеансе. Профиль, экспорт
// и локальные контакты не получают чужую переписку и данные входа.
// Догружаем только пропущенный участок. Не сдвигаем основной курсор до
// получения всех страниц, иначе сбой сети оставит пробел в истории.
async function previousMessages(s,r,request){
 const extra=[];
 for(const [id,g] of Object.entries(r.groups)){
  const join=g.changes?.findLast(c=>c.guest===s.user);
  if(!join||join.remove||s.joins?.get(id)===join.id)continue;
  const until=Math.min(join.until,s.cursor);
  let after=0;
  while(after<until){
   const page=await request({op:'history',id,after,until});
   if(page.cursor<=after||page.cursor>until)throw Error('Ошибка страницы истории');
   extra.push(...page.messages);after=page.cursor
  }
 }
 s.joins=new Map(Object.entries(r.groups).map(([id,g])=>[id,g.changes?.findLast(c=>c.guest===s.user)?.id]));
 return extra
}
// Разрешение живёт в сеансе конкретного аккаунта. Не переносим его с экспортом профиля.
function mobileAssistant(api,current) {
 const remote=command=>api({op:'assistant',command});
 const owned=s=>s===current()&&!s.leaving&&!s.blocked&&s.agent&&s.agent.owner===s.accounts?.[s.user];
 function report(s,text){
  s.agentStatus=text;
  if(current()===s&&$('mobileStatus'))$('mobileStatus').textContent=text
 }
 async function settings(s,body){
  const area=document.createElement('section');
  area.innerHTML='<h3>Мобильный ИИ</h3><p>Запросы с вашего аккаунта выполняются на этом ПК до выхода или закрытия PIM. Модель может читать разрешённые задачи, календарь и данные. Ответы сохраняются на сервере. Возможны расходы на ИИ.</p><select aria-label="Модель мобильного ИИ"></select> <button type="button" disabled></button><p id="mobileStatus" role="status"></p>';
  body.append(area);
  const select=area.querySelector('select'),button=area.querySelector('button');
  function paint(){
   select.disabled=!!s.agent;
   button.textContent=s.agent?'Отключить':'Включить';
   button.disabled=!s.agent&&!select.value;
   report(s,s.agentStatus||'Отключено')
  }
  paint();
  if(!s.address.startsWith('https://'))return report(s,'Требуется подключение по HTTPS');
  button.onclick=()=>{
   if(s.agent){
    s.agent=null;
    report(s,'Отключено. Уже принятое задание может завершиться.')
   }else{
    const owner=s.accounts?.[s.user];
    if(!owner||!s.online)return report(s,'Дождитесь подключения к серверу и повторите');
    s.agent={owner,model:select.value};
    report(s,'Ожидание запросов');
    poll(s)
   }
   paint()
  };
  try{
   const db=await invoke('ai_load');
   if(current()!==s||!area.isConnected)return;
   for(const m of db?.models||[])select.add(new Option(m.name+' · '+m.model,m.id));
   const model=s.agent?.model||db?.last;
   if(model&&[...select.options].some(o=>o.value===model))select.value=model;
   if(!select.value)report(s,'Сначала настройте подключение ИИ');
   paint()
  }catch{report(s,'Не удалось загрузить настройки ИИ')}
 }
 // Работа модели не задерживает обычную синхронизацию. После обрыва повторяем только доставку ответа.
 async function poll(s){
  if(!owned(s)||s.agentBusy||!ready||profileBusy||!cats.length||testingMode)return;
  const agent=s.agent;
  if(!agent.outbox&&assistant.mobileBusy())return;
  s.agentBusy=true;
  try{
   if(!agent.outbox){
    // До подтверждения выдачи сохраняем билет. После запуска модели повторяем только finish.
    const ticket=(agent.ticket??=crypto.randomUUID());
    const job=await remote({action:'take',owner:agent.owner,ticket});
    agent.ticket=null;
    agent.deadline=Date.now()+900000;
    if(!owned(s)||agent!==s.agent)return;
    if(!job.id)return report(s,'Включено · ожидание запросов');
    report(s,'Готовлю ответ…');
    let answer,failed=false;
    try{
     answer=await invoke('ai_mobile',{job,model:agent.model,category:cats[0].id,day:date()})
    }catch{
     failed=true;
     answer='Desktop не смог выполнить запрос. Проверьте подключение ИИ и занятость модели.'
    }
    agent.outbox={action:'finish',id:job.id,ticket,answer,failed};
   }
   if(!owned(s)||agent!==s.agent)return;
   if(Date.now()>agent.deadline){agent.outbox=null;return report(s,'Время доставки ответа истекло')}
   await remote(agent.outbox);
   agent.outbox=null;
   if(owned(s)&&s.agent===agent)report(s,'Ответ доставлен')
  }catch{
   if(owned(s)&&s.agent===agent)report(s,agent.outbox?'Повторю доставку ответа':'Проверьте связь и версию PIM Server')
  }finally{s.agentBusy=false}
 }
 return {settings,poll}
}
function internalMessenger(left,body,right,run,local,prefs,save,contacts,decorate){
 const period=()=>Number.isInteger(prefs.pollSeconds)&&prefs.pollSeconds>=1&&prefs.pollSeconds<=3600?prefs.pollSeconds:3;
 let session=null,connecting=false;
 const api=request=>invoke('messenger',{request});
 const mobile=mobileAssistant(api,()=>session);
 const calls=pimCalls((s,command)=>session===s?api({op:'call',command}):Promise.reject('AUTH'));
 // Долгий интервал синхронизации задач не должен скрывать короткий входящий звонок.
 setInterval(async()=>{
  const s=session;
  if(!s?.online||s.blocked||!s.hasCalls||s.checkingCalls||period()<=4)return;
  s.checkingCalls=true;
  try{const rooms=await api({op:"call",command:{action:"list"}});if(s===session)calls.update(s,rooms)}
  catch{}finally{s.checkingCalls=false}
 },3000);
 const visible=()=>!$('hubView').hidden&&$('internalList')?.dataset.active==='yes';
 const channel=(s,m)=>m.to===s.user?m.from:m.to;
 async function trustText(ca){
  if(!ca)return 'Системные сертификаты';
  const bytes=Uint8Array.from(atob(ca),c=>c.charCodeAt(0));
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return 'Центр PIM · SHA-256 '+Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
 }
 const authMessage='Проверьте логин и пароль. Для повторного входа удалите сохранённые данные.';
 const account=(address,user,remember)=>({address,user,remember,rows:[],cursor:0,rooms:new Map(),read:{},drafts:new Map(),to:'',task:null});
 function updateState(s){
  const label=s.blocked?s.error:s.error?'Локальный режим · '+s.error+'. Повтор через '+period()+' с':s.resume?'Подключение…':'На связи · '+s.user;
  if($('internalState'))$('internalState').textContent=s.online?'':label;
  if($('serverState'))$('serverState').textContent=label;
  if($('toChats'))$('toChats').disabled=!s.online;
  if($('retryServer'))$('retryServer').hidden=!s.error||s.busy;
  document.body.classList.toggle('hasServer',!!s.online);
  $('talkNav').title=label;
  if(!s.online)$('talkNav').textContent='Коммуникации · офлайн'
 }
 // Восстановление не задерживает открытие локального профиля. Пароль остаётся в Rust.
 async function auto(){
  try{
   const saved=await api({op:'saved'});
   if(!saved||session||connecting)return;
   const s=session=account(saved.address,saved.user,true);s.ca=saved.ca;
   s.resume=true;if($('pimLogin'))settings();updateState(s);sync(s)
  }catch(err){status(String(err),true)}
 }
 function settings(){
  // Вход, автовход и выход перерисовывают только серверную часть профиля.
  const body=$('profileServer'),right=$('profilePolling');
  const s=session;
  right.innerHTML=`<h2>Сервер PIM</h2><form id="pollSettings"><label>Периодичность опроса сервера, сек<input type="number" value="${period()}" min="1" max="3600" required></label><button class="primary">Сохранить</button></form><p>Единый интервал для сообщений, задач и повторного подключения. От 1 до 3600 секунд.</p><p>Используйте доверенную сеть или WireGuard. По HTTP пароль, задачи, файлы и сообщения передаются открыто.</p><p>Автовход использует диспетчер учётных данных Windows. Экспорт профиля не содержит пароль и ключ сеанса.</p>`;
  $('pollSettings').onsubmit=e=>{
   e.preventDefault();
   const before=period(),form=e.currentTarget;
   prefs.pollSeconds=form.elements[0].valueAsNumber;form.inert=true;
   save().then(()=>{
    status('Интервал опроса сохранён');
    if(session&&!session.busy&&!session.blocked){clearTimeout(session.timer);const current=session;current.timer=setTimeout(()=>sync(current),period()*1000);updateState(current)}
   }).catch(err=>{prefs.pollSeconds=before;status(String(err),true)}).finally(()=>form.inert=false)
  };
  if(s){
   body.innerHTML='<h2>'+esc(s.user)+'</h2><p>'+esc(s.address)+'</p><p id="serverState" role="status"></p><p>'+(s.remember?'Автовход включён':'Вход до конца сеанса')+'</p><div class="buttons"><button class="primary" id="toChats">К диалогам</button><button id="retryServer">Повторить сейчас</button><button id="signOut">'+(s.remember?'Выйти и забыть данные':'Выйти')+'</button></div>';
   const trust=document.createElement('p');trust.style.overflowWrap='anywhere';body.prepend(trust);
   if(s.address.startsWith('https://'))trustText(s.ca).then(t=>trust.textContent='HTTPS · '+t);
   else trust.textContent='HTTP без шифрования';
   updateState(s);
   mobile.settings(s,body);
   $('toChats').onclick=run(()=>desk.internal());
   $('retryServer').onclick=()=>{s.blocked=false;sync(s)};
   $('signOut').onclick=run(async()=>{
    if(s.leaving)return;
    s.leaving=true;
    try{if(s.remember)await api({op:'forget'})}
    catch(err){s.leaving=false;throw err}
    calls.close();clearTimeout(s.timer);session=null;document.body.classList.remove('hasServer');
    $('talkNav').textContent='Коммуникации';$('talkNav').title='';
    await api({op:'logout'});if($('signOut'))settings()
   });return
  }
  body.innerHTML='<form class="internalForm" id="pimLogin"><label>Адрес сервера<input required name="address" placeholder="https://pim.example.ru:8941"></label><label>Профиль подключения PIM<input type="file" id="pimProfile" accept=".json,.pim"></label><small id="pimTrust" style="overflow-wrap:anywhere"></small><button type="button" id="clearPimProfile" hidden>Сбросить профиль</button><label>Логин<input required name="user" autocomplete="off"></label><label>Пароль<input required name="password" type="password" autocomplete="off"></label><label class="personCheck"><input type="checkbox" name="remember">Запомнить и подключаться автоматически</label><button class="primary">Войти</button><p role="alert"></p></form>';
  const form=body.firstChild;
  let ca='';
  $('clearPimProfile').onclick=()=>{ca='';form.elements.address.readOnly=false;form.elements.address.value='';$('pimProfile').value='';$('pimTrust').textContent='';$('clearPimProfile').hidden=true;form.elements.password.value=''};
  $('pimProfile').onchange=async e=>{
    const f=e.target.files[0];if(!f)return;
    form.inert=true;
    try{
     if(f.size>16384)throw Error();
     const p=JSON.parse(await f.text());
     if(!/^[a-z0-9.-]+$/i.test(p.host)||!Number.isInteger(p.port)||p.port<1||p.port>65535||typeof p.ca!=='string')throw Error();
     const label=await trustText(p.ca);
     form.elements.password.value='';
     form.elements.address.value='https://'+p.host+':'+p.port;
     form.elements.address.readOnly=true;ca=p.ca;
     $('clearPimProfile').hidden=false;
     $('pimTrust').textContent=label+' · Перед входом сверьте с панелью сервера';
    }catch{form.querySelector('p').textContent='Не удалось импортировать профиль PIM'}
    finally{form.inert=false}
  };
  form.onsubmit=e=>{
   e.preventDefault();if(form.inert||connecting||session)return;
   const address=form.elements.address.value.trim(),user=form.elements.user.value.trim(),remember=form.elements.remember.checked;
   connecting=form.inert=true;
   api({op:'login',address,user,ca,password:form.elements.password.value,remember}).then(()=>{
    const s=session=account(address,user,remember);s.ca=ca;s.online=true;
    updateState(s);sync(s);if($('pimLogin'))settings();
    status('Выполнен вход на сервер PIM')
   }).catch(err=>form.querySelector('p').textContent=String(err)==='AUTH'?'Проверьте логин и пароль':String(err)).finally(()=>{connecting=form.inert=false;form.elements.password.value=''})
  }
 }
 // Один запрос синхронизации за раз. Запоздалый ответ старого сеанса игнорируем.
 async function sync(s){
  if(session!==s)return;
  if(s.busy){s.again=true;return}
  clearTimeout(s.timer);s.busy=true;updateState(s);
  try{
   if(s.resume){
    await api({op:'resume',address:s.address,user:s.user});
    if(session!==s)return;
    s.resume=false
   }
   const r=await api({op:'sync',after:s.cursor});
   if(session!==s)return;
   const callsChanged=s.hasCalls!==Array.isArray(r.calls);
   s.hasCalls=Array.isArray(r.calls);
   const extra=await previousMessages(s,r,api);
   if(session!==s)return;
   const rooms=new Map();
   for(const [id,g] of Object.entries(r.groups))rooms.set('@'+id,g);
   // В старых версиях сервера справочника имён нет. Адресатом всегда остаётся логин.
   s.displayNames=new Map(Object.entries(r.displayNames||{}));
   for(const u of r.users)if(u!==s.user)rooms.set(u,{name:s.displayNames.get(u)||u,members:[s.user,u]});
   const changed=JSON.stringify(s.rooms.get(s.to))!==JSON.stringify(rooms.get(s.to));
   if(extra.length||[...s.rooms.keys()].some(id=>!rooms.has(id))){
    const merged=new Map([...s.rows,...extra].filter(m=>rooms.has(channel(s,m))).map(m=>[m.seq,m]));
    s.rows=[...merged.values()].sort((a,b)=>a.seq-b.seq)
   }
   // Старые серверы не сообщают присутствие. Не считаем весь справочник активным.
   s.present=new Set(r.online||[]);
   s.membership=r.membership;s.invites=r.invitations;s.accounts=r.accounts;
   s.rows.push(...r.messages);s.rooms=rooms;s.cursor=r.cursor;s.read=r.read;s.again||=r.more;s.error='';s.online=true;
   calls.update(s,r.calls);
   if(visible()){
    if(s.newGroup&&rooms.has(s.newGroup)){s.to=s.newGroup;s.newGroup=null;conversation(s)}
    else if(!s.to&&rooms.size&&!s.task){s.to=rooms.keys().next().value;conversation(s)}
    else if(changed||callsChanged)conversation(s);
    else if(r.messages.some(m=>channel(s,m)===s.to))history(s);
   }
   roster(s);
   s.accounts=r.accounts;
   if(s.agent&&s.agent.owner!==s.accounts?.[s.user])s.agent=null;
   mobile.poll(s);
   if(r.tasks&&r.accounts){
    try{await sharedTasks.sync(directory(),r.tasks,api,()=>session===s&&!s.leaving)}
    catch(err){if(String(err)==='AUTH')throw err;status('Обмен задачами · '+err,true)}
   }
  }catch(err){
   s.online=false;s.again=false;
   if(session===s&&$('internalList'))contacts(s,s.counts);
   // После перезапуска сервера старый ключ недействителен. Один раз
   // обновляем его, а при отказе пароля прекращаем автоматические входы.
   if(['AUTH','REVOKED'].includes(String(err)))calls.close();
   if(String(err)==='REVOKED'){
    s.blocked=true;s.error='Сеанс отозван администратором. Войдите заново.';
    if(s.remember){await api({op:'forget'});s.remember=false}
   }else if(String(err)==='AUTH'){
    if(s.remember&&!s.resume){s.resume=true;s.again=true;s.error=''}
    else{s.blocked=true;s.error=s.remember?authMessage:'Сеанс завершён. Выйдите и войдите снова.'}
   }else s.error=String(err)
  }
  finally{
   s.busy=false;
   if(session===s){
    if(visible()&&!s.error)$('messages')?.onscroll?.();
    updateState(s);
    if(!s.blocked)s.timer=setTimeout(()=>sync(s),s.again?0:period()*1000);
    s.again=false
   }
  }
 }
 function roster(s){
  const counts=new Map();
  for(const m of s.rows)if(m.from!==s.user&&m.seq>(s.read[channel(s,m)]||0))counts.set(channel(s,m),(counts.get(channel(s,m))||0)+1);
  const unread=[...counts.values()].reduce((a,b)=>a+b,0);
  $('talkNav').textContent='Коммуникации'+(unread?' · '+unread:'');
  s.counts=counts;
  if($('internalList'))contacts(s,counts);
 }
 // Сервер возвращает имя и размер вместе с данными. Проверяем их до просмотра и сохранения.
 async function chatBytes(s,m){
  const reply=await api({op:'chatfile',seq:m.seq});
  if(session!==s||reply.name!==m.file.name)throw Error('Вложение недоступно');
  const bytes=decodeChatBytes(reply.bytes);
  if(bytes.length!==m.file.size)throw Error('Вложение изменилось');
  return bytes
 }
 async function attachment(s,m,button){
  button.disabled=true;
  try{
   const bytes=await chatBytes(s,m);
   if(!button.isConnected)return;
   const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
   const a=document.createElement('a');
   a.download=m.file.name.replace(/[\\/:*?"<>|\u202a-\u202e]/g,'_');a.href=url;a.click();
   setTimeout(()=>URL.revokeObjectURL(url),60000)
  }catch(err){status(String(err),true)}
  finally{button.disabled=false}
 }
 function history(s,first=false){
  const el=$('messages'),end=first||el.scrollHeight-el.scrollTop-el.clientHeight<45;
  const rows=s.rows.filter(m=>channel(s,m)===s.to);
  // При новом сообщении сохраняем уже загруженные картинки этого диалога.
  const files=new Map([...el.querySelectorAll('[data-chat-file]')].map(b=>[b.dataset.chatFile,b]));
  el.innerHTML=rows.map(m=>`<article class="${m.from===s.user?'outgoing':'incoming'}"><small>${esc(m.from)} · ${stamp(m.at)}</small>${m.task?'<button data-reply="'+esc(m.seq)+'">↩ Задача · '+esc(m.task.title)+'</button>':''}<div>${esc(m.text)}</div></article>`).join('')||'<p class="sub">Здесь пока нет сообщений</p>';
  rows.forEach((m,index)=>{
   if(!m.file)return;
   const cached=files.get(String(m.seq));
   if(cached){el.children[index].append(cached);return}
   const button=document.createElement('button');
   button.dataset.chatFile=m.seq;
   button.textContent='↓ '+m.file.name+' · '+Math.ceil(m.file.size/1024)+' КБ';
   button.onclick=()=>attachment(s,m,button);
   el.children[index].append(button);
   previewChatImage(button,m.file,()=>chatBytes(s,m))
  });
  body.querySelector('.discussionBar')?.remove();
  $('talkActions').querySelector('.channelTabs')?.remove();
  $('talkActions').querySelector('[data-create-contact]')?.remove();
  decorate(s,rows,body.querySelector('.internalForm textarea'));
  if(end)el.scrollTop=el.scrollHeight;
  el.onclick=e=>{
   const seq=e.target.closest('[data-reply]')?.dataset.reply;
   if(seq){s.task=rows.find(m=>m.seq===+seq).task;conversation(s)}
  };
  const last=rows.at(-1),to=s.to;
  el.onscroll=()=>{
   if(!last||!visible()||!document.hasFocus()||el.scrollHeight-el.scrollTop-el.clientHeight>45||last.seq<=(s.read[to]||0))return;
   s.read[to]=last.seq;roster(s);
   api({op:'read',to,seq:last.seq}).catch(()=>{})
  };
  el.onscroll()
 }
 function conversation(s){
  const to=s.to,g=s.rooms.get(to),task=s.task;
  $('talkActions').replaceChildren();
  $('hubTitle').textContent=g?.name||'Внутренняя переписка';
  right.innerHTML=g?'<div class="cap">'+(to.startsWith('@')?'Группа':'Личный чат')+'</div><h2>'+esc(g.name)+'</h2><p>'+g.members.map(esc).join(' · ')+'</p>':'';
  if(!g){body.innerHTML=(task?'<h2>Обсудить задачу · '+esc(task.title)+'</h2>':'')+'<p>Выберите получателя слева или создайте группу.</p>';return}
  const key=JSON.stringify([to,task?.id]),draft=s.drafts.get(key)||{text:'',id:crypto.randomUUID()};
  s.drafts.set(key,draft);
  body.innerHTML='<div id="messages"></div>'+(task?'<div class="buttons"><button id="cancelTopic">×</button>Комментарий к задаче · '+esc(task.title)+'</div><small>Участники получат название и идентификатор задачи вместе с комментарием.</small>':'')+'<form class="internalForm"><textarea required rows="3" maxlength="8000" placeholder="Сообщение"></textarea><div class="buttons"><button class="primary">Отправить</button></div></form>';
  if(task)$('cancelTopic').onclick=()=>{s.task=null;conversation(s)};
  const form=body.lastChild,input=form.firstChild;
  const members=document.createElement('div');members.className='buttons channelTabsPim';
  $('talkActions').append(members);
  calls.buttons(members,s,to);
  if(to.startsWith('@')){
   const info=document.createElement('span');info.className='groupMembers';
   info.textContent=g.members.join(' · ')+(g.owner?'':' · Владелец не назначен');body.prepend(info)
  }
  if(s.membership&&(!to.startsWith('@')||g.owner===s.user)){
   const button=document.createElement('button');button.textContent='+ Участник';
   button.onclick=()=>membership(s,to,g);members.append(button);
   if(to.startsWith('@')&&g.members.length>1){
    const remove=document.createElement('button');remove.textContent='Исключить';
    remove.onclick=()=>membership(s,to,g,true);members.append(remove)
   }
  }
  input.required=false;
  const pick=document.createElement('input'),attach=document.createElement('button');
  pick.type='file';pick.hidden=true;attach.type='button';
  form.querySelector('.buttons').prepend(attach,pick);
  attach.title='Прикрепить файл';attach.setAttribute('aria-label',attach.title);
  const refresh=()=>{if(draft.file)attach.textContent='× '+draft.file.name;else attach.innerHTML=paperclip};
  function choose(file){
   if(file?.size>8*1024*1024)return status('Файл больше 8 МиБ',true);
   draft.file=file;draft.id=crypto.randomUUID();refresh()
  }
  attach.onclick=()=>draft.file?choose(null):pick.click();
  pick.onchange=()=>{if(pick.files.length)choose(pick.files[0]);pick.value=''};
  input.onpaste=e=>{
   const file=e.clipboardData?.files[0];
   if(file&&!draft.file){e.preventDefault();choose(file)}
  };
  refresh();
  dictation.attach(input,form.querySelector('button.primary'));
  input.dataset.route=key;
  input.value=draft.text;input.oninput=()=>{draft.text=input.value;draft.id=crypto.randomUUID()};
  form.onsubmit=e=>{
   e.preventDefault();if(dictation.busy(input)||draft.sending||(!draft.text.trim()&&!draft.file))return;
   draft.sending=true;form.inert=true;
   const {id,file,text}=draft;
   // UUID сохраняется при повторе. Старый сервер отклонит sendfile целиком.
   const send=async()=>{
    const message={op:'send',to,text,id,task};
    if(file){
     const bytes=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=()=>reject(Error('Не удалось прочитать файл'));
      reader.readAsDataURL(file)
     });
     message.op='sendfile';message.file={name:file.name,bytes}
    }
    if(session!==s||s.leaving)throw Error('Сеанс завершён');
    return api(message)
   };
   send().then(()=>{
    if(session!==s)return;
    if(id===draft.id){
     s.drafts.delete(key);
     if(s.to===to&&visible()&&s.task?.id===task?.id)conversation(s)
    }
    sync(s)
   }).catch(err=>status('Не подтверждено. Повторите отправку. '+err,true)).finally(()=>{draft.sending=false;form.inert=false})
  };
  history(s,true);input.focus()
 }
 function createGroup(s){
  const dialog=document.createElement('dialog');
  dialog.innerHTML='<form class="internalForm"><h2>Новая группа</h2><label>Название<input name="title" maxlength="80" required></label><p>Вы и выбранные участники</p>'+[...s.rooms.keys()].filter(k=>!k.startsWith('@')).map(k=>'<label class="personCheck"><input name="member" type="checkbox" value="'+esc(k)+'">'+esc(s.rooms.get(k).name)+'</label>').join('')+'<div class="buttons"><button type="button">Отмена</button><button class="primary">Создать</button></div><p role="alert"></p></form>';
  document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
  dialog.querySelector('button').onclick=()=>dialog.close();
  const form=dialog.firstChild,id=crypto.randomUUID();
  form.onsubmit=e=>{
   e.preventDefault();if(form.inert)return;
   const fields=new FormData(form),members=fields.getAll('member'),error=form.lastChild;
   if(!members.length){error.textContent='Выберите участников';return}
   form.inert=true;
   api({op:'group',id,name:fields.get('title').trim(),members}).then(()=>{
    dialog.close();if(session!==s)return;
    s.newGroup='@'+id;sync(s)
   }).catch(err=>error.textContent=String(err)).finally(()=>form.inert=false)
  }
 }
 // Сервер повторно сверяет владельца и ревизию состава при подтверждении.
 function membership(s,to,g,remove=false){
  const group=to.startsWith('@'),id=crypto.randomUUID();
  const choices=[...s.rooms.keys()].filter(k=>!k.startsWith('@')&&g.members.includes(k)===remove);
  if(!choices.length)return status('Нет доступных участников');
  const rows=s.rows.filter(m=>channel(s,m)===to),until=rows.at(-1)?.seq||0;
  const caption=remove?'Дальнейший доступ будет закрыт. Уже скачанные файлы останутся у участника.':
   (group?'Участнику будут доступны все сообщения и файлы.':'После согласия собеседника будет создана группа с копией истории и файлов. Новые личные сообщения останутся в этом чате.');
  agenda.modal(remove?'Исключить из группы':'Добавить участника',`<label>Сотрудник<select name="guest">${choices.map(u=>`<option>${esc(u)}</option>`).join('')}</select></label><p>${caption}</p><small>Загружено сообщений · ${rows.length} ${rows.length?stamp(rows[0].at)+' — '+stamp(rows.at(-1).at):''}</small>`,async ({guest})=>{
   if(s!==session)throw Error('Сеанс завершён');
   await api(group?{op:'member',id:to.slice(1),guest,revision:g.changes.length,change:id,remove}:{op:'invite',id,guest,peer:to,until});
   status(group?'Состав обновлён':'Запрошено согласие собеседника');sync(s)
  },remove?'Исключить':group?'Добавить с историей':'Запросить согласие')
 }
 function requests(){
  const s=session,box=$('requests');if(!s||!box)return;
  box.replaceChildren();
  for(const [id,v] of Object.entries(s.invites||{})){
   const b=document.createElement('button');b.textContent='Приглашение от '+v.from;box.append(b);
   b.onclick=()=>agenda.modal('Передать историю?',`<p>${esc(v.from)} предлагает добавить ${esc(v.guest)} в новую группу с копией ваших сообщений и файлов по № ${v.until} включительно.</p><select name="decision"><option value="no">Отклонить</option><option value="yes">Согласен передать историю</option></select>`,async ({decision})=>{
    if(session!==s)throw Error('Сеанс завершён');
    await api({op:'decide',id,accept:decision==='yes'});sync(s)
   },'Подтвердить')
  }
 }
 function select(room){
  const s=session;if(!s?.rooms.has(room))return;
  show(visible()&&s.task?{id:s.task.id,name:s.task.title}:null,room)
 }
 function show(task,room){
  const s=session;if(!s)return;
  s.task=task?{id:task.id,title:task.name}:null;
  if(room)s.to=room;
  else if(task)s.to=channelForTask(s,task.id);
  else if(!s.to&&s.rooms.size)s.to=s.rooms.keys().next().value;
  left.onclick=body.onclick=right.onclick=null;
  local(true);conversation(s);roster(s);updateState(s);sync(s)
 }
 function channelForTask(s,id){
  const m=s.rows.findLast(m=>m.task?.id===id);
  return m?channel(s,m):''
 }
 // Контактам нужны только адрес и логины. Группы и данные входа не передаём.
 function directory(){
  const s=session;
  if(!s?.online)return null;
  return {server:new URL(s.address).origin,user:s.user,accounts:s.accounts,displayNames:s.displayNames,users:[...s.rooms.keys()].filter(k=>!k.startsWith('@')).sort()}
 }
 // Меняем тот же объект, который использует открытая форма. Отправка остаётся отдельной командой пользователя.
 function putDraft(key,text){
  const [room]=JSON.parse(key);
  if(!session?.rooms.has(room))throw Error('Диалог PIM недоступен');
  const draft=session.drafts.get(key)||{};
  if(draft.sending||draft.text||draft.file)throw Error('В чате уже есть черновик');
  draft.text=text;draft.id=crypto.randomUUID();session.drafts.set(key,draft);
  const input=body.querySelector('form.internalForm textarea');
  if(input?.dataset.route===key)input.value=text;
  return {id:draft.id}
 }
 function dial(){
  const s=session;
  if(!s?.online){status('Нет связи с PIM Server. Проверьте подключение в настройках профиля.',true);return}
  if(!s.hasCalls){status('Для звонков нужен PIM Server версии 2.0 или новее.',true);return}
  calls.dial(s,()=>{
   // После создания группы синхронизация откроет её в переписке PIM.
   if(!visible())show();
   createGroup(s)
  })
 }
 return {settings,show,auto,directory,requests,select,putDraft,dial,session:()=>session,counts:()=>session?.counts||new Map(),group:()=>session&&createGroup(session),sync:()=>session&&sync(session),active:()=>!!session?.online,visible}
}

// Интеграционная проверка в отдельном профиле с двумя учебными пользователями.
async function testInternal(port,phase){
 const wait=async(fn,label)=>{
  for(let i=0;i<450;i++){if(fn())return;await new Promise(resolve=>setTimeout(resolve,80))}
  throw Error(label+' '+$('notice').textContent+' '+(document.querySelector('.internalForm [role=alert]')?.textContent||''))
 };
 async function login(user){
  await desk.open('settings');document.querySelector('[data-page=profile]').click();
  const form=document.querySelector('.internalForm');
  form.elements.address.value='http://127.0.0.1:'+port;
  form.elements.user.value=user;form.elements.password.value='test';form.elements.remember.checked=phase==='save';form.requestSubmit();
  await wait(()=>$('toChats'),'login');await desk.internal();await wait(()=>document.querySelector('[data-room]'),'roster')
 }
 async function logout(){
  await desk.open('settings');document.querySelector('[data-page=profile]').click();$('signOut').click();await wait(()=>$('pimLogin'),'logout')
 }
 const send=async text=>{
  const field=document.querySelector('.internalForm textarea');
  field.value=text;field.dispatchEvent(new Event('input'));field.form.requestSubmit();
  await wait(()=>$('messages').textContent.includes(text),'send')
 };
 // Повторный запуск проходит без ввода пароля при выключенном сервере.
 if(phase==='resume'){
  await desk.autoConnect();
  await desk.open('settings');document.querySelector('[data-page=profile]').click();
  await wait(()=>$('serverState')?.textContent.includes('Локальный режим'),'offline');
  await wait(()=>$('toChats')&&!$('toChats').disabled,'reconnect');
  await desk.internal();await wait(()=>document.querySelector('[data-room="two"],[data-pim-peer="two"]'),'users');
  // Сервер сбросит ключи после контрольного сообщения. Клиент должен
  // заново войти и получить следующий ответ без повторов старой истории.
  document.querySelector('[data-room="two"],[data-pim-peer="two"]').click();
  await send('ready');
  await wait(()=>$('messages')?.textContent.includes('restarted'),'server restart');
  if($('messages').querySelectorAll('article').length!==3)throw Error('duplicate');
  // Имитируем второе устройство с тем же аккаунтом. Локальная правка
  // должна сохраниться до явного выбора одной из двух редакций.
  const cached=tasks.find(t=>t.shared&&t.requester===people[0].id);
  if(cached){
   selected=cached;card();
   const request={op:'task',id:cached.shared.id};
   const remote=await invoke('messenger',{request});
   change('name','Локальная версия');clearTimeout(timer);
   remote.body.name='Вторая версия';
   await invoke('messenger',{request:{...request,edit:{base:remote.revision,body:remote.body,comment:'Второе окно',op:crypto.randomUUID()}}});
   if(!await flush())throw Error('save conflict');
   await wait(()=>cached.shared.conflict,'conflict');
   if(cached.name!=='Локальная версия')throw Error('lost edit');
   await sharedTasks.action(cached,'resolve');
   const compare=$('agendaDialog').firstChild;
   compare.elements.choice.value='remote';compare.requestSubmit();
   await wait(()=>!$('agendaDialog').open&&cached.name==='Вторая версия'&&!cached.shared.queue.length,'resolve conflict')
  }
  await logout();
  if(await invoke('messenger',{request:{op:'saved'}}))throw Error('forget');
  return
 }
 await login('one');
 const actions=document.querySelector('#hubLeft .contactActions');
 if(actions?.children.length!==4||new Set([...actions.children].map(b=>b.offsetTop)).size!==1||actions.scrollWidth>actions.clientWidth+1)throw Error('PIM contact row');
 // Проверяем команды именно в шапке, пока собеседник ещё не добавлен в контакты.
 if(!phase){
  if(!$('talkActions').querySelector('[data-create-contact]')||!$('talkActions').querySelector('[data-bind]')||
     !$('addGroup').previousElementSibling.matches('[data-person="new"]')||$('internalState').textContent)throw Error('PIM chat header')
 }
 if(phase==='save'){
  const saved=await invoke('messenger',{request:{op:'saved'}});
  if(saved?.user!=='one'||saved.password!==undefined)throw Error('credentials');
  const cached=tasks.find(t=>t.shared&&t.requester===people[0].id);
  if(cached)await wait(()=>cached.shared.history.at(-1)?.comment==='После выхода'&&!cached.shared.queue.length,'offline queue');
  return
 }
 // Один таймер для чатов и задач. Изменяем через форму, проверяем запись в профиль.
 await desk.open('settings');document.querySelector('[data-page=profile]').click();
 const polling=$('pollSettings');polling.elements[0].value=1;polling.requestSubmit();
 await wait(()=>!polling.inert,'poll');
 if((await invoke('agenda_load',{area:'preferences'})).pollSeconds!==1)throw Error('poll setting');
 await desk.internal();
 // Проверяем выбор именно пользователя сервера и повторное открытие карточки.
 await desk.contact(null,{name:'Peer '+crypto.randomUUID()});
 const contactCard=$('agendaDialog').firstChild;
 contactCard.elements.pimChoice.value='two';contactCard.requestSubmit();
 await wait(()=>!$('agendaDialog').open,'bind');
 const peer=people.find(p=>p.name===contactCard.elements.title.value);
 if(peer?.routes.pimServer!=='http://127.0.0.1:'+port||peer.routes.pimLogin!=='two')throw Error('account');
 await desk.contact(peer.id);
 const edit=$('agendaDialog').firstChild;
 if(edit.elements.pimChoice.value!=='two')throw Error('reopen');
 const fields=newFields('Общее поручение');
 fields.assignee=peer.id;fields.sendToServer=true;
 fields.attachments=[{name:'example.txt',size:3,id:await invoke('mail_part',new Uint8Array([1,2,3]))}];
 await createTask(fields);
 const original=selected;
 edit.elements.pimChoice.value='';edit.requestSubmit();
 await wait(()=>!$('agendaDialog').open,'unlink');
 if(people.find(p=>p.id===peer.id).routes.pimLogin)throw Error('unlink');
 await wait(()=>original.shared.revision===1,'publish');
 await desk.internal();document.querySelector('[data-room="two"]').click();
 const transfer=new DataTransfer();
 transfer.items.add(new File([new Uint8Array([0,1,2,255])],'Файл.txt'));
 const picker=document.querySelector('.internalForm input[type=file]');
 picker.files=transfer.files;picker.onchange();
 await send('direct <hello>');
 $('addGroup').click();
 const form=document.querySelector('dialog[open] .internalForm');
 form.elements.title.value='Team';form.querySelector('input[type=checkbox]').checked=true;form.requestSubmit();
 await wait(()=>$('hubTitle').textContent==='Team','group');
 await desk.internal({id:crypto.randomUUID(),name:'Test task'});
 document.querySelector('[data-room^="@"]').click();await send('comment');
 await logout();await login('two');
 document.querySelector('[data-room="one"],[data-pim-peer="one"]').click();
 if(!$('messages').textContent.includes('direct <hello>'))throw Error('private');
 if(!$('messages').textContent.includes('Файл.txt')||
    (await invoke('messenger',{request:{op:'chatfile',seq:1}})).bytes!=='AAEC/w==')throw Error('chat file');
 document.querySelector('[data-room^="@"]').click();
 if(!$('messages').textContent.includes('Test task'))throw Error('task');
 $('messages').querySelector('[data-reply]').click();await send('reply');
 const received=()=>tasks.find(t=>t!==original&&t.shared?.id===original.shared.id);
 await wait(received,'receive');
 const second=received();
 if(second.assignee!==people[0].id||(await invoke('get_part',{id:second.attachments[0].id})).byteLength!==3)throw Error('assigned file');
 async function transition(t,key,text,rev){
  selected=t;card();
  await sharedTasks.action(t,key);
  const form=$('agendaDialog').firstChild;
  form.elements.text.value=text;form.requestSubmit();
  await wait(()=>!$('agendaDialog').open&&t.shared.revision===rev,key)
 }
 await transition(second,'review','Готово',2);
 await logout();await login('one');
 await wait(()=>original.shared.phase==='review','review received');
 await transition(original,'returned','Уточнить',3);
 await logout();await login('two');
 await wait(()=>second.shared.phase==='returned','returned received');
 await transition(second,'review','Исправлено',4);
 await logout();await login('one');
 await wait(()=>original.result==='Исправлено','result received');
 await transition(original,'accepted','Принято',5);
 await logout();await login('two');
 await wait(()=>second.state===5,'accepted received');
 if(second.shared.history.length!==5||second.shared.history[2].comment!=='Уточнить')throw Error('shared history');
 await logout();
 // Следующий процесс должен отправить эту правку после восстановления сеанса.
 selected=original;sharedTasks.enqueue(original,'После выхода');change('shared',original.shared);
 if(!await flush())throw Error('offline save')
}
