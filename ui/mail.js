'use strict';
function mailWorkspace(ui){
 const {left,top,body,right,run,modal,query}=ui;
 const folders={inbox:'Входящие',draft:'Черновики',outbox:'Исходящие',sent:'Отправленные',archive:'Архив',trash:'Удалённые'};
 let data,box='',folder='inbox',selectedId='',onlyUnread=false,busy=false,dirty=false,timer;
 const uuid=()=>crypto.randomUUID(),now=()=>Math.floor(Date.now()/1000);
 const account=()=>data.accounts.find(a=>a.id===box);
 const active=()=>data.messages.find(m=>m.id===selectedId);
 const subject=m=>m.subject||'Без темы';
 const peer=m=>m.remote?(m.sender||m.from):m.to||'Нет получателя';
 const commit=async()=>{clearTimeout(timer);dirty=false;try{await ui.save('mail',data)}catch(e){dirty=true;throw e}};
 async function finish(){if(dirty)await commit();return !busy}
 const matches=q=>data.messages.filter(m=>[m.subject,m.body,m.sender,m.from,m.to,...m.parts.map(p=>p.name)].join(' ').toLowerCase().includes(q));
 const inBox=m=>!box||m.box===box;
 const owner=m=>data.accounts.find(a=>a.id===m.box);
 const custom=()=>data.folders.filter(f=>f.box===box);
 const activeMail=()=>$('mailNav').classList.contains('active')&&!$('agenda').hidden;
 let pollTimer,polling=false;
 const imgURLs=[];
 const release=()=>{for(const u of imgURLs)URL.revokeObjectURL(u);imgURLs.length=0};
 function switchFolder(f,id=''){clearSelection();folder=f;selectedId=id;onlyUnread=false;localFilter='';render()}
 const field=(title,key,value='',type='text',extra='required')=>`<label>${title}<input type="${type}" name="${key}" value="${esc(value)}" ${extra}></label>`;
 function settings(a){
  const form=modal(a?'Настройки ящика':'Подключить ящик',`
   ${field('Адрес почты','email',a?.email,'email')}
   ${field('Логин · по умолчанию адрес почты','login',a?.login,'text','')}
   <label>Получение · защищённое соединение<select name="protocol"><option>IMAP</option><option ${a?.protocol==='POP3'?'selected':''}>POP3</option></select></label>
   <div class="row">${field('Сервер входящей почты','incoming',a?.incoming)}${field('Порт TLS','port',a?.port||993,'number','required min="1" max="65535"')}</div>
   <div class="row">${field('Сервер SMTP','smtp',a?.smtp)}${field('Порт','outport',a?.outport||465,'number','required min="1" max="65535"')}</div>
   <label>Защита SMTP<select name="security"><option>TLS</option><option ${a?.starttls?'selected':''}>STARTTLS</option></select></label>
   ${field('Пароль приложения'+(a?' · пустое поле сохраняет прежний':''),'password','','password','autocomplete="new-password" '+(a?'':'required'))}
   <p class="sub">Секрет сохраняется в диспетчере учётных данных Windows. При смене сервера введите его заново.</p>`,async v=>{
    const {password,security,...config}=v;
    const item={...config,id:a?.id||uuid(),starttls:security==='STARTTLS',login:v.login.trim()||v.email,port:+v.port,outport:+v.outport};
    if(a&&data.messages.some(inBox)&&['email','login','protocol','incoming'].some(k=>item[k]!==a[k]))throw Error('Для другой учётной записи или протокола добавьте отдельный ящик.');
    await invoke('mail_secret',{account:item,password});
    const old=a&&structuredClone(a);
    if(a)Object.assign(a,item);else data.accounts.push(item);
    try{await commit()}catch(e){if(a)Object.assign(a,old);else data.accounts.pop();throw e}
    if(old&&Object.keys(item).some(k=>old[k]!==item[k]))await invoke('mail_secret',{account:old,password:null});
    box=item.id;switchFolder('inbox');status('Ящик сохранён. Нажмите «Получить» для проверки подключения.');
   });
  const f=form.elements;f.protocol.onchange=()=>f.port.value=f.protocol.value==='IMAP'?993:995;
  f.security.onchange=()=>f.outport.value=f.security.value==='TLS'?465:587;
 }

 function rule(r,source){
  const ownerId=source?.box||box;
  if(!ownerId)throw Error('Выберите ящик для настройки правил');
  const condition=(key,title,value,flag)=>`<label class="personCheck"><input type="checkbox" name="${flag}" ${!r||(r[flag]??!!value)?'checked':''}>${title}</label><input aria-label="${title}" name="${key}" value="${esc(value||'')}">`;
  modal('Правило для входящих',condition('from','Отправитель содержит',source?.from??r?.from,'useFrom')+condition('subject','Тема содержит',source?.subject??r?.subject,'useSubject')+`<label>Переместить в<select name="destination"><option value="">Оставить во входящих</option><option value="archive" ${r?.destination==='archive'?'selected':''}>Архив</option>${data.folders.filter(f=>f.box===ownerId).map(f=>`<option value="${f.id}" ${r?.destination===f.id?'selected':''}>${esc(f.name)}</option>`).join('')}</select></label>
   <label class="personCheck"><input type="checkbox" name="markRead" ${r?.markRead?'checked':''}>Пометить прочитанным</label>
   <label class="personCheck"><input type="checkbox" name="task" ${!r||r.task!==false?'checked':''}>Создать задачу</label><select name="cat">${catOptions(r?.cat)}</select><label class="personCheck"><input type="checkbox" name="existing">Применить ко всем письмам во Входящие</label>`,async v=>{
   v.useFrom=!!(v.useFrom&&v.from.trim());v.useSubject=!!(v.useSubject&&v.subject.trim());
   const apply=v.existing;delete v.existing;
   if(!v.useFrom&&!v.useSubject)throw Error('Укажите хотя бы одно условие');
   v.markRead=!!v.markRead;v.task=!!v.task;if(!v.task&&!v.destination&&!v.markRead)throw Error('Выберите действие');
   const item=r||{id:uuid(),box:ownerId};Object.assign(item,v);
   if(!r)data.rules.push(item);
   await commit();
   // Снимок ограничен входящими выбранного ящика. Связанную задачу повторно не создаём.
   if(apply){
    for(const m of data.messages.filter(m=>m.folder==='inbox'&&accepts(item,m))){
     if(item.task)await makeTask(m,item.cat);
     applyRule(item,m)
    }
    await commit()
   }
   render()
  });
 }
 function folderForm(f){
  modal(f?'Переименовать папку':'Новая папка',field('Название','title',f?.name),async v=>{
   const name=v.title.trim();
   if(!name||[...Object.values(folders),...custom().filter(x=>x!==f).map(x=>x.name)].some(t=>t.toLowerCase()===name.toLowerCase()))throw Error('Укажите уникальное название');
   if(f)f.name=name;else data.folders.push({id:uuid(),name,box});
   await commit();render()
  })
 }
 // Удаление папки возвращает её содержимое во входящие. Не меняем чужие ящики и сервер.
 function removeFolder(f){
  modal('Удалить папку «'+f.name+'»?','Письма вернутся во входящие. Сортировка в эту папку будет отключена.',async()=>{
   data.folders=data.folders.filter(x=>x!==f);
   for(const m of data.messages.filter(inBox)){
    if(m.folder===f.id)m.folder=m.origin||'inbox';if(m.previous===f.id)m.previous=m.origin||'inbox';
   }
   data.rules=data.rules.filter(r=>r.destination!==f.id||r.task!==false||r.markRead);
   for(const r of data.rules)if(r.destination===f.id)r.destination='';
   await commit();switchFolder('inbox')
  },'Удалить')
 }
 // Выделение хранится только до смены списка. Просмотр одного письма и групповой выбор разделены.
 const picked=new Set();
 let anchor='',dragged=[];
 function clearSelection(){picked.clear();anchor=''}
 const selectedLetters=()=>data.messages.filter(m=>picked.has(m.id));
 const visibleIds=()=>Array.from(body.querySelectorAll('.mailRow'),b=>b.dataset.msg);
 // После перерисовки фокус часто на body. Обрабатываем клавиши в разделе почты,
 // оставляя редактору, полям ввода и вложениям собственные сочетания.
 function key(e){
  if(e.defaultPrevented||e.isComposing||e.altKey||e.shiftKey||e.metaKey||busy||
     e.target.isContentEditable||e.target.closest('input,textarea,select,#mailParts,#richTools,dialog,[role="textbox"]'))return;
  const all=e.ctrlKey&&(e.code==='KeyA'||e.key.toLowerCase()==='a');
  const cancel=!e.ctrlKey&&e.key==='Escape',remove=!e.ctrlKey&&e.key==='Delete';
  if(!all&&!cancel&&!remove)return;
  if(body.querySelector('.letterMenu:popover-open')&&!cancel)return;
  const ids=visibleIds();
  if(!ids.length)return;
  // Не удаляем открытое письмо, если оно скрыто поиском или фильтром.
  const items=picked.size?selectedLetters():ids.includes(selectedId)?[active()]:[];
  if(!all&&!items.length)return;
  e.preventDefault();
  if(e.repeat)return;
  if(remove){
   if(canMove(items,'trash'))operate(()=>applyLetters(items,'trash'));
   return;
  }
  operate(()=>{
   clearSelection();selectedId='';
   if(all){
    for(const id of ids)picked.add(id);
    anchor=ids[0];
   }
   refreshSelection()
  })
 }
 function selectLetter(id,e){
  // Диапазон строим по видимым строкам с учётом сортировки, поиска и фильтра.
  const ids=visibleIds();
  if(!ids.includes(id))return;
  if(ids.includes(selectedId)){picked.add(selectedId);anchor=selectedId}
  selectedId='';
  if(e.shiftKey){
   if(!ids.includes(anchor))anchor=id;
   if(!e.ctrlKey&&!e.metaKey)picked.clear();
   const a=ids.indexOf(anchor),b=ids.indexOf(id);
   for(const key of ids.slice(Math.min(a,b),Math.max(a,b)+1))picked.add(key);
  }else{
   if(picked.has(id))picked.delete(id);else picked.add(id);
   anchor=id;
  }
  refreshSelection()
 }
 function refreshSelection(){
  const scroll=body.scrollTop;
  render();body.scrollTop=scroll;
 }
 // Проверяем всю группу до первого изменения, чтобы часть писем не осталась в чужом ящике.
 function canMove(items,target){
  if(!items.length)return false;
  if(target==='trash')return items.every(m=>m.folder!=='trash');
  if(target==='archive')return items.every(m=>canArchive(m)||m.folder==='archive')&&items.some(canArchive);
  return custom().some(f=>f.id===target)&&items.every(m=>m.box===box&&!['draft','outbox','trash'].includes(m.folder));
 }
 async function applyLetters(items,target){
  if(!items.length)return;
  const reading=target==='markRead'||target==='unread';
  if(!reading&&!canMove(items,target))return status('Выберите папку, доступную для всех выделенных писем',true);
  // Сохраняем один раз. Для восстановления у каждого письма своя исходная папка.
  for(const m of items){
   // В смешанной группе задаём общий статус. Закрываем просмотр только для изменяемого письма.
   if(reading){
    m.read=target==='markRead';
    if(!m.read&&selectedId===m.id)selectedId='';
    continue
   }
   if(m.folder===target)continue;
   if(target==='trash')m.previous=m.folder;
   else if(target!=='archive'&&folders[m.folder])m.origin=m.folder;
   m.folder=target;
   if(selectedId===m.id)selectedId='';
  }
  await commit();clearSelection();render()
 }
 function removeBox(a){
  modal('Удалить ящик?',`<p>${esc(a.email)}</p>Будут удалены его локальные письма, черновики, папки, правила и пароль. На сервере письма сохранятся.`,async()=>{
   if(polling)throw Error('Идёт получение почты. Повторите после завершения.');
   const next=structuredClone(data);
   next.accounts=next.accounts.filter(x=>x.id!==a.id);
   for(const k of ['messages','rules','folders','removed'])next[k]=next[k].filter(x=>x.box!==a.id);
   await ui.save('mail',next);data=next;box='';switchFolder('inbox');
   await invoke('mail_secret',{account:a,password:null})
  },'Удалить ящик')
 }
 function clearTrash(){
  const batch=data.messages.filter(m=>inBox(m)&&m.folder==='trash');
  modal('Очистить «Удалённые»?',`Локальных писем для удаления: ${batch.length}. Восстановление через интерфейс будет невозможно.`,async()=>{
   // Помним UID даже после очистки, иначе сервер вернёт удалённые письма при следующем приёме.
   const next={...data,messages:data.messages.filter(m=>!batch.includes(m)),removed:[...data.removed,...batch.filter(m=>m.remote).map(m=>({box:m.box,remote:m.remote,hash:m.hash,sources:m.sources}))]};
   await ui.save('mail',next);data=next;switchFolder('trash');
  },'Очистить')
 }
 const boxOptions=()=>data.accounts.map(a=>`<option value="${a.id}" ${box===a.id?'selected':''}>${esc(a.email)}</option>`).join('');
 function create(to='',source=null,forward=false){
  if(!data.accounts.length)return settings();
  if(source)box=source.box;
  if(!account()&&data.accounts.length>1)return modal('Выберите отправителя',`<select name="box">${boxOptions()}</select>`,v=>{box=v.box;return create(to)},'Продолжить');
  if(!account())box=data.accounts[0].id;
  const id=uuid();
  const m={id,box,from:account().email,to,mid:id+'@'+account().email.split('@').pop(),parent:!forward&&source?.mid||'',folder:'draft',read:true,
   subject:source?(forward?'Fwd: ':'Re: ')+subject(source):'',body:source?'\n\n'+stamp(source.at)+' · '+source.from+'\n'+source.body.split('\n').map(s=>'> '+s).join('\n'):'',parts:forward?source.parts.map(p=>({...p,inline:false})):[],at:now()};
  // Подпись добавляется один раз при создании, до цитаты исходного письма.
  if(desk.prefs.signature)m.body='\n\n'+desk.prefs.signature+m.body;
  data.messages.unshift(m);dirty=true;switchFolder('draft',id);$(to?'mailText':'mailTo').focus();return commit()
 }
 // И сообщения из коммуникаций, и письма сохраняем до отправки, чтобы не потерять их при обрыве связи.
 // Разрешение на отложенную отправку не переносится с профилем. Смена содержимого
 // отменяет разрешение. Перед SMTP снимаем задание, исключая повтор после ошибки.
 const scheduled=new Map();
 setInterval(async()=>{
  if(!scheduled.size||busy||polling||dirty||ui.testing()||document.querySelector('dialog[open]'))return;
  for(const [id,job] of scheduled){
   const msg=data.messages.find(m=>m.id===id);
   if(!msg||JSON.stringify(msg)!==job.original){scheduled.delete(id);status('Изменённый черновик снят с отправки',true);continue}
   if(job.when>Date.now())continue;
   scheduled.delete(id);busy=true;
   try{await transmit(msg)}catch(e){status(String(e)+' Проверьте Исходящие',true)}finally{busy=false}
   break
  }
 },10000);
 async function transmit(m){
  scheduled.delete(m.id);
  if(!m.to.trim())throw Error('Введите адрес получателя');
  m.folder='outbox';m.at=now();await commit();
  if(activeMail())switchFolder('outbox',m.id);
  status('Передача SMTP…');await invoke('send_mail',{account:owner(m),letter:m});
  m.folder='sent';await commit();if(activeMail())switchFolder('sent',m.id);status('Письмо принято сервером SMTP')
 }
 async function deliver(msg,box){
  const a=data.accounts.find(x=>x.id===box);
  if(!a||!msg.address)throw Error('Проверьте ящик и адрес контакта');
  const m={id:msg.id,box,to:msg.address,from:a.email,mid:msg.id+'@'+a.email.split('@').pop(),parent:msg.parent||'',subject:msg.subject||'Сообщение',body:msg.body,parts:msg.parts,read:true};
  data.messages.unshift(m);
  try{await transmit(m)}catch(e){throw Error(String(e)+' Проверьте «Исходящие» перед повтором.')}
 }
 async function makeTask(m,cat,proposal={}){
  if(m.task)return;
  const fields={name:proposal.title||Array.from(subject(m)).slice(0,200).join(''),cat,assignee:people[0].id,state:0,priority:1,due:proposal.due||date(5),description:[m.from,stamp(m.at),proposal.text||m.body].join('\n'),wait:'',result:'',star:false,trash:false};
  const task=await invoke('write_task',{id:null,revision:0,fields});
  tasks.push(task);m.task=task.id;await commit();return task
 }
 function accepts(r,m){
  const enabled=(k,flag)=>r[flag]!==false&&r[k]?.trim();
  return r.box===m.box&&(!enabled('from','useFrom')||m.from.toLowerCase().includes(r.from.trim().toLowerCase()))&&
   (!enabled('subject','useSubject')||m.subject.toLowerCase().includes(r.subject.trim().toLowerCase()))
 }
 function matchRule(m){return data.rules.find(r=>r.enabled!==false&&accepts(r,m))}

 // Одинаковая обработка новых писем и уже загруженных входящих. Старые правила сохраняют статус чтения.
 function applyRule(r,m){
  if(r.markRead)m.read=true;
  if(r.destination==='archive'||data.folders.some(f=>f.box===m.box&&f.id===r.destination))m.folder=r.destination;
 }
 // У старых ящиков сохраняем прежний режим, пока пользователь сам не выберет папки.
 const sources=a=>a?.protocol==='IMAP'&&a.imapFolders?a.imapFolders:[{raw:'INBOX',id:'inbox',name:'Входящие',enabled:true}];
 const serverFolders=()=>sources(account()).filter(f=>f.id!=='inbox'&&(f.enabled||data.messages.some(m=>inBox(m)&&(m.folder===f.id||m.previous===f.id||m.sources?.some(x=>x.folder===f.id)))));
 // Ярлыки показывают одно письмо в нескольких местах до локального перемещения.
 const inFolder=(m,id)=>m.folder===id||((m.folder==='inbox'||m.folder?.startsWith('imap-'))&&m.sources?.some(x=>x.folder===id));
 async function chooseFolders(a){
  if(polling)throw Error('Дождитесь окончания получения почты');
  status('Получаю список папок · '+a.email);
  const items=await invoke('imap_folders',{account:a});
  const old=sources(a),available=new Set(items.map(x=>x.raw));
  const rows=items.map(x=>{
   const prev=old.find(y=>y.raw===x.raw);
   return {...x,id:prev?.id||'imap-'+uuid(),enabled:!!prev?.enabled}
  }).sort((x,y)=>Number(y.id==='inbox')-Number(x.id==='inbox')||x.name.localeCompare(y.name,'ru'));
  const form=modal('Папки сервера',`<p>${esc(a.email)}</p>
   <p class="sub">Отметьте папки для получения почты. Снятие отметки сохраняет загруженные письма. На сервере ничего не изменится.</p>
   <div class="row"><button type="button" data-all>Выбрать все</button><button type="button" data-none>Снять все</button></div>
   <div class="imapChoices">${rows.map(f=>`<label style="padding-left:${Math.min(6,f.depth)*12}px"><input type="checkbox" ${f.enabled?'checked':''}>${esc(f.name)}</label>`).join('')}</div>
   <p class="sub">«Получить» загружает до 30 писем за раз из каждой папки. Вся история загружается порциями без создания задач по правилам. Письма больше 25 МиБ пропускаются.</p>
   <button type="button" data-history>Сохранить и загрузить всю историю</button>`,async()=>{
    if(polling)throw Error('Дождитесь окончания получения почты');
    const previous=a.imapFolders;
    const selected=rows.map((f,i)=>({...f,enabled:checks[i].checked}));
    if(!selected.some(f=>f.enabled))throw Error('Выберите хотя бы одну папку');
    // Исчезнувшая с сервера папка остаётся доступной в локальной истории.
    a.imapFolders=selected.concat(old.filter(f=>!available.has(f.raw)).map(f=>({...f,enabled:false})));
    try{await commit()}catch(e){a.imapFolders=previous;throw e}
    render();
    if(!history)return status('Папки сохранены. Нажмите «Получить» для загрузки писем.');
    const dialog=form.parentElement;
    const panel=document.createElement('section');
    panel.innerHTML='<h2>Загрузка истории</h2><p></p><progress style="width:100%"></progress><p class="sub">Остановка после текущей порции. Уже сохранённые письма останутся в PIM.</p><button type="button">Остановить</button>';
    form.hidden=true;form.style.display='none';dialog.append(panel);
    const stop=panel.querySelector('button'),bar=panel.querySelector('progress');
    const control={stop:false,update(text,done,total){
     panel.querySelector('p').textContent=text;
     if(total){bar.max=total;bar.value=done}else bar.removeAttribute('value');
    }};
    stop.onclick=()=>{control.stop=true;stop.disabled=true;stop.textContent='Останавливаю…'};
    busy=true;
    try{await receive(false,control)}finally{busy=false;panel.remove();form.hidden=false;form.style.display=''}
   });
  let history=false;
  const checks=[...form.querySelectorAll('.imapChoices input')];
  form.querySelector('[data-all]').onclick=()=>checks.forEach(c=>c.checked=true);
  form.querySelector('[data-none]').onclick=()=>checks.forEach(c=>c.checked=false);
  form.querySelector('[data-history]').onclick=()=>{history=true;form.requestSubmit()};
  form.querySelector('.primary').onclick=()=>{history=false};
  status('Выберите папки для получения почты');
 }

 // Идентификаторы всех ярлыков, включая удалённые локально письма, не даём
 // загрузить повторно. В старом профиле у письма есть только ключ INBOX.
 function mailIndex(a){
  const known=new Set(),hashes=new Map(),legacy=new Map();
  for(const m of [...data.messages,...data.removed]){
   if(m.box!==a.id||!m.remote)continue;
   known.add(m.remote);
   for(const link of m.sources||[])known.add(link.remote);
   if(m.hash)hashes.set(m.hash,m);
   else if(m.mid&&m.remote.startsWith('imap:'))legacy.set(m.mid,m);
  }
  return {known,hashes,legacy}
 }
 function mergePage(a,f,result,index,history){
  const {known,hashes,legacy}=index,fresh=[];
  const attach=(m,remote)=>{
   if(!m.sources)m.sources=[{remote:m.remote,folder:'inbox'}];
   m.sources.push({remote,folder:f.id});known.add(remote);
  };
  for(const m of result.messages){
   if(known.has(m.remote))continue;
   const prior=legacy.get(m.mid);
   // До появления хеша сверяем также содержимое, чтобы не объединять разные письма с одним Message-ID.
   if(m.hash&&prior&&prior.from===m.from&&prior.subject===m.subject&&prior.body===m.body&&prior.html===m.html&&prior.at===m.at&&
      JSON.stringify(prior.parts.map(p=>[p.name,p.size]))===JSON.stringify(m.parts.map(p=>[p.name,p.size]))){
    prior.hash=m.hash;legacy.delete(m.mid);hashes.set(m.hash,prior);attach(prior,m.remote);continue;
   }
   Object.assign(m,{box:a.id,to:m.recipients?.join(', ')||a.email,folder:f.id,read:!!m.read});
   if(m.hash){m.sources=[{remote:m.remote,folder:f.id}];hashes.set(m.hash,m)}
   known.add(m.remote);
   if(!history&&f.id==='inbox'){const r=matchRule(m);if(r)applyRule(r,m)}
   fresh.push(m);
  }
  for(const link of result.progress?.links||[]){
   const m=hashes.get(link.hash);
   if(m&&!known.has(link.remote))attach(m,link.remote);
  }
  data.messages.unshift(...fresh);
  return fresh
 }
 async function receive(auto=false,history=null){
  if(polling)return;
  polling=true;let received=0,skipped=0,linked=0;const errors=[];
  try{
   for(const a of data.accounts.filter(a=>auto||!box||box===a.id)){
    const index=mailIndex(a),chosen=sources(a).filter(f=>f.enabled);
    for(const [i,f] of chosen.entries()){
     if(history?.stop)break;
     let cursor={},total=0;
     const title=`${i+1}/${chosen.length} · ${f.name}`;
     if(!auto)status('Получение писем · '+a.email+' · '+title);
     history?.update(title+' · Проверка папки');
     try{
      do{
       const page=a.protocol==='IMAP'?{raw:f.raw,hashes:[...index.hashes.keys()],...cursor}:null;
       const result=await invoke('receive_mail',{account:a,known:[...index.known],page});
       const p=result.progress;
       const fresh=mergePage(a,f,result,index,history);
       skipped+=result.skipped;linked+=p?.links.length||0;
       if(result.messages.length||p?.links.length)await commit();
       received+=fresh.length;
       if(!history&&f.id==='inbox'&&fresh.length){
        assistant.arrival(a.id,fresh.map(x=>x.id));
        for(const m of fresh){const r=matchRule(m);if(r&&r.task!==false)await makeTask(m,cats.some(c=>c.id===r.cat)?r.cat:cats[0].id)}
       }
       if(!p)break;
       // Крупные письма в начале папки не должны навсегда перекрыть получение остальных.
       if(!history&&(result.messages.length||p.links.length||!p.remaining))break;
       total||=p.remaining+result.messages.length+p.links.length+result.skipped;
       history?.update(`${title} · Проверено ${total-p.remaining} из ${total} · Получено ${received} · Пропущено ${skipped}`,total-p.remaining,total);
       if(!p.remaining)break;
       cursor={before:p.before,validity:p.validity};
      }while(!history?.stop);
     }catch(e){
      if(dirty)throw e;
      errors.push(a.email+' · '+f.name+' · '+String(e))
     }
    }
   }
   if(!auto)switchFolder(folder);
   else if(received||linked){
    if(activeMail()&&active()?.folder!=='draft'&&!busy)render();
    if(desk.active()==='talk'&&!desk.busy())desk.refreshMessages();
    if(!$('tasksView').hidden&&ready)list(true);
   }
   if(!auto||received||errors.length)status(`${history?.stop?'Остановлено · ':''}Получено ${received} · Пропущено ${skipped} ${errors.join(' · ')}`,!!errors.length);
  }finally{polling=false}
 }
 function schedule(){
  clearInterval(pollTimer);
  if(ui.testing()||!desk.prefs.period)return;
  pollTimer=setInterval(()=>{if(!busy&&!polling&&!desk.busy()&&data.accounts.length&&!document.querySelector('dialog[open]'))run(()=>receive(true))()},desk.prefs.period*60000)
 }
 function download(part){
  modal('Сохранить в «Данные»',field('Имя файла','name',part.name)+`<label>Категория<select name="cat">${catOptions()}</select></label>`,async v=>{
   const bytes=new Uint8Array(await invoke('get_part',{id:part.id}));
   const token=await invoke('begin_upload',{...v,size:bytes.length});
   try{
    for(let i=0;i<bytes.length;i+=2097152)await invoke('append_chunk',bytes.subarray(i,i+2097152),{headers:{'x-upload':token}});
    await invoke('finish_upload',{token});await notes.refresh();status('Вложение сохранено');
   }catch(e){await invoke('abort_upload',{token}).catch(()=>{});throw e}
  });
 }
 function parts(m){
  return m.parts.map((p,i)=>`<button data-${m.folder==='draft'?'preview':'file'}="${i}" class="outline">${m.folder==='draft'?'↗':'↓'} ${esc(p.name)} · ${Math.ceil(p.size/1024)} КБ</button>`).join('');
 }

 // Разбираем входящий HTML в инертном шаблоне и создаём новое дерево только из
 // разрешённых элементов. Удалённые изображения, скрипты, стили и формы не загружаются.
 async function paintImages(root){
  for(const img of root.querySelectorAll('img[data-cid]')){
   try{const bytes=await invoke('get_part',{id:img.dataset.cid});if(!img.isConnected)continue;
    const url=URL.createObjectURL(new Blob([bytes]));imgURLs.push(url);img.src=url
   }catch{img.alt='Изображение недоступно'}
  }
 }
 function editMessage(m){
  right.innerHTML=`<div class="mailActions"><button class="primary" data-act="send">Отправить</button><button data-act="attach">＋ Вложение</button><button data-act="save">Сохранить</button><button data-act="trash">Удалить</button></div>
   ${scheduled.has(m.id)?'<button data-act="unschedule">Отменить отправку · '+esc(new Date(scheduled.get(m.id).when).toLocaleString())+'</button>':''}<div class="cap">${esc(m.from)}</div><form id="mailCompose">
   ${field('Кому · через запятую','to',m.to,'text','id="mailTo" list="addresses"')}
   <datalist id="addresses">${people.filter(c=>c.routes.email).map(c=>`<option value="${esc(c.routes.email)}">${esc(c.name)}</option>`).join('')}</datalist>
   ${field('Тема','subject',m.subject,'text','maxlength="500"')}</form>

   <input type="file" id="mailFiles" multiple hidden>
   <div class="buttons" id="richTools">${richBar()}</div>
   <div id="mailText" class="mailHTML" role="textbox" aria-label="Текст письма" contenteditable="true"></div>
   <div id="mailParts" title="Открыть по нажатию, удалить клавишей Del">${parts(m)}</div>`;
  $('mailParts').onkeydown=e=>{
   const b=e.target.closest('[data-preview]');if(!b||e.key!=='Delete')return;
   e.preventDefault();operate(async()=>{
    const [part]=m.parts.splice(+b.dataset.preview,1);
    if(part.inline)m.html=safeBody(m.html,m.parts);
    await commit();detail(m)
   })
  };
  const editor=$('mailText');
  if(m.html)editor.innerHTML=safeBody(m.html,m.parts);else editor.innerText=m.body;
  paintImages(editor);
  const input=()=>{
   const copy=editor.cloneNode(true);linkText(copy);
   m.body=editor.innerText;m.html=safeBody(copy.innerHTML,m.parts);
   // Удалённое из редактора изображение не должно уехать в скрытой MIME-части.
   const ids=new Set(Array.from(editor.querySelectorAll('img[data-cid]'),img=>img.dataset.cid));
   m.parts=m.parts.filter(p=>!p.inline||ids.has(p.id));$('mailParts').innerHTML=parts(m);m.at=now();dirty=true;clearTimeout(timer);list();
   timer=setTimeout(run(async()=>{await commit();status('Черновик сохранён')}),600)
  };
  $('mailCompose').onsubmit=e=>e.preventDefault();
  $('mailCompose').oninput=e=>{m[e.target.name]=e.target.value;input()};
  editor.oninput=input;editor.ondrop=e=>e.preventDefault();
  bindRich($('richTools'),editor,input);
  async function attach(file,inline){
   if(m.parts.reduce((n,p)=>n+p.size,file.size)>25*1024*1024)throw Error('Общий размер вложений до 25 МБ');
   const id=await invoke('mail_part',new Uint8Array(await file.arrayBuffer()));
   m.parts.push({id,name:file.name,size:file.size,inline});$('mailParts').innerHTML=parts(m);return id
  }
  editor.onpaste=e=>{
   e.preventDefault();const file=Array.from(e.clipboardData.files).find(f=>/^image\/(png|jpeg|webp)$/.test(f.type));
   if(!file){
    const html=e.clipboardData.getData('text/html');if(html)document.execCommand('insertHTML',false,safeBody(html,[]));else document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));
    return
   }
   const range=getSelection().getRangeAt(0).cloneRange();
   operate(async()=>{
    const bitmap=await createImageBitmap(file),canvas=document.createElement('canvas');
    canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);bitmap.close();
    const blob=await new Promise(ok=>canvas.toBlob(ok,'image/png'));
    if(!blob)throw Error('Не удалось преобразовать изображение');
    const id=await attach(new File([blob],'Снимок.png',{type:'image/png'}),true);
    const img=document.createElement('img');img.dataset.cid=id;img.src=URL.createObjectURL(blob);imgURLs.push(img.src);
    range.deleteContents();range.insertNode(img);range.setStartAfter(img);range.collapse(true);
    input();await commit();
    requestAnimationFrame(()=>{editor.focus();getSelection().removeAllRanges();getSelection().addRange(range)})
   })
  };
  $('mailFiles').onchange=e=>{const files=Array.from(e.target.files);e.target.value='';operate(async()=>{for(const f of files){await attach(f,false);await commit()}})}
 }
 function detail(m){showDetail(m);if(m&&m.folder!=='trash')objects.panel(right,m.id)}
 function showDetail(m){
  release();
  if(!m){right.innerHTML='<div class="cap">Просмотр</div><h2>Письмо</h2><p class="sub">Выберите письмо или создайте новое.</p>';return}
  if(m.folder==='draft')return editMessage(m);
  const chain=new Set([m]),refs=new Set([m.mid,m.parent].filter(Boolean));
  for(const x of chain)for(const y of data.messages){
   if(y.box!==x.box||y.folder==='trash'||chain.has(y))continue;
   if(refs.has(y.mid)||refs.has(y.parent)){chain.add(y);if(y.mid)refs.add(y.mid);if(y.parent)refs.add(y.parent)}
  }
  chain.delete(m);
  right.innerHTML=`<div class="mailActions">${m.folder==='trash'?'<button data-act="restore">Восстановить</button>':`
   ${m.folder==='outbox'?'<button data-act="send">Повторить отправку</button><button data-act="draft">В черновики</button>':''}
   <button class="primary" data-act="reply">Ответить</button><button data-act="forward">Переслать</button>
   <button data-act="task">${m.task?'Открыть задачу':'＋ Задача'}</button>
   ${m.remote?'<button data-act="contact">＋ Контакт</button><button data-act="unread">Не прочитано</button>':''}
   <button data-act="${m.folder==='archive'?'inbox':'archive'}">${m.folder==='archive'?'Во входящие':'В архив'}</button><button data-act="trash">Удалить</button>`}</div>
   <div class="cap">${stamp(m.at)}</div><h2>${esc(subject(m))}</h2><strong>${esc(m.sender||m.from)}</strong>
   <div class="sub">${m.sender?esc(m.from)+'<br>':''}Кому · ${esc(m.to)}</div><hr>
   ${m.folder==='outbox'?'<p class="late">Проверьте доставку перед повтором.</p>':''}
   <div id="letterHTML" class="mailHTML"></div>${parts(m)}
   ${chain.size?'<hr><div class="cap">Связанные письма</div>'+[...chain].map(x=>`<button data-msg="${x.id}">${esc(subject(x))} · ${stamp(x.at)}</button>`).join(''):''}`;
  const content=$('letterHTML');
  if(m.html)content.innerHTML=safeBody(m.html,m.parts,'read');
  if(!content.textContent.trim()&&!content.querySelector('img'))content.innerText=m.body;
  linkText(content);
  // Сетевые картинки могут служить маяками. Загружаем их только по выбору читателя.
  if(content.querySelector('[data-remote]')){
   const load=document.createElement('button');load.textContent='Показать внешние картинки';content.before(load);
   load.onclick=e=>{
    e.stopPropagation();
    for(const img of content.querySelectorAll('[data-remote]')){img.referrerPolicy='no-referrer';img.crossOrigin=null;img.src=img.dataset.remote}
    load.remove()
   }
  }
  paintImages(content)
 }
 const canArchive=m=>m&&!['archive','trash','draft','outbox'].includes(m.folder);
 // Меню привязано к строке под курсором. Открывать и отмечать письмо прочитанным для команды не нужно.
 function letterMenu(e){
  const row=e.target.closest('.mailRow');
  if(!row)return;
  e.preventDefault();
  const m=data.messages.find(x=>x.id===row.dataset.msg);
  if(!m||busy)return;
  body.querySelector('.letterMenu')?.remove();
  const menu=document.createElement('div');
  menu.className='letterMenu';menu.popover='auto';
  const received=!!m.remote,deleted=m.folder==='trash';
  const group=picked.has(m.id)?selectedLetters():[];
  for(const [act,label,enabled] of group.length?groupCommands(group):[
   m.read?['unread','Пометить непрочитанным',true]:['markRead','Пометить прочитанным',true],
   ['fromLetter','＋ Правило',received],['archive','＋ В архив',canArchive(m)],['trash','Удалить',!deleted],
   ['forward','Переслать',!deleted],['task',m.task?'Открыть задачу':'＋ Задача',!deleted],
   ['contact','＋ Контакт',received],['reply','Ответить',!deleted&&!!(received||m.to)]
  ]){
   const b=document.createElement('button');
   b.dataset.act=act;b.dataset.letter=m.id;b.textContent=label;b.disabled=!enabled;menu.append(b);
  }
  body.append(menu);menu.showPopover();
  menu.style.left=Math.max(0,Math.min(e.clientX,innerWidth-menu.offsetWidth-6))+'px';
  menu.style.top=Math.max(0,Math.min(e.clientY,innerHeight-menu.offsetHeight-6))+'px';
  menu.ontoggle=()=>{if(!menu.matches(':popover-open'))menu.remove()};
 }
 // На панели и в контекстном меню действуют одни и те же ограничения.
 function groupCommands(items){
  return [['markRead','Пометить прочитанными',items.some(m=>!m.read)],
   ['unread','Пометить непрочитанными',items.some(m=>m.read)],
   ['archive','В архив',canMove(items,'archive')],['trash','Удалить',canMove(items,'trash')]];
 }
 function list(){
  body.oncontextmenu=letterMenu;
  const q=query();
  const rows=(q?matches(q):data.messages.filter(m=>inBox(m)&&inFolder(m,folder)&&(!onlyUnread||!m.read))).sort((a,b)=>b.at-a.at);
  const visible=new Set(rows.map(m=>m.id));
  for(const id of picked)if(!visible.has(id))picked.delete(id);
  if(picked.size){
   top.innerHTML=`<strong>Выбрано: ${picked.size}</strong>`+groupCommands(selectedLetters()).map(([act,label,enabled])=>
    `<button data-act="${act}" ${enabled?'':'disabled'}>${label}</button>`).join('')+'<button data-act="cancelSelection">Снять выделение</button>';
  }
  body.innerHTML=`<div class="listTitle"><h2>${q?'Поиск по ящикам':esc(folders[folder]||[...custom(),...serverFolders()].find(f=>f.id===folder)?.name||'')}</h2><span>${rows.length}</span>${folder==='trash'&&!q?'<button data-act="clear">Очистить</button>':''}</div>`+
   (rows.map(m=>`<button draggable="${!['outbox','draft','trash'].includes(m.folder)}" class="mailRow ${picked.has(m.id)?'picked':m.id===selectedId?'active':''} ${m.read?'':'unread'}" data-msg="${m.id}">
   <div>${desk.prefs.lines===2?'':`<time>${stamp(m.at)}</time>`}${esc(peer(m))}</div><b>${m.flag?'🚩 ':''}${m.category&&cats.some(c=>c.id===m.category)?'['+esc(catName(m.category))+'] ':''}${m.parts.length?'📎 ':''}${esc(subject(m))}</b>${desk.prefs.lines===2?'':`<small>${esc(m.body.slice(0,180))}</small>`}</button>`).join('')||
   `<div class="vacant"><h3>${q?'Совпадений нет':'Здесь пока нет писем'}</h3>${!q&&folder==='inbox'?'<button data-act="receive" class="outline">Получить с сервера</button>':''}</div>`)
 }
 function render(id){
  const target=data.messages.find(m=>m.id===id);
  if(target){clearSelection();if(box||!folders[target.folder])box=target.box;if(!inFolder(target,folder))folder=target.folder;selectedId=id;onlyUnread=false;if(!target.read){target.read=true;dirty=true;run(commit)()}}
  const a=account(),any=data.accounts.length;
  left.onclick=body.onclick=top.onclick=right.onclick=click;body.scrollTop=right.scrollTop=0;
  const unread=new Map();
  for(const m of data.messages)if(inFolder(m,'inbox')&&!m.read)unread.set(m.box,(unread.get(m.box)||0)+1);
  left.innerHTML=`<div class="mailActions"><button data-act="addBox">＋ Ящик</button><button data-folder="rules">Правила</button><button data-act="settings" ${a?'':'disabled'}>Настройка ящика</button><button data-act="deleteBox" ${a?'':'disabled'}>Удалить ящик</button></div>
   <div class="cap">Ящики</div><button data-box="" class="${!box?'active':''}">Все</button>${data.accounts.map(o=>`<button class="${o.id===box?'active':''}" data-box="${o.id}">${esc(o.email)} (${unread.get(o.id)||0})</button>`).join('')}
   ${any?'<hr>'+Object.entries(folders).map(([k,v])=>`<button ${['archive','trash'].includes(k)?`data-drop="${k}"`:''} data-folder="${k}" class="${folder===k?'active':''}">${v}<span>${data.messages.filter(m=>inBox(m)&&inFolder(m,k)&&(k!=='inbox'||!m.read)).length||''}</span></button>`).join(''):''}
   ${a?.protocol==='IMAP'?`<hr><div class="cap">Сервер</div><button data-act="imap">Папки сервера</button>${serverFolders().map(f=>`<button data-folder="${esc(f.id)}" style="padding-left:${10+Math.min(5,f.depth||0)*10}px" class="${folder===f.id?'active':''}" title="${esc(f.name)}${f.enabled?'':' · загрузка отключена'}">${esc(f.name)}${f.enabled?'':' · локально'}<span>${data.messages.filter(m=>inBox(m)&&inFolder(m,f.id)).length||''}</span></button>`).join('')}` :''}
   ${a?`<hr><div class="cap">Мои папки</div>${custom().map(f=>`<div class="customFolder" data-drop="${f.id}"><button data-folder="${f.id}" class="${folder===f.id?'active':''}">${esc(f.name)}<span>${data.messages.filter(m=>m.folder===f.id).length||''}</span></button><button data-rename="${f.id}" title="Переименовать">✎</button><button data-delete="${f.id}" title="Удалить папку">×</button></div>`).join('')}<button data-act="newFolder">＋ Папка</button>`:''}`;
  body.ondragstart=e=>{const b=e.target.closest('[data-msg]');if(!b)return;
   // Фиксируем состав перетаскиваемой группы в момент начала жеста.
   dragged=picked.has(b.dataset.msg)?[...picked]:[b.dataset.msg];
   e.dataTransfer.setData('application/x-pim-letter',b.dataset.msg)};
  body.ondragend=()=>{dragged=[]};
  left.ondragover=e=>{const row=e.target.closest('[data-drop]');if(row&&e.dataTransfer.types.includes('application/x-pim-letter')){e.preventDefault();row.classList.add('over')}};
  left.ondragleave=e=>e.target.closest('[data-drop]')?.classList.remove('over');
  left.ondrop=e=>{const row=e.target.closest('[data-drop]');if(!row)return;e.preventDefault();row.classList.remove('over');const raw=e.dataTransfer.getData('application/x-pim-letter');
   if(!dragged.includes(raw))return;
   const ids=new Set(dragged);dragged=[];
   operate(()=>{
    const items=data.messages.filter(m=>ids.has(m.id));
    if(items.length===ids.size)return applyLetters(items,row.dataset.drop)
   })};
  top.innerHTML=`<button class="primary" data-act="new">＋ Написать</button>${any?'<button class="outline" data-act="receive">Получить</button>':''}${folder==='inbox'&&any?`<button data-act="filter" class="${onlyUnread?'active':''}">Непрочитанные</button><button data-act="fromLetter" ${active()?'':'disabled'}>＋ Правило</button>`:''}`;
  if(any&&folder!=='contacts'&&folder!=='rules')top.insertAdjacentHTML('beforeend',`<button data-act="archive" ${canArchive(active())?'':'disabled'}>В архив</button><button data-act="readAll">Прочитать все</button>`);
  if(['contacts','rules'].includes(folder)){
   const contacts=folder==='contacts';
   const items=contacts?people:data.rules.filter(inBox);
   body.innerHTML=`<h2>${contacts?'Контакты':'Правила обработки'}</h2><button class="outline" data-act="addItem">＋ ${contacts?'Контакт':'Правило'}</button>`+
    items.map(x=>`<div class="directoryRow"><button data-edit="${x.id}">${esc(contacts?x.name+' · '+(x.routes.email||''):[x.enabled===false?'Отключено':'',x.from,x.subject].filter(Boolean).join(' · ')+' → '+[x.destination==='archive'?'Архив':data.folders.find(f=>f.id===x.destination)?.name,x.markRead?'Прочитано':'',x.task!==false?catName(x.cat):''].filter(Boolean).join(', '))}</button>${contacts&&x.routes.email?`<button data-write="${x.id}">Написать</button>`:''}<button data-del="${x.id}" title="Удалить">×</button></div>`).join('');
   right.innerHTML=contacts?'<h2>Адресная книга</h2>Общий справочник контактов PIM.':'<h2>Сортировка писем</h2>Выберите ящик и задайте правила. При получении применяется первое совпадение.';return
  }
  if(!any){
   body.innerHTML='<div class="vacant"><div class="envelope">✉</div><h2>Подключите почту</h2><button class="primary" data-act="addBox">＋ Подключить ящик</button></div>';
   right.innerHTML='<h2>Подключение</h2><p>IMAP · 993 или POP3 · 995</p><p>SMTP · 465 или 587</p>';return
  }
  list();detail(active());
  if(picked.size)right.innerHTML=`<h2>Выбрано писем: ${picked.size}</h2><p class="sub">Ctrl меняет выделение одного письма, Shift выделяет диапазон. Перетащите выделенные письма в папку слева.</p>`
 }
 const operate=run(async fn=>{
  if(busy)return;
  busy=true;$('agenda').inert=true;
  try{if(dirty)await commit();await fn()}finally{busy=false;$('agenda').inert=false}
 });
 function click(e){
  const b=e.target.closest('button');if(!b)return;
  const d=b.dataset,m=d.letter?data.messages.find(x=>x.id===d.letter):active(),a=account();
  if(d.letter&&!m)return;
  b.closest('.letterMenu')?.hidePopover();
  if(d.act==='unschedule'){scheduled.delete(m.id);b.remove();return}
  if(d.format)return;
  if(d.preview!==undefined)return openAttachment(m.parts[+d.preview]);
  if(d.act==='contact')return run(()=>desk.contact(null,{name:m.sender||m.from,routes:{email:m.from}}))();
  if(folder==='contacts'){
   if(d.edit||d.act==='addItem')return run(()=>desk.contact(d.edit,{},()=>render()))();
   if(d.del)return desk.removeContact(d.del,()=>render());
  }
  if(d.act==='attach')return $('mailFiles').click();
  if(d.act==='task'&&m.task)return run(ui.task)(m.task);
  operate(async()=>{
   if(d.box!==undefined){box=d.box;return switchFolder(folders[folder]||folder==='rules'?folder:'inbox')}
   if(d.rename)return folderForm(custom().find(x=>x.id===d.rename));
   if(d.delete)return removeFolder(custom().find(x=>x.id===d.delete));
   if(d.folder)return switchFolder(d.folder);
   if(d.msg&&b.matches('.mailRow')&&(e.ctrlKey||e.metaKey||e.shiftKey))return selectLetter(d.msg,e);
   if(d.msg){localFilter='';return render(d.msg)}
   if(d.file!==undefined)return download(m.parts[+d.file]);

   const items=folder==='contacts'?people:data.rules;
   if(d.write)return create(items.find(x=>x.id===d.write).routes.email);
   if(d.del)return modal('Удалить запись?','',async()=>{items.splice(items.findIndex(x=>x.id===d.del),1);await commit();render()},'Удалить');
   if(d.edit||d.act==='addItem'){const r=items.find(x=>x.id===d.edit);if(r)box=r.box;return rule(r)}
   switch(d.act){
    case 'readAll':
     for(const item of data.messages)if(inBox(item)&&inFolder(item,folder))item.read=true;
     await commit();return render();
    case 'fromLetter':return rule(null,m);
    case 'addBox':return settings();
    case 'settings':return settings(a);
    case 'imap':return chooseFolders(a);
    case 'clear':return clearTrash();
    case 'deleteBox':return removeBox(a);
    case 'newFolder':return folderForm();
    case 'new':return create();
    case 'save':await commit();return status('Черновик сохранён');
    case 'filter':onlyUnread=!onlyUnread;return render();
    case 'send':
     if(m.folder==='outbox')return modal('Повторить отправку?','Если сервер уже принял письмо, получатель получит копию.',async()=>{
      busy=true;try{await transmit(m)}finally{busy=false}
     },'Отправить');
     return transmit(m);
    case 'receive':return receive();
    case 'forward':return create('',m,true);
    case 'reply':return create(m.remote?m.from:m.to,m);
    case 'task':return modal('Создать задачу',`<p>${esc(subject(m))}</p><select name="cat">${catOptions()}</select>`,async v=>{await makeTask(m,v.cat);render()},'Создать');
    case 'cancelSelection':clearSelection();return render();
    case 'markRead':case 'unread':case 'archive':case 'trash':
     return applyLetters(picked.size&&(!d.letter||picked.has(d.letter))?selectedLetters():m?[m]:[],d.act);
    case 'draft':case 'restore':case 'inbox':
     m.folder=d.act==='restore'?m.previous:d.act;await commit();return switchFolder(m.folder,m.id);
   }
  });
 }
 // Обратимые изменения держим в памяти. Сверяем изменённые поля перед отменой.
 const undoMail=new Map();
 function keepUndo(a,items,keys){
  const values=()=>items.map(x=>keys.map(k=>x[k]));
  const before=values();
  return ()=>{
   const after=JSON.stringify(values());
   undoMail.set(a.box,()=>{
    if(items.some(x=>!data.messages.includes(x))||JSON.stringify(values())!==after)throw Error('Письмо изменилось после операции');
    items.forEach((x,i)=>keys.forEach((k,j)=>{x[k]=before[i][j]}))
   })
  }
 }
 async function extraMail(tool,a,category,stale){
  const index=new Map(data.messages.map(x=>[x.id,x]));
  const items=a.targets.map(row=>{
   const x=index.get(row.id);
   if(!x||x.box!==a.box||x.from!==row.from||x.subject!==row.subject||x.folder!==row.folder)stale();
   return x
  });
  const own=data.folders.filter(f=>f.box===a.box);
  const source=items[0],localTask=()=>{const t=tasks.find(x=>x.id===a.taskId&&!x.trash&&!x.shared&&x.revision===a.revision);if(!t)stale();return t};
  const saveTask=async(t,fields)=>{const saved=await invoke('write_task',{id:t.id,revision:t.revision,fields:{...t,...fields}});Object.assign(t,saved);return {kind:'task',item:saved}};
  if(tool==='mail_attach_to_task'||tool==='mail_save_attachment'){
   const part=source.parts.find(p=>p.id===a.part&&p.name===a.attachment);if(!part)stale();
   if(tool==='mail_attach_to_task'){
    const t=localTask();if(t.attachments.some(f=>f.id===part.id))throw Error('Файл уже в задаче');
    return saveTask(t,{attachments:[...t.attachments,{id:part.id,name:part.name,size:part.size}]})
   }
   const bytes=new Uint8Array(await invoke('get_part',{id:part.id}));
   const token=await invoke('begin_upload',{cat:category,name:a.name||part.name,size:bytes.length});
   try{
    for(let i=0;i<bytes.length;i+=2097152)await invoke('append_chunk',bytes.subarray(i,i+2097152),{headers:{'x-upload':token}});
    await invoke('finish_upload',{token});await notes.refresh();return {summary:'Вложение сохранено в Данных'}
   }catch(e){await invoke('abort_upload',{token}).catch(()=>{});throw e}
  }
  // Общие задачи требуют серверного согласования. Здесь изменяем только локальные.
  if(tool==='mail_create_tasks'){
   if(items.some(x=>x.task)||new Set(items).size!==items.length)stale();
   let done=0;
   try{for(const x of items){await makeTask(x,category,{due:a.due});done++}}
   catch(e){throw Error('Создано задач · '+done+'. '+String(e))}
   return {summary:'Создано задач · '+done,createdTasks:done}
  }
  if(tool==='mail_link_task'||tool==='mail_update_task'){
   const t=localTask();
   if(source.task&&source.task!==t.id)stale();
   if(tool==='mail_update_task'){
    const extra='\n'+source.from+' · '+subject(source)+'\n'+a.text;
    await saveTask(t,{due:a.due||t.due,description:t.description+extra,rich:t.rich?t.rich+'<p>'+esc(extra).replaceAll('\n','<br>')+'</p>':''})
   }
   source.task=t.id;await commit();return {kind:'task',item:t}
  }
  if(tool==='mail_create_event'||tool==='mail_create_reminder'){
   await agenda.calendar.addFromMail({...a,reminder:tool==='mail_create_reminder'},category,source);
   return {summary:'Календарь · '+a.day+' '+a.time+' · '+a.title}
  }
  if(tool==='mail_track_reply'){
   if(source.remote||!source.mid||!/^\d{4}-\d\d-\d\d$/.test(a.due)||!Number.isFinite(Date.parse(a.due)))throw Error('Проверьте срок и отправленное письмо');
   source.trackUntil=a.due;await commit();return {summary:'Контроль ответа до '+a.due}
  }
  if(tool==='mail_create_note'){
   const item=await invoke('write_note',{edit:{id:null,revision:0,cat:category,title:a.title,body:[source.from+' · '+subject(source),...a.text.split('\n')].map(line=>({tag:'p',children:[line]})),trash:false}});
   notes.accept(item);return {kind:'note',item}
  }
  if(a.prior){
   const rule=data.rules.find(r=>r.box===a.box&&r.id===a.ruleId);
   if(!rule||Object.keys({...a.prior,...rule}).some(k=>a.prior[k]!==rule[k]))stale();
   if(tool==='mail_delete_rule')data.rules=data.rules.filter(r=>r!==rule);
   else if(tool==='mail_disable_rule')rule.enabled=false;
   else if(tool==='mail_update_rule'){
    const next={...rule};
    for(const k of ['from','subject','markRead','task','enabled'])if(k in a)next[k]=a[k];
    if('from' in a)next.useFrom=!!a.from.trim();
    if('subject' in a)next.useSubject=!!a.subject.trim();
    if('folder' in a)next.destination=!a.folder?'':a.folder==='Архив'?'archive':own.find(x=>x.name===a.folder)?.id;
    if(('folder' in a&&next.destination===undefined)||(!next.destination&&!next.markRead&&next.task===false)||
       !(next.useFrom!==false&&next.from?.trim()||next.useSubject!==false&&next.subject?.trim()))throw Error('Проверьте папку, условие и действие');
    Object.assign(rule,next)
   }else if(tool==='mail_apply_rule'){
    const matches=a.hits.map(row=>{const x=index.get(row.id);if(!x||x.folder!=='inbox'||x.subject!==row.subject||x.from!==row.from||!accepts(rule,x))stale();return x});
    const moved=[];let createdTasks=0;
    for(const x of matches){
     if(rule.task!==false&&await makeTask(x,rule.cat||category))createdTasks++;
     applyRule(rule,x);if(x.folder!=='inbox')moved.push(x.id)
    }
    await commit();
    return {summary:'Применено правило · совпадений '+matches.length+' · перемещено '+moved.length+' · создано задач '+createdTasks,moved,createdTasks}
   }else stale();
   await commit();return {summary:'Правило · '+tool+(a.hits?' · '+a.hits.length:'')}
  }
  if(a.draft&&(source.to!==a.draft.to||source.body!==a.draft.body||JSON.stringify(source.parts.map(p=>({name:p.name,id:p.id})))!==JSON.stringify(a.draft.parts.map(p=>({name:p.name,id:p.id})))))stale();
  if(tool==='mail_create_template'){
   data.templates??=[];
   if(data.templates.some(t=>t.box===a.box&&t.name===a.name))throw Error('Шаблон уже существует');
   data.templates.push({box:a.box,name:a.name,subject:a.subject,text:a.text});
   await commit();return {summary:'Создан шаблон · '+a.name}
  }
  if(['mail_forward','mail_reply_all','mail_apply_template'].includes(tool)){
   const id=uuid(),from=a.account,forward=tool==='mail_forward';
   const draft={id,box:a.box,from,to:a.to,mid:id+'@'+from.split('@').pop(),parent:tool==='mail_reply_all'?source.mid:'',folder:'draft',read:true,
    subject:a.subject,at:now(),body:forward?[a.text||'',source.from,source.subject,source.body].join('\n'):a.text,parts:forward?source.parts.map(p=>({...p,inline:false})):[]};
   data.messages.unshift(draft);await commit();return {kind:'mail',item:draft}
  }
  if(tool==='mail_schedule_send'){
   const when=new Date(a.when).getTime();
   if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(a.when)||!Number.isFinite(when)||when<=Date.now()||!source.to.trim())throw Error('Проверьте адрес и будущее время отправки');
   scheduled.set(source.id,{when,original:JSON.stringify(source)});
   return {summary:'Запланирована отправка · '+a.when+' · до закрытия PIM'}
  }
  if(tool==='mail_edit_draft'||tool==='mail_add_attachment'){
   scheduled.delete(source.id);
   if(tool==='mail_add_attachment')source.parts.push(await invoke('file_to_mail',{id:a.fileId}));
   else{
    if(a.to!=null)source.to=a.to;
    if(a.subject!=null)source.subject=a.subject;
    if(a.text!=null){source.body=a.text;delete source.html}
   }
   await commit();return {kind:'mail',item:source}
  }
  if(tool==='mail_undo'){
   const undo=undoMail.get(a.box);if(!undo)throw Error('Нет обратимых операций в этом ящике');
   undo();undoMail.delete(a.box)
  }else if(['mail_create_folder','mail_rename_folder'].includes(tool)){
   const name=a.name.trim(),folder=own.find(x=>x.name===a.folder);
   if([...Object.values(folders),...own.map(x=>x.name)].some(x=>x.toLowerCase()===name.toLowerCase()))throw Error('Название папки уже используется');
   if(tool==='mail_create_folder'){
    const f={id:a.newFolder||uuid(),box:a.box,name};data.folders.push(f);
    undoMail.set(a.box,()=>{if(!data.folders.includes(f)||f.name!==name||data.messages.some(x=>x.folder===f.id)||data.rules.some(x=>x.destination===f.id))stale();data.folders=data.folders.filter(x=>x!==f)})
   }else{
    if(!folder)stale();folder.name=name;undoMail.set(a.box,()=>{if(!data.folders.includes(folder)||folder.name!==name)stale();folder.name=a.folder})
   }
  }else{
   const cat=cats.find(c=>c.name===a.category);
   if(tool==='mail_set_category'&&a.category&&!cat)throw Error('Категория не найдена');
   const keys={mail_mark_unread:['read'],mail_set_flag:['flag'],mail_set_category:['category'],mail_trash:['folder','previous'],mail_restore:['folder','previous']}[tool];
   if(!keys)throw Error('Команда недоступна');
   const done=keepUndo(a,items,keys);
   for(const x of items){
    if(tool==='mail_mark_unread')x.read=false;
    if(tool==='mail_set_flag')x.flag=a.flag;
    if(tool==='mail_set_category')x.category=cat?.id||'';
    if(tool==='mail_trash'){x.previous=x.folder;x.folder='trash'}
    if(tool==='mail_restore'){x.folder=folders[x.previous]||own.some(f=>f.id===x.previous)?x.previous:'inbox';delete x.previous}
   }
   done()
  }
  selectedId='';clearSelection();await commit();
  if(tool==='mail_create_folder')return {summary:'Создана папка «'+a.name.trim()+'»',createdFolders:1};
  return {summary:'Выполнено · '+tool+(items.length?' · '+items.length:'')}
 }
 // Применяем только одноразовое решение Rust. Работаем с живыми объектами,
 // чтобы не затереть письма, полученные во время ответа модели.
 async function approvedMail({tool,args:a,category},send=false){
  const acc=data.accounts.find(x=>x.id===a.box&&x.email===a.account);
  const m=data.messages.find(x=>x.box===a.box&&x.id===a.id);
  const stale=()=>{throw Error('Почта изменилась. Повторите запрос.')};
  if(!acc||busy||polling)stale();
  if(a.original&&(!m||m.folder==='trash'||m.subject!==a.original.subject||m.from!==a.original.from||
    (tool==='mail_move'&&(folders[m.folder]||data.folders.find(f=>f.box===a.box&&f.id===m.folder)?.name)!==a.original.folder)))stale();
  if(a.destination&&a.destination!=='archive'&&!data.folders.some(f=>f.box===a.box&&f.id===a.destination&&f.name===a.folder))stale();
  if((a.task||['mail_task','mail_create_tasks','mail_create_event','mail_create_reminder','mail_create_note','mail_save_attachment'].includes(tool))&&!cats.some(c=>c.id===category))stale();
  busy=true;
  try{
   if(a.targets)return await extraMail(tool,a,category,stale);
   if(tool==='mail_move_found'||tool==='mail_mark_found_read'){
    // Сначала проверяем всю группу. При расхождении ни одно письмо не меняем.
    const byId=new Map(data.messages.map(x=>[x.id,x]));
    const group=a.batch.map(row=>{
     const x=byId.get(row.id);
     if(!x||x.box!==a.box||x.from!==row.from||x.subject!==row.subject||['draft','outbox','trash'].includes(x.folder)||
       (tool==='mail_mark_found_read'?!!x.read!==row.read:(folders[x.folder]||data.folders.find(f=>f.box===a.box&&f.id===x.folder)?.name)!==row.folder))stale();
     return x
    });
    if(!group.length||new Set(group).size!==group.length)stale();
    const done=keepUndo(a,group,tool==='mail_move_found'?['folder','origin']:['read']);
    for(const x of group){
     if(tool==='mail_mark_found_read')x.read=true;
     else{
      if(a.destination!=='archive'&&folders[x.folder])x.origin=x.folder;
      x.folder=a.destination;if(selectedId===x.id)selectedId=''
     }
    }
    done();clearSelection();await commit();return {count:group.length,moved:tool==='mail_move_found'?group.map(x=>x.id):[]}
   }
   if(tool==='mail_task'){
    if(m.task)stale();
    return {kind:'task',item:await makeTask(m,category,a),createdTasks:1}
   }
   if(tool==='mail_rule'){
    const rule={id:uuid(),box:a.box,from:a.from?.trim()||'',subject:a.subject?.trim()||'',useFrom:!!a.from?.trim(),useSubject:!!a.subject?.trim(),destination:a.destination||'',task:!!a.task,markRead:!!a.markRead,cat:category};
    // Повторный ответ модели не должен добавлять копию уже созданного правила.
    if(data.rules.some(r=>r.box===rule.box&&r.enabled!==false&&
      ['from','subject'].every(k=>(r[k]||'').trim().toLowerCase()===rule[k].toLowerCase()&&(!rule[k]||r[k==='from'?'useFrom':'useSubject']!==false))&&
      (r.destination||'')===rule.destination&&!!r.markRead===rule.markRead&&(r.task!==false)===rule.task&&(!rule.task||r.cat===rule.cat)))throw Error('Такое правило уже действует. Проверьте список правил.');
    data.rules.push(rule);await commit();
    const details=[rule.from&&'отправитель содержит «'+rule.from+'»',rule.subject&&'тема содержит «'+rule.subject+'»',
     a.folder&&'папка «'+a.folder+'»',rule.markRead&&'пометить прочитанным',rule.task&&'создать задачу'].filter(Boolean);
    return {createdRules:1,summary:'Создано правило для будущих писем · '+details.join(' · ')}
   }
   if(tool==='mail_compose'||tool==='mail_reply'){
    const id=uuid(),draft={id,box:a.box,from:acc.email,to:a.to,mid:id+'@'+acc.email.split('@').pop(),
     parent:m?.mid||'',subject:a.subject,body:a.text,at:now(),folder:'draft',read:true,parts:[]};
    data.messages.unshift(draft);await commit();
    if(send)await transmit(draft);
    return {kind:'mail',item:draft}
   }
   const done=keepUndo(a,[m],tool==='mail_move'?['folder','origin']:['read']);
   if(tool==='mail_mark_read')m.read=true;
   else if(tool==='mail_move'){
    if(a.destination!=='archive'&&folders[m.folder])m.origin=m.folder;
    m.folder=a.destination;if(selectedId===m.id)selectedId='';clearSelection()
   }else throw Error('Неизвестная команда почты');
   done();await commit();return {kind:'mail',item:m,moved:tool==='mail_move'?[m.id]:[]}
  }finally{busy=false}
 }
 // Адаптер переписки работает с единым почтовым хранилищем без второй копии сообщения.
 // Напоминания и приглашения создаются только в черновиках.
 async function workDraft(id,to,subject,text){
  const account=data.accounts.find(a=>a.id===id);if(!account||!to)throw Error('Проверьте ящик и адресата');
  return approvedMail({tool:'mail_compose',args:{account:account.email,box:id,to,subject,text}})
 }
 return {key,workDraft,accountExists:(id,email)=>data.accounts.some(a=>a.id===id&&a.email===email),approvedMail,polling:()=>polling,replaceRules:rules=>{data.rules=rules},schedule,deliver,download,boxOptions,
  previousContacts:()=>data.contacts||[],
  async migrated(){if(data.contacts?.length){data.contacts=[];await commit()}},
  boxes:()=>data.accounts.map(({id,email})=>({id,email})),
  correspondence(addresses){
   if(!addresses.length)return [];
   return data.messages.filter(m=>!['trash','draft','outbox'].includes(m.folder)&&(m.remote?addresses.includes(m.from.toLowerCase()):m.to.split(/[,;]/).some(s=>addresses.includes(s.trim().toLowerCase())))).map(m=>({mail:m.id,taskId:m.task,box:m.box,mid:m.mid,parent:m.parent,subject:subject(m),address:m.remote?m.from.toLowerCase():m.to.split(/[,;]/).map(a=>a.trim().toLowerCase()).find(a=>addresses.includes(a)),label:'E-Mail',body:subject(m)+'\n'+m.body,at:m.at,incoming:!!m.remote,parts:m.parts,unread:!m.read}))
  },
  async mark(rows){const ids=new Set(rows.filter(x=>x.unread).map(x=>x.mail));if(!ids.size)return;for(const m of data.messages)if(ids.has(m.id))m.read=true;await commit()},
  materials:()=>data.messages.filter(m=>m.remote&&m.folder!=='trash').map(m=>({id:m.id,kind:'mail',title:m.subject,text:'От: '+m.from+'\n'+Array.from(m.body.slice(0,24000)).slice(0,12000).join(''),revision:0})),
  entries:()=>data.messages,currentId:()=>selectedId,accept(m){data.messages.unshift(m)},
  init(state){clearSelection();data=state||{accounts:[],contacts:[],messages:[],rules:[]};data.folders??=[];data.removed??=[];box=data.accounts[0]?.id||''},render,finish,commit,busy:()=>busy,create:()=>operate(()=>create()),
  closeDraft:()=>operate(async()=>{
   await commit();selectedId='';right.innerHTML='<p class="sub">Черновик сохранён</p>';list()
  }),
  matches:q=>matches(q).map(m=>[m.id,subject(m)]),search:()=>{clearSelection();render()},
  async test(){
   if(account()&&data.messages[0]?.subject!=='Проверка <b>')throw Error('draft restart');
   if(!account()){data.accounts.push({id:uuid(),email:'test@example.invalid'});box=data.accounts[0].id}
   desk.prefs.signature='Подпись';await create('example@example.invalid');desk.prefs.signature='';
   if(!active().body.endsWith('Подпись'))throw Error('signature');
   desk.prefs.lines=2;list();if(body.querySelector('.mailRow small'))throw Error('mail rows');desk.prefs.lines=3;
   const safe=safeBody('<a href="javascript:bad">нет</a><a href="https://example.invalid">да</a><img src="https://example.invalid/test">',[],'read');
   if(safe.includes('javascript:')||!safe.includes('href="https://')||!safe.includes('data-remote')||safe.includes(' src='))throw Error('html links');
   const m=active(),f=$('mailCompose').elements;f.subject.value='Проверка <b>';f.subject.dispatchEvent(new Event('input',{bubbles:true}));await finish();
   if((await invoke('agenda_load',{area:'mail'})).messages[0].subject!==m.subject||!body.innerText.includes('<b>'))throw Error('draft');
   if(!(await lookup.find('проверка <b>')).some(r=>r.type==='Почта'&&r.title===m.subject))throw Error('global mail search');
   if(await press('a',true,$('mailText'))||await press('Delete',false,$('mailText')))throw Error('mail editor keys');
   const editor=$('mailText'),range=document.createRange(),selection=getSelection();
   editor.focus();range.selectNodeContents(editor);selection.removeAllRanges();selection.addRange(range);
   const canvas=document.createElement('canvas'),transfer=new DataTransfer();
   const png=await new Promise(ok=>canvas.toBlob(ok));
   transfer.items.add(new File([png],'test.png',{type:'image/png'}));
   editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
   // Подпись уже заполняет HTML до вставки. Ждём завершения записи самого снимка.
   for(let i=0;i<150&&(busy||!m.parts[0]?.inline);i++)await new Promise(ok=>setTimeout(ok,20));
   if(!m.parts[0]?.inline||!m.html?.includes('cid:'+m.parts[0].id)||m.html.includes('blob:'))throw Error('mail paste '+$('notice').textContent);
   const attachment=$('mailParts').querySelector('[data-preview]');
   if(!attachment||!($('mailText').compareDocumentPosition(attachment)&Node.DOCUMENT_POSITION_FOLLOWING))throw Error('mail attachment position');
   attachment.focus();attachment.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));
   await Promise.resolve();
   for(let i=0;i<150&&busy;i++)await new Promise(ok=>setTimeout(ok,20));
   if(m.parts.length||$('mailParts').children.length)throw Error('delete attachment');
   if(!accepts({box:m.box,from:'не совпадает',useFrom:false,subject:'проверка'},m)||accepts({box:m.box,subject:'нет'},m))throw Error('rule flags');
   rule(null,m);
   const form=$('agendaDialog').querySelector('form');
   if(form.elements.from.value!==m.from||form.elements.subject.value!==m.subject)throw Error('rule defaults');
   $('agendaDialog').close();
   data.rules=[{box,from:'EXAMPLE',subject:'проверка'}];if(!matchRule(m))throw Error('rule');
   switchFolder('contacts');if(!body.innerText.includes('Я'))throw Error('shared contacts');
   if(safeBody('<b>текст</b><script>1</script><img src="https://example.invalid/x">',[])!=='<b>текст</b>')throw Error('unsafe html');
   data.folders=[{id:uuid(),box,name:'Пример'}];if(custom().length!==1)throw Error('folder');
   box='';if(custom().length)throw Error('folder scope');box=data.accounts[0].id;
   // Проверяем перенос реальным обработчиком drop и сохранение UID после очистки.
   const target=data.folders[0],source={...m,id:uuid(),folder:'inbox',remote:uuid(),read:false};
   data.messages.push(source);switchFolder('inbox');
   // Команда меню не должна открывать письмо или сбрасывать признак непрочитанного.
   const mailRow=()=>body.querySelector('[data-msg="'+source.id+'"]');
   const count=()=>left.querySelector('[data-box="'+source.box+'"]').textContent;
   if(!count().endsWith('(1)')||left.querySelector('[data-folder=contacts]'))throw Error('mail sidebar');
   mailRow().dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
   if(!body.querySelector('.letterMenu [data-act=markRead]'))throw Error('letter menu');
   body.querySelector('.letterMenu [data-act=archive]').click();
   async function settled(){
    await Promise.resolve();
    for(let i=0;i<150&&busy;i++)await new Promise(ok=>setTimeout(ok,20));
   }
   await settled();
   if(source.read||source.folder!=='archive'||!count().endsWith('(0)'))throw Error('menu archive');
   box='';switchFolder('archive');
   async function dropInto(key){
    const dataTransfer=new DataTransfer();
    body.ondragstart({target:mailRow(),dataTransfer});
    left.ondrop({target:left.querySelector('[data-drop="'+key+'"]'),dataTransfer,preventDefault(){}});
    await settled();
   }
   await dropInto('trash');
   if(source.folder!=='trash'||source.previous!=='archive')throw Error('drop trash');
   switchFolder('trash',source.id);right.querySelector('[data-act=restore]').click();await settled();
   if(source.folder!=='archive')throw Error('restore archive');
   source.folder='inbox';switchFolder('inbox');
   await dropInto('archive');
   if(source.folder!=='archive'||source.box!==data.accounts[0].id)throw Error('drop archive');
   box=source.box;source.folder='inbox';switchFolder('inbox',source.id);
   top.querySelector('[data-act=archive]').click();await settled();
   if(source.folder!=='archive')throw Error('toolbar archive');
   source.folder='inbox';switchFolder('inbox');
   // В общем списке диапазон определяется временем, а не порядком хранения писем.
   const other={id:uuid(),email:'other@example.invalid'};
   const middle={...source,id:uuid(),remote:uuid(),at:source.at+1};
   const first={...middle,id:uuid(),remote:uuid(),at:source.at+2,box:other.id};
   data.accounts.push(other);data.messages.push(first,middle);box='';switchFolder('inbox');
   async function pick(letter,shift=false){
    body.querySelector('[data-msg="'+letter.id+'"]').dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:!shift,shiftKey:shift}));
    await settled();
   }
   // Клавиши проходят через общий обработчик приложения. Фильтр исключает прочитанное письмо.
   async function press(key,ctrlKey=false,el=body){
    const event=new KeyboardEvent('keydown',{key,code:ctrlKey?'KeyA':key,ctrlKey,bubbles:true,cancelable:true});
    el.dispatchEvent(event);await settled();return event.defaultPrevented
   }
   middle.read=true;onlyUnread=true;render();
   if(await press('a',true,$('query'))||await press('Delete',false,$('query')))throw Error('mail search keys');
   await press('ф',true);
   if(picked.size!==2||picked.has(middle.id)||source.read||first.read)throw Error('select visible letters');
   await press('Escape');
   if(picked.size||body.querySelector('.picked'))throw Error('clear mail selection');
   await press('a',true);await press('Delete');
   if(first.folder!=='trash'||source.folder!=='trash'||middle.folder!=='inbox')throw Error('delete visible letters');
   source.folder=first.folder='inbox';middle.read=false;switchFolder('inbox');
   await pick(source);await pick(first,true);
   if(body.querySelectorAll('.mailRow.picked').length!==3||middle.read||source.read)throw Error('shift range');
   await pick(middle);
   if(picked.size!==2||top.querySelector('[data-act=readAll]'))throw Error('ctrl toggle');
   top.querySelector('[data-act=markRead]').click();await settled();
   if(!source.read||!first.read||middle.read||picked.size)throw Error('group read');
   // Проверяем обе панели команд, счётчики двух ящиков и сохранение статуса после записи.
   middle.read=true;
   await pick(first);await pick(source);
   top.querySelector('[data-act=unread]').click();await settled();
   if(source.read||first.read||!middle.read||!count().endsWith('(1)')||picked.size)throw Error('toolbar unread');
   const menuAction=async act=>{
    mailRow().dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    body.querySelector('.letterMenu [data-act='+act+']').click();await settled()
   };
   await menuAction('markRead');
   if(!source.read||first.read)throw Error('single read menu');
   await menuAction('unread');
   if(source.read||!middle.read)throw Error('single unread menu');
   await menuAction('markRead');
   await pick(first);await pick(source);await menuAction('unread');
   const saved=(await invoke('agenda_load',{area:'mail'})).messages;
   if([source,first].some(x=>saved.find(y=>y.id===x.id)?.read!==false)||
      !saved.find(y=>y.id===middle.id)?.read||!left.querySelector('[data-box="'+first.box+'"]').textContent.endsWith('(1)'))throw Error('group unread menu');
   await pick(first);await pick(source);await dropInto('archive');
   if(source.folder!=='archive'||first.folder!=='archive'||middle.folder!=='inbox'||first.box!==other.id)throw Error('group archive drop');
   switchFolder('archive');await pick(first);await pick(source);await dropInto('trash');
   if(![first,source].every(x=>x.previous==='archive'&&x.folder==='trash'))throw Error('group trash drop');
   first.folder=source.folder='inbox';switchFolder('inbox');
   await pick(first);await pick(source);
   mailRow().dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
   body.querySelector('.letterMenu [data-act=archive]').click();await settled();
   if(first.folder!=='archive'||source.folder!=='archive')throw Error('group archive menu');
   switchFolder('archive');await pick(first);await pick(source);
   top.querySelector('[data-act=trash]').click();await settled();
   if(first.folder!=='trash'||source.folder!=='trash'||middle.folder!=='inbox')throw Error('group trash');
   data.accounts.pop();data.messages=data.messages.filter(x=>x!==first&&x!==middle);
   box=source.box;source.read=false;source.folder='inbox';switchFolder('inbox');
   const dragData=new DataTransfer();
   body.ondragstart({target:body.querySelector('[data-msg="'+source.id+'"]'),dataTransfer:dragData});
   left.ondrop({target:left.querySelector('.customFolder[data-drop]'),dataTransfer:dragData,preventDefault(){}});
   for(let i=0;i<100&&(busy||source.folder==='inbox');i++)await new Promise(ok=>setTimeout(ok,20));
   if(source.folder!==target.id)throw Error('mail drop');
   source.folder='inbox';source.read=false;switchFolder('inbox');
   top.querySelector('[data-act=readAll]').click();
   await Promise.resolve();
   for(let i=0;i<150&&busy;i++)await new Promise(ok=>setTimeout(ok,20));
   if(!source.read)throw Error('read inbox');
   const targetTask=tasks[0].id;
   source.task=targetTask;
   if(!objects.related(targetTask).has(source.id))throw Error('mail to task link');
   // Вкладка показывает уже связанную почту, а кандидатов — только по тексту.
   const linksHost=document.createElement('div');
   objects.panel(linksHost,targetTask);
   linksHost.querySelector('[data-links]').click();
   if(!linksHost.querySelector('[data-jump="'+source.id+'"]')||linksHost.querySelector('[data-bind]'))throw Error('linked mail');
   delete source.task;await objects.change(source.id,targetTask,false);
   if(!objects.related(targetTask).has(source.id)||!objects.related(source.id).has(targetTask))throw Error('link directions');
   await objects.change(source.id,targetTask,true);
   if(objects.related(source.id).has(targetTask))throw Error('unlink');
   linksHost.querySelector('[data-links]').click();
   const kind=linksHost.querySelector('select'),search=linksHost.querySelector('input'),results=linksHost.querySelector('.linkOptions');
   kind.value='mail';kind.onchange();
   if(!results.hidden||results.childNodes.length)throw Error('empty link filter');
   search.value=source.subject.toUpperCase();search.oninput();
   if(results.hidden||!results.querySelector('[data-bind="'+source.id+'"]'))throw Error('link search');
   kind.value='task';kind.onchange();
   if(results.querySelector('[data-bind="'+source.id+'"]'))throw Error('link kind');
   search.value='   ';search.oninput();
   if(!results.hidden||results.childNodes.length)throw Error('clear link search');
   rule(null,source);
   const fieldsRule=$('agendaDialog').firstChild.elements;
   fieldsRule.subject.value='';fieldsRule.useSubject.checked=true;fieldsRule.task.checked=false;
   fieldsRule.destination.value=target.id;fieldsRule.existing.checked=true;
   fieldsRule.from.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,cancelable:true,bubbles:true}));
   for(let i=0;i<150&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
   if($('agendaDialog').open||source.folder!==target.id||data.rules.at(-1).useSubject||m.folder!=='draft')throw Error('apply inbox rule');
   source.folder='inbox';source.read=false;switchFolder('inbox');
   rule(data.rules.at(-1));
   const revised=$('agendaDialog').firstChild;
   revised.elements.markRead.checked=true;revised.elements.destination.value='archive';
   revised.elements.existing.checked=true;revised.requestSubmit();
   for(let i=0;i<150&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
   if(!source.read||source.folder!=='archive')throw Error('archive read rule');
   // Проверяем команды ИИ на тестовом ящике, без подключения к SMTP.
   const aiArgs={box:source.box,account:owner(source).email,id:source.id,original:{subject:source.subject,from:source.from,folder:'Архив'}};
   const approveTest=(tool,args)=>approvedMail({tool,args,category:cats[0].id});
   source.read=false;
   await approveTest('mail_mark_read',aiArgs);
   // Проверяем всю группу, включая письмо за пределами первой страницы поиска.
   const bulk=Array.from({length:24},()=>({...source,id:uuid(),read:false,folder:'inbox'}));
   data.messages.push(...bulk);
   const groupArgs={box:source.box,account:aiArgs.account,batch:bulk.map(x=>({id:x.id,from:x.from,subject:x.subject,folder:'Входящие',read:false}))};
   bulk.at(-1).read=true;
   let refused=false;
   try{await approveTest('mail_mark_found_read',groupArgs)}catch{refused=true}
   if(!refused||bulk[0].read)throw Error('AI stale batch');
   bulk.at(-1).read=false;
   await approveTest('mail_mark_found_read',groupArgs);
   groupArgs.batch.forEach(x=>x.read=true);
   await approveTest('mail_move_found',{...groupArgs,destination:target.id,folder:target.name});
   const savedBatch=await invoke('agenda_load',{area:'mail'});
   if(source.folder!=='archive'||!bulk.every(x=>savedBatch.messages.some(y=>y.id===x.id&&y.read&&y.folder===target.id)))throw Error('AI batch save');
   data.messages=data.messages.filter(x=>!bulk.includes(x));
   const extraArgs={box:source.box,account:aiArgs.account,targets:[{...aiArgs.original,id:source.id,folder:'archive'}]};
   await approveTest('mail_set_flag',{...extraArgs,flag:true});
   if(!source.flag)throw Error('AI flag');
   await approveTest('mail_undo',{...extraArgs,targets:[]});
   if(source.flag)throw Error('AI undo');
   await approveTest('mail_create_template',{box:source.box,account:aiArgs.account,targets:[],name:uuid(),subject:'Тема',text:'Текст'});
   const activeRule={id:uuid(),box:source.box,from:source.from,subject:'',markRead:true,task:false};
   data.rules.push(activeRule);
   await approveTest('mail_disable_rule',{box:source.box,account:aiArgs.account,targets:[],prior:{...activeRule},ruleId:activeRule.id});
   if(activeRule.enabled!==false)throw Error('AI rule disabled');
   const linked=await approveTest('mail_task',{...aiArgs,title:'Задача из письма',text:'Проверить ответ'});
   if(!source.read||source.task!==linked.item.id)throw Error('AI mail task');
   const reply=await approveTest('mail_reply',{...aiArgs,to:source.from,subject:'Re: Тема',text:'Ответ'});
   const fresh=await approveTest('mail_compose',{box:source.box,account:aiArgs.account,to:source.from,subject:'Тема',text:'Новое'});
   if(reply.item.parent!==source.mid||fresh.item.parent||fresh.item.folder!=='draft'||reply.item.folder!=='draft')throw Error('AI drafts');
   await approveTest('mail_edit_draft',{box:source.box,account:aiArgs.account,targets:[{...fresh.item}],text:'Правка'});
   if(fresh.item.body!=='Правка')throw Error('AI draft update');
   await approveTest('mail_rule',{box:source.box,account:aiArgs.account,from:source.from,markRead:true});
   await approveTest('mail_move',{...aiArgs,destination:target.id,folder:target.name});
   const savedMail=await invoke('agenda_load',{area:'mail'});
   if(!savedMail.rules.at(-1).markRead||!savedMail.messages.some(x=>x.id===source.id&&x.folder===target.id&&x.task===source.task))throw Error('AI mail save');
   data.messages=data.messages.filter(x=>x!==fresh.item&&x!==reply.item);
   source.folder='trash';switchFolder('trash');clearTrash();
   $('agendaDialog').querySelector('form').requestSubmit();
   for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
   if(data.messages.includes(source)||!data.removed.some(x=>x.remote===source.remote))throw Error('mail clear');
   data.folders=[];data.rules=[];await commit();
   settings();const fields=$('agendaDialog').querySelector('form').elements;
   fields.protocol.value='POP3';fields.protocol.onchange();if(+fields.port.value!==995)throw Error('POP3 port');
   $('agendaDialog').close();
  }};
}
