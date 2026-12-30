'use strict';
// Один справочник контактов для поручений, встреч, почты и переписки.
// В маршрутах храним постоянный ключ канала, поэтому переименование не разрывает связи.
function desktopWorkspace(){
 const hub=$('hubView'),left=$('hubLeft'),body=$('hubBody'),right=$('hubRight'),layout=panelLayout(hub,left,$('hubFold'));
 const pages={tasks:'Задачи',calendar:'Календарь',mail:'Почта',talk:'Коммуникации',internal:'Сервер PIM',data:'Данные',categories:'Категории',ai:'Настройки ИИ',tools:'Инструменты ИИ',mcp:'MCP · 1С',profile:'Профиль',updates:'Обновления'};
 const prefs={first:8,last:19,lines:3,signature:'',period:5,channels:['E-Mail','Telegram','Bitrix','MAX','Телефон'].map((name,i)=>({name,id:['email','telegram','bitrix','max','phone'][i],method:i?'queue':'email'}))};
 let section='',page='tasks',talk={messages:[]},who='',channel='',filter='',search='',readOnly=false;
 const run=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(e=>status(String(e),true));
 const chats=internalMessenger(left,body,right,run,renderTalk,prefs,()=>save());
 const save=()=>agendaSave('preferences',prefs);
 const agendaSave=(area,data)=>invoke('agenda_save',{area,data});
 const routes=p=>prefs.channels.filter(c=>p?.routes?.[c.id]);
 const byId=id=>people.find(p=>p.id===id);
 const options=(xs,value)=>xs.map(c=>`<option value="${c.id}" ${value===c.id?'selected':''}>${esc(c.name)}</option>`).join('');
 const checkList=(name,ids=[])=>people.map(p=>`<label class="personCheck"><input type="checkbox" name="${name}" value="${p.id}" ${ids.includes(p.id)?'checked':''}>${esc(p.name)}</label>`).join('');
 function folders(root,chosen,collapsed,onSelect){
  const node=c=>{
   const children=siblings(c.id);
   const closed=collapsed.has(c.id);
   return `<div class="folderRow ${!c.parent?'rootCat':''} ${chosen===c.id?'active':''}">${children.length?`<button class="twisty" data-toggle="${c.id}">${closed?'›':'⌄'}</button>`:'<i></i>'}<button data-dir="${c.id}"><b>${esc(c.name)}</b></button>${onSelect?'':`<button class="catEdit" data-editcat="${c.id}" title="Изменить">✎</button>`}</div>`+(closed?'':children.map(x=>node(tree.find(t=>t.id===x.id))).join(''));
  };
  root.innerHTML=tree.filter(c=>!c.parent).map(node).join('');
  root.querySelectorAll('.folderRow').forEach(row=>row.style.paddingLeft=14*tree.find(c=>c.id===row.querySelector('[data-dir]').dataset.dir).depth+'px');
  root.onclick=run(async e=>{
   const d=e.target.closest('button')?.dataset;if(!d||!await flush())return;
   if(d.toggle){if(collapsed.has(d.toggle))collapsed.delete(d.toggle);else collapsed.add(d.toggle);if(onSelect&&collapsed.has(d.toggle)&&inside(chosen,d.toggle))return onSelect(d.toggle);if(onSelect)return onSelect(chosen);return folders(root,chosen,collapsed,onSelect)}
   if(d.editcat)return editCat(d.editcat,root);
   if(onSelect)return onSelect(d.dir);
   $('categoryFilter').value=d.dir===chosen?'':d.dir;localFilter='';list();
  });
 }
 const folded=new Set();
 function taskTree(){folders($('taskTree'),$('categoryFilter').value,folded)}
 // На боковой панели меняется только название. Узел сохраняет своего родителя,
 // а полная форма со сменой родителя и удалением доступна в настройках.
 function renameInTree(root,c){
  const button=root.querySelector('[data-dir="'+c.id+'"]');if(!button)return;
  const input=document.createElement('input');input.className='renameCat';input.maxLength=80;
  input.value=c.name;input.title='Ctrl+Enter — сохранить, Esc — отменить';input.setAttribute('aria-label','Название категории');
  let done=false;
  async function commit(cancel){
   if(done)return;done=true;
   const name=input.value.trim();
   if(cancel||name===c.name||!name){input.replaceWith(button);return}
   input.readOnly=true;
   try{
    cats=await invoke('category',{id:c.id,name,parent:c.parent,remove:false});
    tree=ordered();redrawFilters();list();await notes.refresh();status('Категория переименована')
   }catch(err){
    status(String(err),true);input.readOnly=false;done=false;
    if(input.isConnected){input.focus();input.select()}
   }
  }
  input.onkeydown=e=>{
   if(e.isComposing||!['Enter','Escape'].includes(e.key))return;
   e.preventDefault();e.stopPropagation();commit(e.key==='Escape')
  };
  input.onblur=()=>commit(false);
  button.replaceWith(input);input.focus();input.select()
 }
 async function categories(id,create=false){
  await open('settings');if(section!=='settings')return;
  if(id){chosenCat=id;closedCats.clear()}
  settings('categories');
  if(create)$('setCat').click()
 }
 async function deleteBranch(c){
  if(readOnly||notes.busy()||agenda.mail.polling()||!await agenda.finish()||!await flush()||!await notes.finish())throw Error('Дождитесь завершения текущей операции');
  readOnly=true;
  try{
   let error;
   try{await invoke('remove_branch',{id:c.id})}catch(err){error=err}
   // Считываем также уже сохранённые изменения после возможного сбоя диска.
   // Старый кэш событий и почты не должен вернуть ссылки на удалённую ветку.
   const profile=await invoke('load');
   tasks=profile.tasks;people=profile.people;selected=tasks.find(t=>t.id===selected?.id);
   cats=profile.categories;tree=ordered();redrawFilters();list();
   agenda.calendar.replaceEvents(await invoke('agenda_load',{area:'calendar'})||[]);
   agenda.mail.replaceRules((await invoke('agenda_load',{area:'mail'}))?.rules||[]);
   await notes.reload(profile);settings('categories');
   if(error)throw Error(String(error)+' Проверьте обновлённый список.');
   status('Ветка удалена. Материалы сохранены в основной категории.')
  }finally{readOnly=false}
 }
 // Слева доступно только переименование. В настройках выбор строки
 // меняет адресата всех команд, но сам по себе ничего не редактирует.
 async function editCat(id,root){
  if(!await flush()||!await notes.finish())return;
  const c=cats.find(x=>x.id===id);
  if(c)renameInTree(root||$('noteTree'),c)
 }
 let chosenCat='';
 const closedCats=new Set();
 function categoryPanel(){
  if(!cats.some(c=>c.id===chosenCat))chosenCat=cats[0].id;
  body.innerHTML=`<div class="buttons" id="catTools">
   <button id="setCat" class="primary">＋ Категория</button><button id="childCat">Добавить подкатегорию</button>
   <button id="editCat">Редактировать</button><button id="moveCat">Переместить</button><button id="deleteCat">Удалить</button>
   </div><label>Сортировка<select id="categoryMode"><option value="alpha">По алфавиту</option><option value="manual">Вручную · перетащите внутри одной папки</option></select></label><div id="settingCats"></div>`;
  right.innerHTML+='<p>Выберите строку в дереве, затем команду сверху. «＋ Категория» создаёт папку верхнего уровня. Доступно до пяти уровней вложенности.</p><div id="catSummary"></div>';
  const selected=()=>tree.find(c=>c.id===chosenCat);
  function show(){
   const c=selected(),system=c.id===cats[0].id;
   $('moveCat').disabled=$('deleteCat').disabled=system;
   $('childCat').disabled=c.depth>=4;
   $('catSummary').innerHTML=`<div class="cap">Выбрано</div><h3>${esc(c.name)}</h3><p>Уровень · ${c.depth+1}<br>Подкатегорий · ${tree.filter(x=>x.parent===c.id).length}</p>${system?'<p>Основную категорию нельзя переместить или удалить.</p>':''}`;
   folders($('settingCats'),chosenCat,closedCats,id=>{chosenCat=id;show()});categorySorting(show)
  }
  async function saveCategory(id,name,parent){
   cats=await invoke('category',{id,name:name.trim(),parent,remove:false});
   tree=ordered();redrawFilters();list();await notes.refresh();
   chosenCat=id||cats.find(x=>x.name===name.trim()&&x.parent===parent).id;
   for(let p=parent;p;p=cats.find(x=>x.id===p)?.parent)closedCats.delete(p);
   show();$('settingCats').querySelector('.active')?.scrollIntoView({block:'nearest'});
   status('Категория сохранена')
  }
  function change(c,parent){
   const form=agenda.modal(c?'Редактировать категорию':parent?'Добавить подкатегорию':'Новая категория',
    `<p>${parent?'Родитель · '+esc(catName(parent)):'Верхний уровень'}</p><label>Название<input name="name" required maxlength="80" value="${esc(c?.name||'')}"></label>`,
    v=>saveCategory(c?.id||null,v.name,parent));
   form.elements.namedItem('name').select()
  }
  $('setCat').onclick=()=>change(null,null);
  $('childCat').onclick=()=>change(null,chosenCat);
  $('editCat').onclick=()=>change(selected(),selected().parent);
  $('moveCat').onclick=()=>{
   const c=selected(),height=Math.max(...tree.filter(x=>inside(x.id,c.id)).map(x=>x.depth-c.depth));
   const form=agenda.modal('Переместить категорию',`<p>Выберите новое расположение для «${esc(c.name)}» и её подкатегорий.</p><div id="moveTree"></div>`,
    v=>saveCategory(c.id,c.name,v.parent||null),'Переместить');
   // Нельзя создавать цикл или превышать глубину с учётом всей ветки.
   const rows=[{id:'',depth:-1,name:'Верхний уровень'},...tree];
   $('moveTree').innerHTML=rows.map(x=>{
    const blocked=x.id&&(inside(x.id,c.id)||x.depth+height+2>5);
    return `<label class="moveChoice"><input name="parent" type="radio" value="${x.id}" ${(c.parent||'')===x.id?'checked':''} ${blocked?'disabled':''}><span>${esc(x.name)}</span></label>`
   }).join('');
   for(const [i,row] of Array.from($('moveTree').children).entries())row.style.paddingLeft=8+(rows[i].depth+1)*16+'px';
   const current=form.querySelector(':checked'),ok=form.querySelector('button.primary');
   ok.disabled=true;
   form.onchange=()=>ok.disabled=!form.querySelector(':checked')||form.querySelector(':checked')===current;
   current?.scrollIntoView({block:'nearest'})
  };
  $('deleteCat').onclick=()=>{
   const c=selected(),below=tree.filter(x=>x.id!==c.id&&inside(x.id,c.id));
   agenda.modal('Удалить ветку категорий?',`<strong>${esc(c.name)}</strong><p>Вложенных категорий · ${below.length}</p>
   <p>Все категории этой ветки будут удалены. Записи, задачи, файлы и связи перейдут в «${esc(cats[0].name)}». Удалённые материалы останутся в корзине.</p>
   <p>Файлы переместятся на диске. При совпадении имён PIM присвоит файлу уникальное имя.</p>`,()=>deleteBranch(c),'Удалить ветку')
  };
  show()
 }
 // Диалог доступен из нескольких разделов. Ранее назначенные задачи сохраняют UUID.
 async function contact(id,seed={},done){
  if(!await flush()||!await agenda.finish())return;
  const p=byId(id)||seed;
  // При редактировании без сети или на другом сервере сохраняем прежний адрес.
  const directory=chats.directory(),old=p.routes?.pimLogin,server=p.routes?.pimServer;
  const users=directory?(id===people[0].id?[directory.user]:directory.users):[];
  const current=directory?.server===server&&users.includes(old);
  const binding=`<label>Аккаунт PIM · ${esc(directory?.server||'войдите в Настройки → Сервер PIM')}
   <select name="pimChoice"><option value="">Без привязки</option>
   ${old&&!current?`<option value="@keep" selected>${esc(old)} · ${esc(server)} (сохранить)</option>`:''}
   ${users.map(u=>`<option value="${esc(u)}" ${current&&old===u?'selected':''}>${esc(u)}</option>`).join('')}</select></label>`;
  agenda.modal(id?'Изменить контакт':'Добавить контакт',`<label>Имя<input name="title" value="${esc(p.name||'')}" required maxlength="80" ${id===people[0].id?'readonly':''}></label><label>Категория<select name="cat">${catOptions(p.cat||cats[0].id)}</select></label>${binding}<label>Описание<textarea name="description" rows="3">${esc(p.description||'')}</textarea></label>${prefs.channels.map(c=>`<label>${esc(c.name)}<input name="${c.id}" value="${esc(p.routes?.[c.id]||'')}" type="${c.id==='email'?'email':'text'}"></label>`).join('')}<label>Предпочтительный канал<select name="preferred"><option value="">Первый доступный</option>${options(prefs.channels,p.routes?.preferred)}</select></label>`,async v=>{
   const {title,description,cat,pimChoice,...routes}=v;
   if(pimChoice==='@keep'){
    routes.pimLogin=old;routes.pimServer=server;
    if(p.routes.pimId)routes.pimId=p.routes.pimId
   }else if(pimChoice){
    const live=chats.directory();
    if(!live||live.server!==directory.server||live.user!==directory.user||!(id===people[0].id?[live.user]:live.users).includes(pimChoice))throw Error('Список пользователей изменился. Откройте контакт заново.');
    routes.pimLogin=pimChoice;routes.pimServer=live.server
    if(live.accounts?.[pimChoice])routes.pimId=live.accounts[pimChoice]
   }
   if(routes.preferred&&!routes[routes.preferred]?.trim())throw Error('Заполните адрес предпочтительного канала');
   people=await invoke('person',{id:id||null,name:title.trim(),remove:false,description,cat,routes});
   who=people.find(p=>p.name===title.trim()).id;channel='';redrawFilters();list();
   if(section==='talk')renderTalk();if(done)done();
  });
 }
 function removeContact(id,done){
  if(!id||id===people[0].id)return;
  agenda.modal('Удалить контакт?',esc(personName(id)),async()=>{
   people=await invoke('person',{id,name:'',remove:true});who='';redrawFilters();list();if(section==='talk')renderTalk();if(done)done()
  },'Удалить');
 }
 const transport=messageChannels(prefs,()=>talk,save,()=>{if(section==='talk')refreshMessages()},contact);
 function settings(key){
  assistant.detach();page=key;body.innerHTML='';right.innerHTML='';body.onclick=right.onclick=null;
  left.innerHTML='<h2>Настройки</h2>'+Object.entries(pages).map(([k,label])=>`<button data-page="${k}" class="${k===key?'active':''} ${['tools','mcp'].includes(k)?'nested':''}">${k==='ai'?'⌄ ':''}${label}</button>`).join('');
  left.onclick=e=>{const b=e.target.closest('[data-page]');if(!b)return;
   if(b.dataset.page==='ai'&&page==='ai'){const sub=left.querySelector('.nested');const hidden=!sub.hidden;left.querySelectorAll('.nested').forEach(n=>n.hidden=hidden);b.textContent=(sub.hidden?'› ':'⌄ ')+pages.ai;return}
   settings(b.dataset.page)
  };
  $('hubTitle').textContent=pages[key];
  right.innerHTML='<div class="cap">Настройки</div><h2>'+pages[key]+'</h2>';
  if(key==='internal')return chats.settings();
  if(key==='updates'){updates.mount(body,right);return}
  if(key==='mcp')return run(mcpSettings)(body,right,()=>settings('mcp'));
  if(key==='ai'||key==='tools'){
   right.innerHTML+='<p>Профили моделей и правила помощника сохраняются на этом компьютере. Ключи находятся в диспетчере учётных данных Windows.</p>';
   return run(assistant.configure)(key,body);
  }
  if(key==='tasks'||key==='data'){
   const data=key==='data';
   body.innerHTML=`<button class="outline" id="setOption">${data?'Хранение файлов':'Настроить столбцы таблицы'}</button>`;
   $('setOption').onclick=()=>$(data?'storageSettings':'configure').click();
  }
  if(key==='profile')return run(profileSettings)(body,right);
  if(key==='data')records.manager(body.appendChild(document.createElement('div')));
  if(key==='categories')categoryPanel();
  if(key==='calendar'||key==='mail'){
   const calendar=key==='calendar';
   body.innerHTML=`<form id="timing">${calendar?`<label>Начало дня, час<input name="first" type="number" required min="0" max="23" value="${prefs.first}"></label><label>Конец дня, час<input name="last" type="number" required min="1" max="24" value="${prefs.last}"></label>`:`<label>Периодичность получения почты, минут<input name="period" type="number" required min="0" max="1440" value="${prefs.period}"></label><label>Отображение письма в списке<select name="lines"><option value="2" ${prefs.lines===2?'selected':''}>В две строки</option><option value="3" ${prefs.lines===3?'selected':''}>В три строки</option></select></label><label>Подпись<textarea name="signature" rows="5">${esc(prefs.signature)}</textarea></label>`}<button class="primary">Сохранить</button></form>`;
   right.innerHTML+=calendar?'<p>В режимах «День» и «Неделя» видны часы до указанного конца дня. Например, при 8–19 последняя строка начинается в 18 часов.</p>':'<p>0 отключает автоматическую проверку. Период действует для всех подключённых ящиков.</p><button id="toMail">Перейти в почту →</button>';
   if(!calendar)$('toMail').onclick=()=>agenda.open('mail');
   $('timing').onsubmit=e=>{e.preventDefault();run(async()=>{
    const v=Object.fromEntries(new FormData(e.target));if(calendar&&+v.first>=+v.last)throw Error('Конец дня должен быть позже начала');
    for(const [k,n] of Object.entries(v))prefs[k]=k==='signature'?n:+n;
    await save();agenda.mail.schedule();status('Настройки сохранены')
   })()};
  }
  if(key==='talk'){
   transport.mount(body,right,()=>settings('talk'),async id=>{
    if(people.some(p=>p.routes?.[id])||talk.messages.some(m=>m.channel===id)||talk.unmatched?.some(m=>m.channel===id))throw Error('Канал используется');
    prefs.channels=prefs.channels.filter(c=>c.id!==id);await save();settings(key)
   })
  }
 }
 function thread(p){
  const addresses=prefs.channels.filter(c=>c.method==='email').map(c=>p.routes[c.id]?.toLowerCase()).filter(Boolean);
  return [...talk.messages.filter(m=>m.contact===p.id),...agenda.mail.correspondence(addresses)].sort((a,b)=>a.at-b.at)
 }
 function renderTalk(){
  left.innerHTML=`<input id="findContact" type="search" placeholder="Поиск контактов" value="${esc(search)}"><div class="buttons"><button data-person="new">＋ Добавить</button><button data-sync title="Получить сообщения">↻</button><button data-person="edit">Изменить</button><button data-person="remove">Удалить</button></div><select id="channelFilter"><option value="">Все каналы</option>${options(prefs.channels,filter)}</select><div id="roster"></div>`;
  if(chats.active()){
   left.insertAdjacentHTML('afterbegin','<button id="openInternal">Чаты PIM →</button>');
   $('openInternal').onclick=()=>chats.show()
  }
  $('channelFilter').onchange=e=>{filter=e.target.value;roster()};
  $('findContact').oninput=e=>{search=e.target.value;roster()};
  left.onclick=run(async e=>{
   const d=e.target.closest('button')?.dataset;if(!d)return;
   if('sync'in d)return transport.sync(true);
   if(d.person==='new')return contact();
   if(!who)return;
   if(d.person==='edit')return contact(who);
   if(d.person==='remove')return removeContact(who);
   if(d.who){who=d.who;channel='';
    if(talk.messages.some(m=>m.unread&&m.contact===who)){
     for(const m of talk.messages)if(m.contact===who)m.unread=false;
     await agenda.save('talk',talk)
    }
    await agenda.mail.mark(thread(byId(who)));roster()}
  });
  roster()
 }
 const drafts=new Map();
 function roster(){
  const rows=people.filter(p=>(!filter||p.routes[filter])&&[p.name,p.description,catName(p.cat),...Object.values(p.routes)].join(' ').toLowerCase().includes(search.toLowerCase()));
  if(!rows.some(p=>p.id===who))who=rows.find(p=>p!==people[0])?.id||rows[0]?.id||'';
  $('roster').innerHTML=rows.map(p=>{const n=thread(p).filter(m=>m.unread).length;return `<button data-who="${p.id}" class="${who===p.id?'active':''} ${n?'unread':''}">${esc(p.name)}<span>${n||''}</span></button>`}).join('');
  body.onclick=right.onclick=null;
  const p=byId(who);$('hubTitle').textContent=p?.name||'Сообщения';
  if(!p){body.innerHTML='<p>Нет подходящих контактов</p>';right.innerHTML='';return}
  channel=filter||routes(p).find(c=>c.id===channel)?.id||routes(p).find(c=>c.id===p.routes.preferred)?.id||routes(p)[0]?.id||'';
  const draft=drafts.get(who)||{text:'',parts:[]};drafts.set(who,draft);
  right.innerHTML=`<div class="cap">Контакт</div><h2>${esc(p.name)}</h2><small>${esc(catName(p.cat))}</small><p class="letterText">${esc(p.description||'')}</p>${routes(p).map(c=>`<p>${esc(c.name)}<br><b>${esc(p.routes[c.id])}</b></p>`).join('')||'Добавьте способ связи в карточку контакта.'}<button id="editPeer">Изменить контакт</button>`;
  objects.panel(right,p.id);
  $('editPeer').onclick=run(()=>contact(p.id));
  const history=thread(p);
  body.innerHTML=`<div id="messages">${history.map((m,i)=>`<article class="${m.incoming?'incoming':'outgoing'} ${m.unread?'unread':''}"><small>${stamp(m.at)} · ${esc(m.label||prefs.channels.find(c=>c.id===m.channel)?.name||'')} ${m.unread?'· Не прочитано':''}</small><div>${esc(m.body)}</div>${m.parts.map((f,j)=>`<button data-file="${i},${j}">↓ ${esc(f.name)}</button>`).join('')}${m.mail?`<button data-open="${m.mail}">Открыть письмо →</button>`:''}${m.queued?(m.notice?'<small>Оповещение в очереди · не отправлено</small>':'<small>В очереди · адаптер не подключён</small>'):''}</article>`).join('')||'<p class="sub">Начните переписку с контактом</p>'}</div>
  <div class="buttons"><select id="route">${options(routes(p),channel)}</select><select id="fromBox" aria-label="Ящик отправителя">${agenda.mail.boxOptions()}</select></div>
  <textarea rows="3" id="talkText" placeholder="Сообщение">${esc(draft.text)}</textarea>
  <div class="buttons" id="attachList">${draft.parts.map((f,i)=>`<button data-detach="${i}">× ${esc(f.name)}</button>`).join('')}</div>
  <div class="buttons"><input id="talkFiles" type="file" multiple hidden><button id="attachTalk">＋ Файл</button><button class="primary" id="sendTalk" ${channel?'':'disabled'}>Отправить</button></div>`;
  $('messages').scrollTop=$('messages').scrollHeight;
  const from=$('fromBox');
  if(Array.from(from.options).some(o=>o.value===draft.sender))from.value=draft.sender;
  from.onchange=()=>draft.sender=from.value;
  const sync=()=>$('fromBox').hidden=prefs.channels.find(c=>c.id===channel)?.method!=='email';
  $('route').onchange=e=>{channel=e.target.value;sync()};sync();
  dictation.attach($('talkText'),$('sendTalk'));
  $('talkText').oninput=e=>draft.text=e.target.value;
  $('attachTalk').onclick=()=>$('talkFiles').click();
  $('talkFiles').onchange=run(async e=>{
   for(const f of e.target.files){
    if(f.size+draft.parts.reduce((n,x)=>n+x.size,0)>25*1024*1024)throw Error('Вложения до 25 МБ');
    const id=await invoke('mail_part',new Uint8Array(await f.arrayBuffer()));draft.parts.push({id,name:f.name,size:f.size});
   }
   if(section==='talk')roster()
  });
  body.onclick=run(async e=>{
   const d=e.target.closest('button')?.dataset;if(!d)return;
   if(d.file){const [i,j]=d.file.split(',');return agenda.mail.download(history[i].parts[j])}
   if(d.open)return agenda.open('mail',d.open);
   if(d.detach!==undefined){draft.parts.splice(+d.detach,1);roster()}
  });
  $('sendTalk').onclick=run(async()=>{
   if(dictation.busy($('talkText')))return;
   if(readOnly||!channel||!draft.text.trim()&&!draft.parts.length)return;
   const route=prefs.channels.find(c=>c.id===channel);
   const msg={id:crypto.randomUUID(),contact:p.id,channel,address:p.routes[channel],at:Math.floor(Date.now()/1000),body:draft.text,parts:draft.parts,queued:true};
   readOnly=hub.inert=true;
   try{
    // Только явная отправка через настроенный адаптер. Очередь не выдаём за доставку.
    if(route.method==='email'&&testingMode)throw Error('SMTP отключён для самопроверки');
    if(route.method==='email')await agenda.mail.deliver(msg,$('fromBox').value);
    else {
     if(transport.external(route)){
      if(testingMode)throw Error('Сеть отключена в тестовом профиле');
      await transport.send(route,msg)
     }
     talk.messages.push(msg);await agenda.save('talk',talk)
    }
    drafts.delete(p.id);roster();status(route.method==='email'?'Принято сервером SMTP':!msg.queued?'Сообщение принято сервисом':'Сообщение сохранено локально в очереди')
   }finally{readOnly=hub.inert=false}
  })
 }
 async function leave(){
  if(readOnly||!await assistant.finish())return false;
  assistant.hide();hub.hidden=true;section='';$('settings').classList.remove('active');$('talkNav').classList.remove('active');return true
 }
 async function open(key){
  if(!ready||!await flush()||!await notes.finish()||!await leave()||!await agenda.leave())return;
  localFilter='';$('dataView').hidden=$('tasksView').hidden=$('bin').hidden=true;hub.hidden=false;section=key;
  document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b.id===(key==='talk'?'talkNav':'settings')));
  hub.dataset.section=key;layout.use(key);status(key==='talk'?'Переписка':'Настройки PIM');
  if(key==='talk')renderTalk();else settings(page)
 }
 $('settings').onclick=run(()=>open('settings'));$('talkNav').onclick=run(()=>chats.active()?desk.internal():open('talk'));
 $('addCategory').onclick=run(()=>categories('',true));
 async function test(){
  await open('settings');
  chosenCat=cats[0].id;settings('categories');
  if(!$('deleteCat').disabled||!$('moveCat').disabled)throw Error('system category');
  $('editCat').click();
  if($('agendaDialog').firstChild.elements.namedItem('name').value!==cats[0].name)throw Error('selected category');
  $('agendaDialog').close();
  await editCat(cats[0].id,$('taskTree'));
  const nameInput=$('taskTree').querySelector('.renameCat');
  if(!nameInput||$('taskTree').querySelector('.catInline'))throw Error('rename in place');
  nameInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
  if($('taskTree').querySelector('.renameCat'))throw Error('cancel rename');
  // Проверка полного пути из настроек только на новой ветке тестового профиля.
  const name=crypto.randomUUID();
  cats=await invoke('category',{id:null,name,parent:null,remove:false});
  const parent=cats.find(c=>c.name===name).id;
  cats=await invoke('category',{id:null,name:'Вложенная',parent,remove:false});
  tree=ordered();settings('categories');
  // Проверяем ручной порядок и возврат к нему после сортировки по алфавиту.
  const mode=$('categoryMode');mode.value='manual';mode.onchange();
  const root=$('settingCats'),from=root.querySelector('[data-dir="'+parent+'"]'),to=root.querySelector('[data-dir="'+cats[0].id+'"]');
  const transfer=new DataTransfer();
  for(const [el,type] of [[from,'dragstart'],[to,'dragover'],[to,'drop']])el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer,clientY:0}));
  if(tree[0].id!==parent)throw Error('manual category order');
  mode.value='alpha';mode.onchange();mode.value='manual';mode.onchange();
  if(tree[0].id!==parent)throw Error('restore category order');
  $('settingCats').querySelector('[data-dir="'+parent+'"]').click();
  await new Promise(ok=>setTimeout(ok,20));
  $('moveCat').click();
  if(!$('moveTree').querySelector('[value="'+parent+'"]').disabled||$('moveTree').querySelectorAll('input:disabled').length<2)throw Error('descendant move');
  $('moveTree').querySelector('[value="'+cats[0].id+'"]').click();
  $('agendaDialog').firstChild.requestSubmit();
  for(let i=0;i<150&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
  if(cats.find(c=>c.id===parent).parent!==cats[0].id)throw Error('move tree '+$('agendaError')?.textContent);
  $('deleteCat').click();
  $('agendaDialog').querySelector('form').requestSubmit();
  for(let i=0;i<150&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
  if($('agendaDialog').open||cats.some(c=>c.id===parent||c.parent===parent))throw Error('branch deletion '+$('agendaError')?.textContent);
  settings('calendar');if(!$('timing'))throw Error('settings');
  // В изолированном тестовом профиле удаляем только демонстрационную запись прерванной проверки.
  async function clearDemo(){
   const state=(await invoke('mcp_settings')).settings;
   const item=state.bases.find(b=>b.name==='Демо'&&b.url==='https://example.org/demo/hs/mcp-1c');
   if(item)await invoke('mcp_remove',{choice:{revision:state.revision,id:item.id}})
  }
  await clearDemo();
  settings('mcp');for(let i=0;i<100&&!$('mcpTest');i++)await new Promise(ok=>setTimeout(ok,20));
  // Кнопка появляется до окончания настройки формы. Не запускаем отправку без обработчиков.
  if(!$('mcpTest')?.onclick||!$('mcpForm')?.onsubmit)throw Error('MCP: форма подключения не инициализирована');
  $('mcpForm').elements.external.checked=false;
  $('mcpMode').value='http';$('mcpMode').onchange();
  if(!body.querySelector('[value="execute_query"]'))throw Error('MCP HTTP');
  // Режим записи не включается при выборе команд.
  if($('mcpAccess').value!=='read_only'||body.querySelector('[value="create_record"]'))throw Error('MCP read default');
  $('mcpAccess').value='full';$('mcpAccess').onchange();
  for(const name of ['create_record','update_record','delete_record'])if(!body.querySelector('[value="'+name+'"]'))throw Error('MCP full '+name);
  $('mcpMode').value='both';$('mcpMode').onchange();
  if(!body.querySelector('[value="execute_query"]')||!body.querySelector('[value="list_extensions"]')||$('mcpFolder').hidden||$('mcpHttp').hidden)throw Error('MCP hybrid');
  $('mcpMode').value='offline';$('mcpMode').onchange();
  if(!body.querySelector('[value="search_code"]')||body.querySelector('[value="execute_query"]'))throw Error('MCP dump');
  $('mcpMode').value='reference';$('mcpMode').onchange();
  if(body.querySelector('[value="create_record"]')||body.querySelector('[value="execute_query"]')||!body.querySelector('[value="bsl_syntax_help"]'))throw Error('MCP offline help');
  // Самопроверка в отдельном профиле не обращается к настоящей базе.
  const before=$('mcpForm');before.elements.label.value='Учебная справка';
  before.querySelector('[value="bsl_syntax_help"]').checked=true;
  before.requestSubmit();
  for(let i=0;i<100&&(before.isConnected||!$('mcpTest'));i++)await new Promise(ok=>setTimeout(ok,20));
  if(before.isConnected||$('mcpMode')?.value!=='reference'||!body.querySelector('[value="bsl_syntax_help"]')?.checked)throw Error('MCP save');
  // В тестовом профиле записываем только встроенную справку, без данных рабочей базы.
  await $('mcpLogOpen').onclick();
  if($('mcpDebug').checked||$('mcpBodies').checked||!$('mcpBodies').disabled)throw Error('MCP debug default');
  await $('logErase').onclick();
  $('mcpDebug').checked=true;await $('mcpDebug').onchange();
  $('mcpBodies').checked=true;await $('mcpBodies').onchange();
  if(!$('mcpBodies').checked)throw Error('MCP debug enable '+$('logNotice').textContent);
  await $('mcpTest').onclick();
  await $('logRefresh').onclick();
  if(!$('logList').textContent.includes('СтрДлина')||!$('logList').textContent.includes('StrLen'))throw Error('MCP debug JSON '+$('logNotice').textContent);
  $('logLevel').value='INFO';await $('logLevel').onchange();
  if($('logList').querySelectorAll('details').length!==1)throw Error('MCP debug filter');
  await $('logExport').onclick();
  if(!$('logNotice').textContent.includes('Сохранено записей — 1.'))throw Error('MCP debug export');
  $('mcpDebug').checked=false;await $('mcpDebug').onchange();
  $('logClear').click();await $('logErase').onclick();
  if($('mcpBodies').checked||$('logList').querySelector('details'))throw Error('MCP debug clear');
  $('mcpLogClose').click();
  // Вторая база проверяет выбор в чате без отправки данных и сетевого подключения.
  $('mcpBase').value='';$('mcpBase').onchange();
  const second=$('mcpForm');
  second.elements.external.checked=false;second.elements.external.onchange();
  if(!second.onsubmit)throw Error('MCP: нет обработчика сохранения второй базы');
  second.elements.label.value='Учебный HTTP';second.elements.endpoint.value='https://example.org/hs/mcp-1c';second.elements.endpoint.oninput();
  if(!$('mcpHttpWarning').hidden)throw Error('MCP HTTPS warning');
  second.elements.endpoint.value='http://server-1c:8081/hs/mcp-1c';second.elements.endpoint.oninput();
  if($('mcpHttpWarning').hidden)throw Error('MCP HTTP warning');
  $('mcpAccess').value='full';$('mcpAccess').onchange();
  second.elements.timeout.value=45;second.elements.max_mib.value=24;second.requestSubmit();
  for(let i=0;i<100&&(second.isConnected||!$('mcpTest'));i++)await new Promise(ok=>setTimeout(ok,20));
  if($('mcpAccess').value!=='full'||!body.querySelector('[value="delete_record"]'))throw Error('MCP saved access');
  if(second.isConnected||$('mcpHttpWarning').hidden||$('mcpForm').elements.timeout.value!=='45'||$('mcpForm').elements.max_mib.value!=='24')throw Error('MCP limits');
  await mcpContext();
  const selector=$('aiMcpBase');
  if(selector.options.length!==2||selector.selectedIndex!==1)throw Error('MCP bases');
  const access=$('aiMcp');
  access.value='chat';access.onchange();selector.selectedIndex=0;selector.onchange();
  if(access.value||access.disabled||!$('aiMcpNotice').hidden||mcpSelection())throw Error('MCP consent');
  access.value='once';
  if(!mcpSelection()||!mcpSelection(true)||mcpSelection(true))throw Error('MCP once');
  access.value='chat';access.onchange();
  if($('aiMcpNotice').hidden||mcpSelection(true)?.id!==selector.value||mcpSelection(true)?.id!==selector.value)throw Error('MCP chat');
  resetMcpAccess();
  if(mcpSelection(true))throw Error('MCP reset');
  const removed=$('mcpForm');$('mcpDelete').click();$('mcpRemove').click();
  for(let i=0;i<100&&(removed.isConnected||!$('mcpTest'));i++)await new Promise(ok=>setTimeout(ok,20));
  if(removed.isConnected||$('mcpMode')?.value!=='reference')throw Error('MCP remove');
  // Проверка выбора и записи из тестового списка без обращения к установленным базам.
  const imported=onecRows('[{"name":"Демо","base":"https://example.org","access":"full","credential":"ignore"}]');
  if(!imported[0].full_access||!imported[0].external||imported[0].credential)throw Error('MCP bases JSON');
  const snapshot=(await invoke('mcp_settings')).settings;
  // Если рядом есть отдельный сервер, проверяем навыки без подключения к рабочей базе.
  if((await invoke('mcp_settings')).hasExternal){
   const sample={name:'Учебные навыки',reference:true,external:true};
   const catalog=await invoke('mcp_discover',{settings:sample});
   if(catalog.skills.length!==16||!catalog.tools.some(t=>t.name==='bsl_syntax_help'))throw Error('MCP skills');
   await invoke('mcp_save',{revision:snapshot.revision,settings:sample,password:null,allowed:['bsl_syntax_help']});
   await mcpContext();
   if($('aiSkillBox').hidden||$('aiSkill').options.length!==17||$('aiMcp').disabled)throw Error('MCP skills UI');
   const saved=(await invoke('mcp_settings')).settings;
   await invoke('mcp_remove',{choice:{revision:saved.revision,id:saved.active}});
   snapshot.revision=(await invoke('mcp_settings')).settings.revision;
  }
  const demo={kind:'web',name:'Демо',target:'https://example.org/demo',url:'https://example.org/demo/hs/mcp-1c'};
  await pickOneC(()=>({entries:[demo],platforms:['demo']}),()=>{throw Error('install')},rows=>invoke('mcp_import',{revision:snapshot.revision,rows}));
  const picker=$('oneCPicker');picker.querySelector('article input').click();
  if(!picker.querySelector('[data-install]').disabled)throw Error('MCP web install');
  await picker.querySelector('.primary').onclick();
  if(!(await invoke('mcp_settings')).settings.bases.some(b=>b.url===demo.url))throw Error('MCP import '+picker.querySelector('output').textContent);
  await clearDemo();
  settings('updates');if(!$('checkUpdate')||!$('applyUpdate').hidden)throw Error('update controls');
  settings('ai');for(let i=0;i<50&&!$('providerTabs');i++)await new Promise(ok=>setTimeout(ok,20));
  if(!$('providerTabs')||!body.contains($('aiModal')))throw Error('AI settings tree');
  $('providerTabs').querySelector('[data-preset="LM Studio"]').click();
  if(!$('aiModal').firstChild.elements.url.value.includes('127.0.0.1:1234'))throw Error('LM Studio URL');
  $('providerTabs').querySelector('[data-preset=DeepSeek]').click();
  if($('aiModal').firstChild.elements.model.value!=='deepseek-flash')throw Error('model preset');
  settings('talk');body.querySelector('[data-channel=""]').click();
  const channelForm=$('agendaDialog').querySelector('form');
  for(const method of ['bot','bitrix','native']){
   channelForm.elements.method.value=method;channelForm.elements.method.onchange();
   if(!channelForm.elements[method==='native'?'apiHash':'secret']||!channelForm.elements.enabled.checked)throw Error('channel settings')
  }
  $('agendaDialog').close();
  await open('talk');
  const p=people.at(-1);await contact(p.id);
  // В старом тестовом профиле несколько контактов могут иметь адрес demo.
  // Для проверки дедупликации получатель должен определяться однозначно.
  const peer='demo_'+p.id.replaceAll('-','').slice(0,24);
  const form=$('agendaDialog').querySelector('form');form.elements.telegram.value=peer;form.elements.preferred.value='telegram';form.requestSubmit();
  for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
  if($('route').value!=='telegram'||who!==p.id)throw Error('route');
  $('talkText').value='Проверка очереди';$('talkText').dispatchEvent(new Event('input'));
  await $('sendTalk').onclick();
  if(!talk.messages.at(-1)?.queued||!$('messages').innerText.includes('Проверка очереди'))throw Error('local delivery');
  // Повторная выдача той же записи API не должна создавать вторую копию в профиле.
  const incoming={remote:crypto.randomUUID(),peer,at:1,body:'Тест входящего',incoming:true};
  for(let i=0;i<2;i++)await transport.merge({id:'telegram',method:'bot'},'fixture',{rows:[incoming],offset:10});
  if(talk.messages.filter(m=>m.remoteIds?.includes(incoming.remote)&&m.contact===p.id).length!==1)throw Error('duplicate incoming');
  await notes.switchTo(false)
 }
 // Повторная проверка напоминания не должна создавать дубликаты в очереди.
 async function enqueue(ids=[],methods={},body,key){
  const messages=[];
  for(const id of ids){
   const p=byId(id);if(!p)continue;
   const channel=methods[id]||(p===people[0]?'local':p.routes.preferred||routes(p)[0]?.id);
   if((channel==='local'||channel==='sound')&&p===people[0]&&ids.length&&!key.startsWith('event:')){
    status(body);await invoke('alarm_attention',{sound:channel==='sound'})
   }
   if(!channel||channel==='off'||channel==='local'||channel==='sound'||talk.messages.some(m=>m.notice===key&&m.contact===id))continue;
   messages.push({id:crypto.randomUUID(),contact:id,channel,address:p.routes[channel]||'',at:Math.floor(Date.now()/1000),body,parts:[],queued:true,notice:key})
  }
  if(!messages.length)return;
  talk.messages.push(...messages);
  await agenda.save('talk',talk);if(section==='talk')refreshMessages()
 }
 function refreshMessages(){
  if(chats.visible())return;
  if(!who||!$('talkText'))return roster();
  const field=$('talkText'),focused=document.activeElement===field,start=field.selectionStart,end=field.selectionEnd;
  roster();if(focused&&$('talkText')){$('talkText').focus();$('talkText').setSelectionRange(start,end)}
 }
 return {
  async internal(task){
   if(!chats.active()){page='internal';return open('settings')}
   await open('talk');if(section==='talk')chats.show(task)
  },
  async openMcp(){page='mcp';await open('settings')},
  enqueue,messages:q=>talk.messages.filter(m=>[m.body,...m.parts.map(f=>f.name)].join(' ').toLowerCase().includes(q)),
  async jump(id,message){
   search=filter='';who=id;await open('talk');
   if(section==='talk'&&message){
    const index=thread(byId(id)).indexOf(message);
    const el=$('messages').querySelectorAll('article')[index];
    if(el){el.scrollIntoView({block:'center'});el.style.outline='2px solid #cb8731'}
   }
  },
  directory:chats.directory,autoConnect:chats.auto,transport,categories,test,refreshMessages,prefs,open,leave,editCat,contact,removeContact,checkList,taskTree,active:()=>section,busy:()=>readOnly||transport.busy(),
 async init(){
  Object.assign(prefs,await invoke('agenda_load',{area:'preferences'}));
  talk=await invoke('agenda_load',{area:'talk'})||talk;
 },
 async migrate(contacts){
  for(const old of contacts){
   if(people.some(p=>p.routes.email?.toLowerCase()===old.email.toLowerCase()))continue;
   let name=(old.name||old.email).slice(0,80);
   if(people.some(p=>p.name.toLowerCase()===name.toLowerCase()))name=old.email.slice(0,80);
   const base=name.slice(0,70);let suffix=1;
   while(people.some(p=>p.name.toLowerCase()===name.toLowerCase()))name=base+' '+(++suffix);
   people=await invoke('person',{id:null,name:name.slice(0,80),remove:false,routes:{email:old.email}});
  }
  redrawFilters()
 }};
}
