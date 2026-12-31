'use strict';
// Конфигурация канала общая с контактами. В JSON нет вебхуков, ключей и кодов входа.
function messageChannels(prefs,getTalk,save,refresh,contact){
 const names={queue:'Локальная очередь',email:'SMTP',bot:'Telegram Bot API',gram:'Telegram · личный аккаунт (Rust)',native:'Telegram Native · DLL',bitrix:'Bitrix24'};
 const hints={gram:'Личный аккаунт через grammers. Получите api_id и api_hash на my.telegram.org. После входа выберите чаты. Вложения до 25 МБ. При открытии чата сообщения отмечаются прочитанными в Telegram.',bot:'Числовой chat_id. Бот должен получить первое сообщение. Для приёма используется getUpdates, несовместимый с активным webhook и другим получателем обновлений.',native:'Укажите chat_id в контакте. Нужна доверенная компонента TelegramNative для Windows x64, api_id и api_hash от my.telegram.org. Сессия остаётся на этом ПК.',bitrix:'Для проверки вебхука отдельное право на профиль не нужно. Для чатов выберите im, для задач — task, для сделок и справочников — crm. Для отправки файлов также нужен disk. В контакте укажите ID пользователя или chat123 для группы.'};
 let polling=false,sending=false,unsaved=false;
 const ready=c=>!!hints[c.method]&&c.account&&c.owner;
 const call=(c,op,args={})=>invoke('channel_request',{request:{account:c.account,method:c.method,owner:c.owner,op,...args}});
 const stages={authorizationStateWaitPhoneNumber:'Телефон в международном формате',authorizationStateWaitCode:'Код входа из Telegram',authorizationStateWaitPassword:'Пароль двухэтапной проверки'};
 function indicator(el,c){
  if(c?.method==='gram')telegramIndicator(el,(op,args)=>call(c,op,args))
 }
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
    if(method==='gram'){next.proxy=!!v.proxy;next.workers=v.workers||'';next.gateways=v.gateways||'';next.h2=!!v.h2;next.tcp=!!v.tcp;next.warm=!!v.warm;next.receive=c?.receive||[]}
    if(method==='gram'||v.secret||v.dll||next.enabled||!c?.account){
     const result=await call(next,'check',{secret:v.secret,dll:v.dll,apiId:v.apiId,apiHash:v.apiHash,trusted:!!v.trusted,proxy:next.proxy,workers:next.workers,gateways:next.gateways,h2:next.h2,warm:next.warm,tcp:next.tcp});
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
   $('connectionFields').innerHTML=!hints[k]?'':`<p class="sub">${hints[k]}</p>${k==='gram'?`<label>api_id<input name="apiId" inputmode="numeric" placeholder="Пусто — оставить сохранённое"></label><label>api_hash<input name="apiHash" type="password" autocomplete="new-password"></label>
    <label class="personCheck"><input type="checkbox" name="proxy" ${c?.proxy===false?'':'checked'}>TG WS Proxy · Rust</label><div id="tgCurrent"></div>
    <details><summary>Резервные маршруты</summary>
    <label>Домены Cloudflare Workers через запятую<input name="workers" value="${esc(c?.workers||'')}"></label>
    <label>Домены шлюзов Flowseal без kwsN<input name="gateways" value="${esc(c?.gateways||'')}"></label>
    <small>Для сторонних шлюзов из списка Flowseal введите @flowseal. Пустое поле отключает их.</small>
    <label class="personCheck"><input type="checkbox" name="h2" ${c?.h2===false?'':'checked'}>HTTP/2 для медиа</label>
    <label class="personCheck"><input type="checkbox" name="warm" ${c?.warm?'checked':''}>Держать запасное соединение</label>
    <label class="personCheck"><input type="checkbox" name="tcp" ${c?.tcp?'checked':''}>Разрешить прямой TCP при отказе прокси</label></details><div id="tgDiagnostics"></div>`:k==='native'?`<label>Путь к telegram_native_x64.dll<input name="dll" placeholder="Оставьте пустым для сохранённой DLL"></label>
    <div class="row"><label>api_id<input name="apiId" inputmode="numeric"></label><label>api_hash<input name="apiHash" type="password" autocomplete="new-password"></label></div>
    <label class="personCheck"><input name="trusted" type="checkbox">Доверяю файлу и разрешаю запуск его кода</label>`:`<label>${k==='bot'?'Токен бота':'URL вебхука вида https://портал/rest/1/ключ/'}<input type="password" name="secret" autocomplete="new-password" placeholder="Пустое поле оставляет сохранённый ключ"></label>`}
    <label class="personCheck"><input type="checkbox" name="enabled" ${c?.enabled||k!==c?.method?'checked':''}>Получать сообщения автоматически</label>
    <small>При сохранении выполняется проверка подключения. Секреты сохраняются в Windows.</small>`
   if(k==='gram'){
    const account={method:k,account:c?.account};
    indicator($('tgCurrent'),account);
    telegramDiagnostics($('tgDiagnostics'),(op,args)=>call(account,op,args),form.elements)
   }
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
  right.innerHTML='<h2>Коммуникации</h2><p>Выберите канал и способ доставки. В карточке контакта укажите адрес для каждого канала.</p><p>Опрос выполняется раз в минуту при открытом PIM. В Telegram (Rust) отметьте нужные диалоги кнопкой «Чаты». Для остальных личных подключений история загружается по контактам. Для входящих вложений показывается подпись.</p><p>Перед сменой аккаунта создайте отдельный канал для новой переписки.</p>';
  const pending=getTalk().unmatched||[];
  const peers=[...new Map(pending.map(m=>[m.channel+':'+m.peer,m])).values()];
  body.innerHTML='<h3>Каналы связи</h3>'+prefs.channels.map(c=>`<div class="connector"><b>${esc(c.name)}</b> · ${names[c.method]} ${ready(c)?(c.enabled?' · подключён':' · ручной приём'):''}
   <div class="buttons"><button data-channel="${c.id}">Изменить</button>
   ${['gram','native'].includes(c.method)&&c.account&&!ready(c)?`<button data-login="${c.id}">${stages[c.stage]||'Продолжить вход'}</button>`:''}
   ${c.account&&(['bitrix','native'].includes(c.method)||c.method==='gram'&&ready(c))?`<button data-dialogs="${c.id}">Чаты</button>`:''}
   ${ready(c)&&c.method==='bitrix'?`<button data-bitrix="${c.id}">Bitrix24 · чтение и импорт</button>` : ''}
   ${c.account?`<button data-forget="${c.id}">Отключить и забыть ключ</button>`:''}
   ${c.id!=='email'?`<button data-remove="${c.id}">Удалить</button>`:''}</div></div>`).join('')+
   '<div class="buttons"><button data-channel="">＋ Канал</button><button data-pull>Получить сейчас</button></div>'+
   (peers.length?'<h3>Новые собеседники</h3>'+peers.map((m,i)=>`<button data-bindpeer="${i}">＋ ${esc(m.name||m.peer)} · ${esc(m.peer)}</button>`).join(''):'');
  body.querySelectorAll('.connector').forEach((el,i)=>indicator(el,prefs.channels[i]));
  const choices=document.createElement('div');body.append(choices);
  body.onclick=async e=>{
   const d=e.target.closest('button')?.dataset;if(!d)return;
   const channel=id=>prefs.channels.find(c=>c.id===id);
   try{
    if('pull'in d){await sync(true);done();return}
    if(d.bitrix){
     const c=channel(d.bitrix);
     if(!profileBusy&&await flush())bitrixWindow(c,(op,args)=>call(c,op,args));
     return
    }
    if(d.bindpeer){const m=peers[+d.bindpeer];return await contact(null,{name:m.name||m.peer,routes:{[m.channel]:m.peer}},done)}
    if(d.dialogs){
     const c=channel(d.dialogs);
     choices.textContent='Получение чатов…';
     const result=await call(c,'dialogs');
     if(!result.dialogs)throw Error('Продолжите вход в Telegram');
     choices.textContent=result.dialogs.length?'Выберите чат для привязки контакта':'Нет недавних чатов';
     if(c.method==='gram'){
      // Отбор независим от адресной книги. Снятие отметки сохраняет историю и возможность отправки.
      choices.innerHTML='<h3>Получать в PIM</h3><p>Отметьте чаты для приёма. Для переписки привяжите чат к контакту.</p><input type="search" placeholder="Поиск чатов"><select><option value="">Все типы</option><option>Личные</option><option>Группы</option><option>Новости</option></select><div></div><button>Сохранить отбор</button>';
      const [search,kind,list,apply]=choices.querySelectorAll('input,select,div,button');
      const selected=new Set(c.receive||[]);
      function draw(){
       list.replaceChildren();
       for(const m of result.dialogs.filter(x=>(!kind.value||kind.value===x.kind)&&x.name.toLowerCase().includes(search.value.toLowerCase()))){
        const row=document.createElement('div'),label=document.createElement('label'),check=document.createElement('input'),bind=document.createElement('button');
        label.className='personCheck';check.type='checkbox';check.checked=selected.has(m.peer);
        check.onchange=()=>check.checked?selected.add(m.peer):selected.delete(m.peer);
        label.append(check,m.kind+' · '+m.name+(m.unread?' · '+m.unread:''));
        const person=people.find(p=>addressesOf(p,c.id).includes(m.peer));
        bind.textContent=person?'Контакт · '+person.name:'Привязать контакт';
        bind.onclick=async event=>{event.stopPropagation();await persist();await contact(person?.id,{name:(m.name||m.peer).slice(0,80),routes:{[c.id]:m.peer,preferred:c.id}},done)};
        row.append(label,bind);list.append(row)
       }
      }
      async function persist(){
       const old=c.receive;c.receive=[...selected];
       try{await save()}catch(e){c.receive=old;status(String(e),true);throw e}
      }
      apply.onclick=async event=>{event.stopPropagation();await persist();done()};
      search.oninput=kind.onchange=draw;draw();choices.scrollIntoView({block:'nearest'});return
     }
     for(const m of result.dialogs){
      const b=document.createElement('button');b.textContent=`${m.name||''} · ${m.peer}`;
      b.onclick=event=>{
       event.stopPropagation();
       const p=people.find(x=>addressesOf(x,c.id).includes(m.peer));
       contact(p?.id,{name:(m.name||m.peer).slice(0,80),routes:{[c.id]:m.peer,preferred:c.id}},done)
      };choices.append(b)
     }
     choices.scrollIntoView({block:'nearest'});return
    }
    if(d.login)return login(channel(d.login),done);
    if(d.forget){
     const c=channel(d.forget);
     return agenda.modal('Отключить канал?', 'Переписка останется в PIM. Вход для этого канала потребуется выполнить заново.',async()=>{
      await call(c,'forget');c.enabled=false;delete c.receive;delete c.stage;delete c.account;delete c.owner;await save();done()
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
   const contacts=people.filter(p=>addressesOf(p,route).includes(item.peer));
   if(contacts.length!==1){keep.push({...item,channel:route});pending.add(stamp);continue}
   messages.push({id:crypto.randomUUID(),contact:contacts[0].id,channel:route,address:item.peer,remoteIds:[item.remote],body:item.body,parts:[],telegramFile:item.file||undefined,incoming:item.incoming,unread:item.unread??item.incoming,at:item.at||Math.floor(Date.now()/1000)});
   known.add(stamp)
  }
  if(c.method==='bot')offsets[key]=batch.offset||offsets[key]||0;
  if(c.method==='gram'&&batch.rows.length)offsets[key]=Number(batch.rows.at(-1).remote);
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
    const peers=c.method==='gram'?(c.receive||[]):c.method==='bot'?['']:[...new Set(people.flatMap(p=>addressesOf(p,c.id)))];
    if(c.method==='gram'&&peers.length){
     // Telegram мог быть прочитан на другом устройстве. Сверяем границы
     // один раз за цикл, не открывая историю исключённых чатов.
     const {dialogs}=await call(c,'dialogs');
     if(!dialogs)throw Error('Продолжите вход в Telegram');
     const read=new Map(dialogs.filter(d=>peers.includes(d.peer)).map(d=>[d.peer,d.read]));
     let changed=false;
     for(const m of getTalk().messages){
      if(m.channel===c.id&&m.unread&&Number(m.remoteIds?.[0])<=read.get(m.address)){
       m.unread=false;changed=true
      }
     }
     if(changed){unsaved=true;await agenda.save('talk',getTalk());unsaved=false;refresh()}
    }
    for(const peer of peers){
     if(c.method==='gram'&&!c.receive?.includes(peer))continue;
     try{
      const k=c.account+':'+peer;
      const batch=await call(c,'poll',{peer,offset:getTalk().offsets?.[k]||0});
      if(c.method==='gram'&&!c.receive?.includes(peer))continue;
      if(!batch.rows)throw Error('Продолжите авторизацию Telegram в настройках');
      await merge(c,k,batch)
     }catch(e){errors.push(c.name+' · '+String(e));if(unsaved)throw e;if(c.method!=='gram'||!String(e).includes('Выберите доступный чат'))break}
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
 async function remoteMessage(m,op){
  const c=prefs.channels.find(c=>c.id===m.channel&&c.method==='gram');
  if(!c||!ready(c))throw Error('Подключите исходный аккаунт Telegram');
  const result=await call(c,op,{peer:m.address,remote:m.remoteIds[0]});
  if(result.stage)throw Error('Продолжите вход в Telegram');
  return result
 }
 return {indicator,mount,send,sync,merge,remoteMessage,busy:()=>sending||polling,external:c=>!!hints[c.method],start(){if(!testingMode){setTimeout(sync,3500);setInterval(sync,60000)}}}
}
