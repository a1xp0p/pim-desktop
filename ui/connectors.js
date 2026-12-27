'use strict';
// Конфигурация канала общая с контактами. В JSON нет вебхуков, ключей и кодов входа.
function messageChannels(prefs,getTalk,save,refresh,contact){
 const names={queue:'Локальная очередь',email:'SMTP',bot:'Telegram Bot API',native:'Telegram · личный аккаунт',bitrix:'Bitrix24'};
 const hints={bot:'Числовой chat_id. Бот должен получить первое сообщение. Для приёма используется getUpdates, несовместимый с активным webhook и другим получателем обновлений.',native:'Укажите chat_id в контакте. Нужна доверенная компонента TelegramNative для Windows x64, api_id и api_hash от my.telegram.org. Сессия остаётся на этом ПК.',bitrix:'Входящий вебхук с правами im и профиля. Для вложений нужен disk. В контакте укажите ID пользователя или chat123 для группы.'};
 let polling=false,sending=false,unsaved=false;
 const ready=c=>!!hints[c.method]&&c.account&&c.owner;
 const call=(c,op,args={})=>invoke('channel_request',{request:{account:c.account,method:c.method,owner:c.owner,op,...args}});
 const stages={authorizationStateWaitPhoneNumber:'Телефон в международном формате',authorizationStateWaitCode:'Код входа из Telegram',authorizationStateWaitPassword:'Пароль двухэтапной проверки'};
 function configure(c,done){
  const values=Object.entries(names).map(([v,n])=>`<option value="${v}" ${v===c?.method?'selected':''}>${n}</option>`).join('');
  const form=agenda.modal('Канал связи',`<label>Название<input name="title" value="${esc(c?.name||'')}" required maxlength="80"></label><label>Способ доставки<select name="method">${values}</select></label><div id="connectionFields"></div>`,async v=>{
   const name=v.title.trim(),method=v.method;
   if(!name||prefs.channels.some(x=>x!==c&&x.name.toLowerCase()===name.toLowerCase()))throw Error('Введите уникальное название канала');
   if(c?.account&&method!==c.method)throw Error('Сначала отключите прежний канал и удалите его ключ');
   const next={id:c?.id||crypto.randomUUID(),name,method,enabled:false};
   if(hints[method]){
    next.account=c?.method===method&&c.account?c.account:crypto.randomUUID();
    next.enabled=!!v.enabled;next.automatic=next.enabled;next.owner=c?.owner||'';
    if(v.secret||v.dll||next.enabled||!c?.account){
     const result=await call(next,'check',{secret:v.secret,dll:v.dll,apiId:v.apiId,apiHash:v.apiHash,trusted:!!v.trusted});
     next.owner=result.owner||'';next.stage=result.stage||'';
     if(result.stage&&result.stage!=='authorizationStateReady')next.enabled=false
    }
   }
   const old=prefs.channels;
   prefs.channels=c?old.map(x=>x===c?next:x):[...old,next];
   try{await save()}catch(error){prefs.channels=old;throw error}
   done()
  },'Сохранить');
  const select=form.elements.method;
  select.onchange=()=>{
   const k=select.value;
   $('connectionFields').innerHTML=!hints[k]?'':`<p class="sub">${hints[k]}</p>${k==='native'?`<label>Путь к telegram_native_x64.dll<input name="dll" placeholder="Оставьте пустым для сохранённой DLL"></label>
    <div class="row"><label>api_id<input name="apiId" inputmode="numeric"></label><label>api_hash<input name="apiHash" type="password" autocomplete="new-password"></label></div>
    <label class="personCheck"><input name="trusted" type="checkbox">Доверяю файлу и разрешаю запуск его кода</label>`:`<label>${k==='bot'?'Токен бота':'URL вебхука вида https://портал/rest/1/ключ/'}<input type="password" name="secret" autocomplete="new-password" placeholder="Пустое поле оставляет сохранённый ключ"></label>`}
    <label class="personCheck"><input type="checkbox" name="enabled" ${c?.enabled||k!==c?.method?'checked':''}>Получать сообщения автоматически</label>
    <small>При сохранении выполняется проверка подключения. Секреты сохраняются в Windows.</small>`
  };select.onchange()
 }
 function login(c,done){
  const label=stages[c.stage];
  agenda.modal('Вход в Telegram',label?`<label>${label}<input required name="value" type="${c.stage==='authorizationStateWaitPhoneNumber'?'tel':'password'}" autocomplete="off"></label>`:'Проверить состояние сессии Telegram',async v=>{
   const result=await call(c,label?'auth':'check',{value:v.value});
   c.stage=result.stage;c.enabled=result.stage==='authorizationStateReady'&&c.automatic!==false;c.owner=result.owner||'';
   await save();done()
  },'Продолжить')
 }
 function mount(body,right,done,remove){
  right.innerHTML='<h2>Коммуникации</h2><p>Выберите канал и способ доставки. В карточке контакта укажите адрес для каждого канала.</p><p>Опрос выполняется раз в минуту при открытом PIM. История личного Telegram и Bitrix24 загружается по контактам. Для входящих вложений показывается подпись.</p><p>Перед сменой аккаунта создайте отдельный канал для новой переписки.</p>';
  const pending=getTalk().unmatched||[];
  const peers=[...new Map(pending.map(m=>[m.channel+':'+m.peer,m])).values()];
  body.innerHTML='<h3>Каналы связи</h3>'+prefs.channels.map(c=>`<div class="connector"><b>${esc(c.name)}</b> · ${names[c.method]} ${ready(c)?(c.enabled?' · подключён':' · ручной приём'):''}
   <div class="buttons"><button data-channel="${c.id}">Изменить</button>
   ${c.method==='native'&&c.account&&!ready(c)?`<button data-login="${c.id}">${stages[c.stage]||'Продолжить вход'}</button>`:''}
   ${c.account&&['bitrix','native'].includes(c.method)?`<button data-dialogs="${c.id}">Чаты</button>`:''}
   ${c.account?`<button data-forget="${c.id}">Отключить и забыть ключ</button>`:''}
   ${c.id!=='email'?`<button data-remove="${c.id}">Удалить</button>`:''}</div></div>`).join('')+
   '<div class="buttons"><button data-channel="">＋ Канал</button><button data-pull>Получить сейчас</button></div>'+
   (peers.length?'<h3>Новые собеседники</h3>'+peers.map((m,i)=>`<button data-bindpeer="${i}">＋ ${esc(m.name||m.peer)} · ${esc(m.peer)}</button>`).join(''):'');
  const choices=document.createElement('div');body.append(choices);
  body.onclick=async e=>{
   const d=e.target.closest('button')?.dataset;if(!d)return;
   const channel=id=>prefs.channels.find(c=>c.id===id);
   try{
    if('pull'in d){await sync(true);done();return}
    if(d.bindpeer){const m=peers[+d.bindpeer];return await contact(null,{name:m.name||m.peer,routes:{[m.channel]:m.peer}},done)}
    if(d.dialogs){
     const c=channel(d.dialogs);
     choices.textContent='Получение чатов…';
     const result=await call(c,'dialogs');
     if(!result.dialogs)throw Error('Продолжите вход в Telegram');
     choices.textContent=result.dialogs.length?'Выберите чат для привязки контакта':'Нет недавних чатов';
     for(const m of result.dialogs){
      const b=document.createElement('button');b.textContent=`${m.name||''} · ${m.peer}`;
      b.onclick=event=>{
       event.stopPropagation();
       const p=people.find(x=>x.routes?.[c.id]?.trim()===m.peer);
       contact(p?.id,{name:(m.name||m.peer).slice(0,80),routes:{[c.id]:m.peer,preferred:c.id}},done)
      };choices.append(b)
     }
     choices.scrollIntoView({block:'nearest'});return
    }
    if(d.login)return login(channel(d.login),done);
    if(d.forget){
     const c=channel(d.forget);
     return agenda.modal('Отключить канал?', 'Переписка останется в PIM. Вход для этого канала потребуется выполнить заново.',async()=>{
      await call(c,'forget');c.enabled=false;delete c.stage;delete c.account;delete c.owner;await save();done()
     },'Отключить')
    }
    if(d.remove){if(channel(d.remove)?.account)throw Error('Сначала отключите канал');return await remove(d.remove)}
    configure(channel(d.channel),done)
   }catch(err){choices.textContent=String(err);status(String(err),true)}
  }
 }
 // Только после успешной записи снимка можно подтвердить Telegram следующий offset.
 async function merge(c,key,batch){
  const talk=getTalk(),offsets={...talk.offsets},keep=[],messages=[...talk.messages];
  const known=new Set(messages.flatMap(m=>(m.remoteIds||[]).map(id=>[m.channel,m.address,id].join(':'))));
  const pending=new Set();
  for(const item of [...talk.unmatched||[],...batch.rows||[]]){
   const route=item.channel||c.id,stamp=[route,item.peer,item.remote].join(':');
   if(!item.remote||known.has(stamp)||pending.has(stamp))continue;
   const contacts=people.filter(p=>p.routes[route]?.trim()===item.peer);
   if(contacts.length!==1){keep.push({...item,channel:route});pending.add(stamp);continue}
   messages.push({id:crypto.randomUUID(),contact:contacts[0].id,channel:route,address:item.peer,remoteIds:[item.remote],body:item.body,parts:[],incoming:item.incoming,unread:item.incoming,at:item.at||Math.floor(Date.now()/1000)});
   known.add(stamp)
  }
  if(c.method==='bot')offsets[key]=batch.offset||offsets[key]||0;
  if(c.method==='bitrix')offsets[key]=Math.max(offsets[key]||0,...batch.rows.map(x=>Number(x.remote)||0));
  const next={messages,unmatched:keep,offsets};
  if(messages.length===talk.messages.length&&keep.length===(talk.unmatched?.length||0)&&offsets[key]===talk.offsets?.[key])return;
  // Смежное сохранение оповещений должно захватить и новые входящие сообщения.
  Object.assign(talk,next);unsaved=true;await agenda.save('talk',talk);unsaved=false;refresh()
 }
 async function sync(manual=false){
  if(polling||sending||testingMode||profileBusy)return;
  polling=true;const errors=[];
  try{
   if(unsaved){await agenda.save('talk',getTalk());unsaved=false;refresh()}
   for(const c of prefs.channels.filter(c=>ready(c)&&(manual||c.enabled))){
    const peers=c.method==='bot'?['']:[...new Set(people.map(p=>p.routes[c.id]?.trim()).filter(Boolean))];
    for(const peer of peers){
     try{
      const k=c.account+':'+peer;
      const batch=await call(c,'poll',{peer,offset:getTalk().offsets?.[k]||0});
      if(!batch.rows)throw Error('Продолжите авторизацию Telegram в настройках');
      await merge(c,k,batch)
     }catch(e){errors.push(c.name+' · '+String(e));if(unsaved)throw e;break}
    }
   }
  }catch(err){errors.push(String(err))}finally{polling=false}
  if(errors.length||manual)status(errors.join(' · ')||'Получение завершено',!!errors.length)
 }
 async function send(c,msg){
  if(polling)throw Error('Завершается получение сообщений. Повторите отправку.');
  if(!c.account)throw Error('Сначала настройте подключение канала');
  sending=true;
  try{
   const result=await call(c,'send',{peer:msg.address.trim(),body:msg.body,parts:msg.parts});
   if(!result.ids)throw Error('Войдите в Telegram в настройках');
   msg.remoteIds=result.ids;msg.queued=false
  }finally{sending=false}
 }
 return {mount,send,sync,merge,busy:()=>sending||polling,external:c=>!!hints[c.method],start(){if(!testingMode){setTimeout(sync,3500);setInterval(sync,60000)}}}
}
