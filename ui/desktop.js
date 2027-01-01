'use strict';
// Один справочник контактов для поручений, встреч, почты и переписки.
// В маршрутах храним постоянный ключ канала, поэтому переименование не разрывает связи.
function desktopWorkspace(){
 const hub=$('hubView'),left=$('hubLeft'),body=$('hubBody'),right=$('hubRight'),layout=panelLayout(hub,left,$('hubFold'));
 const pages={profile:'Профиль',tasks:'Задачи',calendar:'Календарь',mail:'Почта',talk:'Коммуникации',data:'Данные',categories:'Категории',ai:'Настройки ИИ',tools:'Инструменты ИИ',automation:'Автоматизация ИИ',planning:'Интеллектуальное планирование',itAgent:'ИТ-агент',updates:'Обновления'};
 const prefs={first:8,last:19,lines:3,signature:'',period:5,channels:['E-Mail','Telegram','Bitrix','MAX','Телефон'].map((name,i)=>({name,id:['email','telegram','bitrix','max','phone'][i],method:i?'queue':'email'}))};
 let section='',page='profile',talk={messages:[]},who='',channel='',filter='',search='',readOnly=false;
 const run=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(e=>status(String(e),true));
 const chats=internalMessenger(left,body,right,run,renderTalk,prefs,()=>save(),contacts,internalHeader);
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
  const binding=`<label>Аккаунт PIM · ${esc(directory?.server||'войдите в Настройки → Профиль → Сервер PIM')}
   <select name="pimChoice"><option value="">Без привязки</option>
   ${old&&!current?`<option value="@keep" selected>${esc(old)} · ${esc(server)} (сохранить)</option>`:''}
   ${users.map(u=>`<option value="${esc(u)}" ${current&&old===u?'selected':''}>${esc(directory.displayNames?.get(u)?directory.displayNames.get(u)+' · '+u:u)}</option>`).join('')}</select></label>`;
  const editor=contactEditor(p,prefs,binding);
  const form=agenda.modal(id?'Изменить контакт':'Добавить контакт',`<label>Имя<input name="title" value="${esc(p.name||'')}" required maxlength="80" ${id===people[0].id?'readonly':''}></label><label>Категория<select name="cat">${catOptions(p.cat||cats[0].id)}</select></label>${editor.html}<label>Предпочтительный канал<select name="preferred"><option value="">Первый доступный</option>${options(prefs.channels,p.routes?.preferred)}</select></label>`,async v=>{
   const {title,description,cat,pimChoice,preferred}=v;
   const {fields,routes}=editor.read();routes.preferred=preferred;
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
   people=await invoke('person',{id:id||null,name:title.trim(),remove:false,description,cat,routes,fields});
   who=people.find(p=>p.name===title.trim()).id;channel='';redrawFilters();list();
   if(section==='talk')renderTalk();if(done)done();
  });
  editor.mount(form)
 }
 function removeContact(id,done){
  if(!id||id===people[0].id)return;
  agenda.modal('Удалить контакт?',esc(personName(id)),async()=>{
   await desk.finishDraft();if(!await agenda.finish())throw Error('Сначала сохраните переписку');
   people=await invoke('person',{id,name:'',remove:true});
   delete talk.last?.[id];
   for(const area of ['choices','drafts','assistants'])for(const key of Object.keys(talk[area]||{})){
    try{const ref=JSON.parse(key);if((ref.contact||ref[0])===id)delete talk[area][key]}catch{}
   }
   await agenda.save('talk',talk);who='';redrawFilters();list();if(section==='talk')renderTalk();if(done)done()
  },'Удалить');
 }
 const transport=messageChannels(prefs,()=>talk,save,()=>{if(section==='talk')refreshMessages()},contact);
 function settings(key){
  $('talkActions').replaceChildren();assistant.detach();page=key;body.innerHTML='';right.innerHTML='';body.onclick=right.onclick=null;
  left.innerHTML='<h2>Настройки</h2>'+Object.entries(pages).map(([k,label])=>`<button data-page="${k}" class="${k===key?'active':''} ${['tools','automation','planning'].includes(k)?'nested':''}">${k==='ai'?'⌄ ':''}${label}</button>`).join('');
  left.onclick=e=>{const b=e.target.closest('[data-page]');if(!b)return;
   if(b.dataset.page==='ai'&&page==='ai'){const sub=left.querySelector('.nested');const hidden=!sub.hidden;left.querySelectorAll('.nested').forEach(n=>n.hidden=hidden);b.textContent=(sub.hidden?'› ':'⌄ ')+pages.ai;return}
   settings(b.dataset.page)
  };
  $('hubTitle').textContent=pages[key];
  right.innerHTML='<div class="cap">Настройки</div><h2>'+pages[key]+'</h2>';
  if(key==='itAgent')return itSettings(body,right);
  if(key==='planning')return work.settings(body,save);

  if(key==='updates'){updates.mount(body,right);return}
  if(key==='ai'||key==='tools'||key==='automation'){
   right.innerHTML+='<p>Профили моделей и правила помощника сохраняются на этом компьютере. Ключи находятся в диспетчере учётных данных Windows.</p>';
   return run(assistant.configure)(key,body);
  }
  if(key==='tasks'||key==='data'){
   const data=key==='data';
   body.innerHTML=`<button class="outline" id="setOption">${data?'Хранение файлов':'Настроить столбцы таблицы'}</button>`;
   $('setOption').onclick=()=>$(data?'storageSettings':'configure').click();
  }
  if(key==='profile'){
   // При смене сеанса обновляем только подключение, сохраняя введённые пути профиля.
   body.innerHTML='<h3>Сервер PIM</h3><div id="profileServer"></div><hr><div id="profileTransfer"></div>';
   right.innerHTML='<div id="profilePaths"></div><div id="profilePolling"></div>';
   chats.settings();
   return run(profileSettings)($('profileTransfer'),$('profilePaths'));
  }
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
 // Общий список. Привязанному логину соответствует одна строка контакта.
 const discussion=discussions(()=>talk,run,navigate,topics,ref=>{
  if(!ref.room)return true;
  const s=chats.session();
  return s?.rooms.has(ref.room)&&JSON.stringify(internalRef(s,ref.room))===JSON.stringify(ref)
 });
 const available=p=>prefs.channels.filter(c=>addressesOf(p,c.id,true).length);
 const matchesRoom=(p,s,id)=>p?.routes?.pimServer===new URL(s.address).origin&&p.routes.pimLogin===id&&(!p.routes.pimId||s.accounts?.[id]===p.routes.pimId);
 function peer(s,id){return people.find(p=>matchesRoom(p,s,id))}
 function loginOf(p){
  const s=chats.session(),id=p?.routes?.pimLogin;
  return s?.rooms.has(id)&&matchesRoom(p,s,id)?id:''
 }
 function thread(p){
  const addresses=prefs.channels.filter(c=>c.method==='email').flatMap(c=>addressesOf(p,c.id,true)).map(a=>a.toLowerCase());
  return [...talk.messages.filter(m=>m.contact===p.id),...agenda.mail.correspondence(addresses)].sort((a,b)=>a.at-b.at)
 }
 function internalRef(s,room){
  return {server:new URL(s.address).origin,user:s.accounts?.[s.user]||s.user,room,peer:s.accounts?.[room]||room}
 }
 // Определяем корень цепочки по ссылкам, а не по совпадению тем.
 function mailThreads(rows){
  const ids=new Map(rows.filter(m=>m.mid).map(m=>[m.mid,m]));
  for(const m of rows){
   let a=m;const seen=new Set();
   while(a.parent&&ids.has(a.parent)&&!seen.has(a.parent)){seen.add(a.parent);a=ids.get(a.parent)}
   m.topic=a.parent||a.mid||a.mail
  }
  return rows
 }
 function topics(){
  const result=[],s=chats.session(),seen=new Set();
  function add(t,ref,title,m){
   const key=JSON.stringify(ref);if(!t||seen.has(t.id+key))return;
   seen.add(t.id+key);result.push({task:t.id,key,ref,title,at:m.at,anchor:m.mail||m.id})
  }
  if(s)for(const m of [...s.rows].reverse())if(m.task){
   const room=m.to===s.user?m.from:m.to;
   const t=tasks.find(t=>t.shared?t.shared.id===m.task.id&&t.shared.server===new URL(s.address).origin:t.id===m.task.id);
   if(s.rooms.has(room))add(t,internalRef(s,room),s.rooms.get(room).name+' · PIM',m)
  }
  if(agenda.mail.entries().some(m=>m.task))for(const p of people){
   for(const c of available(p).filter(c=>c.method==='email'))for(const address of addressesOf(p,c.id,true)){
    const all=agenda.mail.correspondence([address.toLowerCase()]);
    for(const box of new Set(all.map(m=>m.box)))for(const m of mailThreads(all.filter(m=>m.box===box)))if(m.task)
     add(tasks.find(t=>t.id===m.task),{contact:p.id,channel:c.id,address,box,topic:m.topic},p.name+' · '+m.subject,m)
   }
  }
  return result
 }
 async function navigate(ref,anchor){
  search=filter='';
  if(ref.room){
   const s=chats.session();
   if(!s?.rooms.has(ref.room)||JSON.stringify(internalRef(s,ref.room))!==JSON.stringify(ref))throw Error('Войдите на исходный сервер PIM под своим логином');
   await open('talk');if(section==='talk')chats.show(null,ref.room)
  }else{
   if(!addressesOf(byId(ref.contact),ref.channel,true).includes(ref.address))throw Error('Адрес недоступен');
   who=ref.contact;channel=ref.channel;remember(ref);await open('talk')
  }
  if(section==='talk')discussion.focus(anchor)
 }
 let delay;
 function storeSoon(){
  clearTimeout(delay);delay=setTimeout(()=>agenda.save('talk',talk).catch(e=>status(String(e),true)),350)
 }
 function remember(ref){
  (talk.last??={})[ref.contact]=ref.channel;
  (talk.choices??={})[JSON.stringify([ref.contact,ref.channel])]=ref;storeSoon()
 }
 function contacts(s,counts=new Map()){
  const term=search.trim().toLowerCase(),inside=chats.visible();
  // Считаем непрочитанные за один проход по почте и сообщениям, независимо от числа контактов.
  const unread=new Map(),mailCounts=new Map();
  for(const m of talk.messages)if(m.unread)unread.set(m.contact,(unread.get(m.contact)||0)+1);
  for(const m of agenda.mail.entries())if(m.remote&&!m.read&&!['trash','draft','outbox'].includes(m.folder)){
   const address=m.from.toLowerCase();mailCounts.set(address,(mailCounts.get(address)||0)+1)
  }
  const rows=people.filter(p=>(!filter||filter==='pim'&&loginOf(p)||addressesOf(p,filter,true).length)&&[p.name,s?.displayNames?.get(loginOf(p)),p.description,catName(p.cat),...Object.values(p.routes),...(p.fields||[]).filter(f=>!f.archived).map(f=>f.value)].join(' ').toLowerCase().includes(term));
  if(!inside&&!rows.some(p=>p.id===who)){who=rows.find(p=>p!==people[0])?.id||rows[0]?.id||'';channel=''}
  // Привязка логина проверена для текущего сервера. Группы статуса не имеют.
  const row=(attr,name,label,n,on,id)=>`<button ${attr} class="peerRow ${on?'active':''} ${n?'unread':''}"><span>${id&&s?.online&&s.present?.has(id)?'<i class="peerOnline" role="img" aria-label="В сети PIM" title="В сети PIM"></i>':''}${esc(name)}${n?' · '+n:''}</span><small>${esc(label)}</small></button>`;
  $('roster').innerHTML=rows.map(p=>{
   const id=loginOf(p),current=inside?!!id&&s.to===id:who===p.id;
   const c=current&&!inside?channel:talk.last?.[p.id]||p.routes.preferred;
   const label=(current&&inside||filter==='pim'||c==='pim'&&id)?'PIM':prefs.channels.find(x=>x.id===c)?.name||available(p)[0]?.name||(id?'PIM':'—');
   return row(`data-who="${p.id}" ${id?`data-pim-peer="${esc(id)}"`:""}`,s?.displayNames?.get(id)||p.name,label,(unread.get(p.id)||0)+(counts.get(id)||0)+prefs.channels.filter(c=>c.method==='email').flatMap(c=>addressesOf(p,c.id,true)).reduce((n,a)=>n+(mailCounts.get(a.toLowerCase())||0),0),current,id)
  }).join('');
  const list=$('internalList');if(!list||!s)return;
  list.innerHTML=(!filter||filter==='pim')?[...s.rooms].filter(([id,g])=>!peer(s,id)&&(g.name.toLowerCase().includes(term)||!id.startsWith('@')&&id.toLowerCase().includes(term))).sort(([a],[b])=>Number(a.startsWith('@'))-Number(b.startsWith('@'))).map(([id,g])=>row(`data-room="${esc(id)}"`,g.name,id.startsWith('@')?'Группа':'PIM',counts.get(id),inside&&s.to===id,id)).join(''):'';
  chats.requests()
 }
 function renderTalk(internal=false){
  const s=chats.session();
  left.innerHTML=`<div class="contactSearch"><input id="findContact" type="search" placeholder="Поиск контактов" value="${esc(search)}"><button data-sync title="Получить сообщения" aria-label="Получить сообщения">↻</button></div><div class="buttons contactActions"><button data-person="new">+ Контакт</button>${s?'<button id="addGroup">+ Группа</button>':''}<button data-person="edit">Изменить</button><button data-person="remove">Удалить</button></div>
  ${s?'<small id="internalState"></small><div id="requests"></div>':''}
  <div class="peerRow cap"><span>Контакт</span><select id="channelFilter" aria-label="Фильтр каналов"><option value="">Все каналы</option>${options(prefs.channels,filter)}<option value="pim" ${filter==='pim'?'selected':''}>PIM</option></select></div><div id="roster"></div><div id="internalList" data-active="${internal?'yes':'no'}"></div>`;
  // Справочник звонков доступен и без открытой переписки.
  const dial=document.createElement('button');
  dial.type='button';dial.id='pimDial';dial.textContent='Звонки';
  dial.onclick=run(async()=>{
   if(chats.session())return chats.dial();
   page='profile';await open('settings')
  });
  if(!s)dial.textContent='Звонки · подключить PIM';
  left.querySelector('.contactSearch').after(dial);
  if(s)$('addGroup').onclick=()=>chats.group();
  $('roster').onclick=e=>{
   const d=e.target.closest('[data-pim-peer]')?.dataset;
   if(d&&(filter==='pim'||!filter&&(!available(byId(d.who)).length||talk.last?.[d.who]==='pim'))){
    e.stopPropagation();chats.select(d.pimPeer)
   }
  };
  $('internalList').onclick=e=>{
   const room=e.target.closest('[data-room]')?.dataset.room;
   if(room){e.stopPropagation();chats.select(room)}
  };
  $('channelFilter').onchange=e=>{filter=e.target.value;contacts(s,chats.counts())};
  $('findContact').oninput=e=>{search=e.target.value;contacts(s,chats.counts())};
  left.onclick=run(async e=>{
   const d=e.target.closest('button')?.dataset;if(!d)return;
   if('sync'in d){chats.sync();return transport.sync(true)}
   if(d.person==='new')return contact();

   if(d.who){
    who=d.who;const p=byId(who);
    channel=filter||talk.last?.[who]||p.routes.preferred||'';
    if(loginOf(p)&&(channel==='pim'||!channel&&!available(p).length))return chats.select(loginOf(p));
    if(filter==='pim')return;
    renderTalk();return
   }
   const id=chats.visible()?peer(s,s.to)?.id:who;
   if(d.person==='edit')return id?contact(id):status('Выберите контакт');
   if(d.person==='remove'&&id)return removeContact(id)
  });
  if(internal){contacts(s,chats.counts());return}
  roster()
 }
 function channels(p,active){
  const buttons=available(p).map(c=>[c.id,c.name]);if(loginOf(p))buttons.unshift(['pim','PIM']);
  return `<div class="buttons channelTabs">${buttons.map(([id,n])=>`<button data-channel-id="${esc(id)}" aria-pressed="${id===active}">${esc(n)}</button>`).join('')}<button id="editPeer">Карточка</button></div>`
 }
 function wireChannels(p){
  $('talkActions').append(body.querySelector('.channelTabs'));
  $('editPeer').onclick=run(()=>contact(p.id));
  for(const b of $('talkActions').querySelectorAll('[data-channel-id]'))b.onclick=()=>{
   who=p.id;channel=b.dataset.channelId;filter='';
   if(channel==='pim')return chats.show(null,loginOf(p));
   renderTalk()
  }
 }
 function internalHeader(s,rows,editor){
  const p=peer(s,s.to);
  if(p){
   $('hubTitle').textContent=p.name;
   if(talk.last?.[p.id]!=='pim'){(talk.last??={})[p.id]='pim';storeSoon()}
   body.insertAdjacentHTML('afterbegin',channels(p,'pim'));wireChannels(p)
  }
  else if(!s.to.startsWith('@')){
   const add=document.createElement('button');add.dataset.createContact='';add.textContent='+ В контакты';
   add.onclick=run(()=>contact(null,{name:s.to,routes:{pimLogin:s.to,pimServer:new URL(s.address).origin,pimId:s.accounts?.[s.to]}}));
   $('talkActions').append(add)
  }
  discussion.mount(internalRef(s,s.to),(p?.name||s.rooms.get(s.to).name)+' · PIM',rows,editor)
 }
 function roster(){
  $('talkActions').replaceChildren();
  const s=chats.session();contacts(s,chats.counts());
  body.onclick=right.onclick=null;
  const p=byId(who);$('hubTitle').textContent=p?.name||'Сообщения';
  if(!p){body.innerHTML='<p>Нет подходящих контактов</p>';right.innerHTML='';return}
  const choices=available(p);
  channel=choices.find(c=>c.id===(channel||talk.last?.[who]))?.id||choices.find(c=>c.id===p.routes.preferred)?.id||choices[0]?.id||'';
  if(!channel){
   if(loginOf(p))return chats.show(null,loginOf(p));
   body.innerHTML=channels(p,'')+'<p>Добавьте способ связи в карточку контакта.</p>';wireChannels(p);
   right.innerHTML='';objects.panel(right,p.id);return
  }
  const route=choices.find(c=>c.id===channel),mail=route.method==='email';
  const previous=talk.choices?.[JSON.stringify([p.id,channel])];
  const addresses=addressesOf(p,channel,true),address=previous?.address||addresses[0];
  const boxes=mail?agenda.mail.boxes():[],box=mail?(previous?.box||boxes[0]?.id||''):'';
  const archived=!addressesOf(p,channel).includes(address);
  const historyAll=mail?mailThreads(agenda.mail.correspondence([address.toLowerCase()]).filter(m=>m.box===box).sort((a,b)=>a.at-b.at)):thread(p).filter(m=>m.channel===channel&&m.address===address);
  const threads=new Map(historyAll.map(m=>[m.topic,m.subject]));
  const topic=mail?(previous?.topic??historyAll.at(-1)?.topic??''):'';
  const history=mail?historyAll.filter(m=>m.topic===topic):historyAll;
  const ref={contact:p.id,channel,address,box,topic},key=JSON.stringify(ref);
  remember(ref);contacts(s,chats.counts());
  const draft=(talk.drafts??={})[key]??={text:'',parts:[]};
  const locked=archived||mail&&(!boxes.some(b=>b.id===box)||topic&&!threads.has(topic));
  const select=(id,label,pairs,value)=>`<label>${label}<select id="${id}">${pairs.some(([v])=>v===value)?'':'<option selected disabled>Недоступно</option>'}${pairs.map(([v,n])=>`<option value="${esc(v)}" ${value===v?'selected':''}>${esc(n)}</option>`).join('')}</select></label>`;
  const header=channels(p,channel)+`<div class="addressPair">${mail?select('fromBox','От кого',boxes.map(b=>[b.id,b.email]),box):''}${select('toAddress','Кому',addresses.map(a=>[a,((p.fields||[]).find(f=>f.channel===channel&&f.value===a)?.label||route.name)+' · '+a]),address)}
  ${mail?select('mailTopic','Цепочка',[['','Новая тема'],...[...threads].reverse()],topic):''}</div>${mail&&!topic?`<input id="subjectLine" placeholder="Тема письма" value="${esc(draft.subject||'')}">`:''}${locked?'<small>Адрес или цепочка недоступны для отправки. Выберите другой вариант.</small>':''}`;
  body.innerHTML=header+`<div id="messages">${history.map((m,i)=>`<article class="${m.incoming?'incoming':'outgoing'} ${m.unread?'unread':''}"><small>${stamp(m.at)} · ${esc(m.label||prefs.channels.find(c=>c.id===m.channel)?.name||'')} ${m.unread?'· Не прочитано':''}</small><div>${esc(m.body)}</div>${m.telegramFile?`<button data-tgfile="${i}">↓ ${esc(m.telegramFile.name)}</button>`:''}${m.parts.map((f,j)=>`<button data-file="${i},${j}">↓ ${esc(f.name)}</button>`).join('')}${m.mail?`<button data-open="${m.mail}">Открыть письмо →</button>`:''}${m.queued?(m.notice?'<small>Оповещение в очереди · не отправлено</small>':'<small>В очереди · адаптер не подключён</small>'):''}</article>`).join('')||'<p class="sub">Начните переписку с контактом</p>'}</div>
  <textarea rows="3" id="talkText" placeholder="Сообщение">${esc(draft.text)}</textarea>
  <div class="buttons" id="attachList">${draft.parts.map((f,i)=>`<button data-detach="${i}">× ${esc(f.name)}</button>`).join('')}</div>
  <div class="buttons"><input id="talkFiles" type="file" multiple hidden><button id="attachTalk" title="Прикрепить файл" aria-label="Прикрепить файл">${paperclip}</button><button class="primary" id="sendTalk" ${!locked?'':'disabled'}>Отправить</button></div>`;
  if(route.method==='gram'){
   const current=document.createElement('div');
   $('messages').before(current);transport.indicator(current,route)
  }
  // Локальные вложения читаем из профиля, удалённые фото Telegram — только в память.
  for(const button of $('messages').querySelectorAll('[data-file],[data-tgfile]')){
   if(button.dataset.tgfile!==undefined){
    const m=history[button.dataset.tgfile];
    previewChatImage(button,m.telegramFile,async()=>decodeChatBytes((await transport.remoteMessage(m,'preview')).bytes))
   }else{
    const [i,j]=button.dataset.file.split(','),part=history[i].parts[j];
    previewChatImage(button,part,()=>invoke('get_part',{id:part.id}))
   }
  }
  $('messages').scrollTop=$('messages').scrollHeight;
  wireChannels(p);
  discussion.mount(ref,p.name+' · '+route.name+' · '+address+(topic?' · '+threads.get(topic):''),history,$('talkText'));
  const choose=next=>{remember({...ref,topic:undefined,...next});roster()};
  $('toAddress').onchange=e=>choose({address:e.target.value});
  if(mail){
   $('fromBox').onchange=e=>choose({box:e.target.value});
   $('mailTopic').onchange=e=>choose({topic:e.target.value});
   if($('subjectLine'))$('subjectLine').oninput=e=>{draft.subject=e.target.value;storeSoon()}
  }
  if(history.some(m=>m.unread)){
   if(mail)agenda.mail.mark(history).catch(e=>status(String(e),true));
   else{
    const latest=history.filter(m=>m.unread&&m.remoteIds?.length&&route.method==='gram').at(-1);
    if(latest)transport.remoteMessage(latest,'read').catch(e=>status(String(e),true));
    for(const m of history)m.unread=false;storeSoon()
   }
  }
  dictation.attach($('talkText'),$('sendTalk'));
  $('talkText').dataset.route=key;
  $('talkText').oninput=e=>{draft.text=e.target.value;storeSoon()};
  $('attachTalk').onclick=()=>$('talkFiles').click();
  $('talkFiles').onchange=run(async e=>{
   for(const f of e.target.files){
    if(f.size+draft.parts.reduce((n,x)=>n+x.size,0)>25*1024*1024)throw Error('Вложения до 25 МБ');
    const id=await invoke('mail_part',new Uint8Array(await f.arrayBuffer()));draft.parts.push({id,name:f.name,size:f.size});
   }
   storeSoon();if(section==='talk'&&!chats.visible())roster()
  });
  body.onclick=run(async e=>{
   const d=e.target.closest('button')?.dataset;if(!d)return;
   if(d.tgfile!==undefined){
    const m=history[+d.tgfile],file=await transport.remoteMessage(m,'download');
    // После загрузки файл входит в обычный экспорт переписки вместе с профилем.
    const original=talk.messages.find(x=>x.id===m.id);
    if(original?.telegramFile){
     original.parts.push(file);delete original.telegramFile;await agenda.save('talk',talk);roster()
    }
    return agenda.mail.download(file)
   }
   if(d.file){const [i,j]=d.file.split(',');return agenda.mail.download(history[i].parts[j])}
   if(d.open)return agenda.open('mail',d.open);
   if(d.detach!==undefined){draft.parts.splice(+d.detach,1);roster()}
  });
  $('sendTalk').onclick=run(async()=>{
   if(dictation.busy($('talkText')))return;
   if(readOnly||!channel||!draft.text.trim()&&!draft.parts.length)return;
   if(locked)return;
   if(mail&&!topic&&discussion.busy())return status('Дождитесь ответа ИИ перед созданием новой цепочки');
   const msg={id:crypto.randomUUID(),contact:p.id,channel,address,subject:history.at(-1)?.subject||draft.subject,parent:history.at(-1)?.mid,at:Math.floor(Date.now()/1000),body:draft.text,parts:draft.parts,queued:true};
   readOnly=hub.inert=true;
   try{
    // Только явная отправка через настроенный адаптер. Очередь не выдаём за доставку.
    if(route.method==='email'&&testingMode)throw Error('SMTP отключён для самопроверки');
    if(mail){
     await agenda.mail.deliver(msg,box);
     if(!topic){
      const next={...ref,topic:agenda.mail.entries().find(x=>x.id===msg.id)?.mid};
      discussion.sent(ref,next);remember(next)
     }
    }
    else {
     if(transport.external(route)){
      if(testingMode)throw Error('Сеть отключена в тестовом профиле');
      await transport.send(route,msg)
     }
     talk.messages.push(msg);await agenda.save('talk',talk)
    }
    delete talk.drafts[key];await agenda.save('talk',talk);roster();status(route.method==='email'?'Принято сервером SMTP':!msg.queued?'Сообщение принято сервисом':'Сообщение сохранено локально в очереди')
   }finally{readOnly=hub.inert=false}
  })
 }
 async function leave(){
  if(readOnly||!await assistant.finish())return false;
  await desk.finishDraft();
  assistant.hide();hub.hidden=true;section='';$('settings').classList.remove('active');$('talkNav').classList.remove('active');return true
 }
 async function open(key){
  if(!ready||!await flush()||!await notes.finish()||!await leave()||!await agenda.leave())return;
  localFilter='';$('dataView').hidden=$('tasksView').hidden=$('bin').hidden=true;hub.hidden=false;section=key;
  document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b.id===(key==='talk'?'talkNav':'settings')));
  hub.dataset.section=key;layout.use(key);status(key==='talk'?'Переписка':'Настройки PIM');
  if(key==='talk')renderTalk();else settings(page)
 }
 $('settings').onclick=run(()=>open('settings'));$('talkNav').onclick=run(()=>open('talk'));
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
  settings('profile');
  await Promise.resolve();
  if(left.querySelector('[data-page]').dataset.page!=='profile'||left.querySelector('[data-page=internal]')||!$('pimLogin')||!$('pollSettings')||!$('importDir'))throw Error('Profile and server settings');
  $('exportDir').value='test';
  chats.settings();
  if($('exportDir').value!=='test')throw Error('Profile path lost');
  settings('calendar');if(!$('timing'))throw Error('settings');
  // В самопроверке используется только справка, реальные настройки редактора не читаются.
  if(mcpSelection()||document.querySelector('[data-page=mcp]'))throw Error('MCP default');
  await $('aiMcp').onclick();
  if(!mcpSelection()||$('aiMcp').getAttribute('aria-pressed')!=='true')throw Error('MCP enable');
  await $('aiMcp').onclick();
  if(mcpSelection())throw Error('MCP disable');
  settings('updates');if(!$('checkUpdate')||!$('applyUpdate').hidden)throw Error('update controls');
  settings('ai');for(let i=0;i<50&&!$('providerTabs');i++)await new Promise(ok=>setTimeout(ok,20));
  if(!$('providerTabs')||!body.contains($('aiModal')))throw Error('AI settings tree');
  $('providerTabs').querySelector('[data-preset="LM Studio"]').click();
  if(!$('aiModal').firstChild.elements.url.value.includes('127.0.0.1:1234'))throw Error('LM Studio URL');
  $('providerTabs').querySelector('[data-preset=DeepSeek]').click();
  if($('aiModal').firstChild.elements.model.value!=='deepseek-flash')throw Error('model preset');
  settings('automation');
  for(let i=0;i<50&&!$('jobEdit');i++)await new Promise(ok=>setTimeout(ok,20));
  const job=$('jobEdit')?.elements;
  if(!job||job.mode.options.length!==8+Object.keys(dataAI.triggers).length||job.mode.value!=='daily')throw Error('AI schedule settings');
  job.access.value='work';job.access.onchange();
  if(!job.box.disabled||[...job.mode.options].some(o=>o.disabled!==(o.value==='arrival'||o.value in dataAI.triggers)))throw Error('AI job sources');
  // Проверяем переход к планированию через подпункт настроек ИИ.
  left.querySelector('.nested[data-page="planning"]').click();
  if(body.querySelectorAll('[name=week]').length!==7)throw Error('Planning settings');
  settings('talk');body.querySelector('[data-channel=""]').click();
  const channelForm=$('agendaDialog').querySelector('form');
  for(const method of ['bot','bitrix','native','gram']){
   channelForm.elements.method.value=method;channelForm.elements.method.onchange();
   if(!channelForm.elements[['native','gram'].includes(method)?'apiHash':'secret']||!channelForm.elements.enabled.checked)throw Error('channel settings')
   if(method==='gram'&&!channelForm.elements.proxy.checked)throw Error('Telegram proxy default')
  }
  $('agendaDialog').close();
  await open('talk');
  // Каждый проход проверяет чистую карточку, в том числе при повторном запуске на том же профиле.
  people=await invoke('person',{id:null,name:'Тест адресов '+crypto.randomUUID(),remove:false,routes:{}});
  const p=people.at(-1);await contact(p.id);
  // В старом тестовом профиле несколько контактов могут иметь адрес demo.
  // Для проверки дедупликации получатель должен определяться однозначно.
  const peer='demo_'+p.id.replaceAll('-','').slice(0,24);
  const form=$('agendaDialog').querySelector('form');
  $('extraChannel').value=prefs.channels.findIndex(c=>c.id==='telegram');
  let field=[...$('contactFields').children].find(el=>el.field.channel==='telegram');
  if(!field){$('addRoute').click();field=$('contactFields').lastChild}
  field.lastElementChild.firstChild.value=peer;form.elements.preferred.value='telegram';form.requestSubmit();
  for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
  if($('talkActions').querySelector('[aria-pressed=true]')?.dataset.channelId!=='telegram'||who!==p.id)throw Error('route');
  $('talkText').value='Проверка очереди';$('talkText').dispatchEvent(new Event('input'));
  await $('sendTalk').onclick();
  if(!talk.messages.at(-1)?.queued||!$('messages').innerText.includes('Проверка очереди'))throw Error('local delivery');
  // Повторная выдача той же записи API не должна создавать вторую копию в профиле.
  const incoming={remote:crypto.randomUUID(),peer,at:1,body:'Тест входящего',incoming:true};
  for(let i=0;i<2;i++)await transport.merge({id:'telegram',method:'bot'},'fixture',{rows:[incoming],offset:10});
  if(talk.messages.filter(m=>m.remoteIds?.includes(incoming.remote)&&m.contact===p.id).length!==1)throw Error('duplicate incoming');
  // Перед применением плана переписка не должна меняться, после — задача связана с исходной строкой.
  roster();
  const original=talk.messages.find(m=>m.remoteIds?.includes(incoming.remote));
  await assistant.testMessages({contact:p.id,channel:'telegram',address:$('toAddress').value,box:'',topic:''},original.id);
  if($('talkText').value!=='Проверка черновика'||!original.unread||!talk.links.some(l=>l.anchor===original.id))throw Error('AI message draft and link');
  // Проверяем фактическую раскладку WebView, включая общие стили статей и кнопок.
  roster();
  const incomingBox=$('messages').querySelector('.incoming').getBoundingClientRect();
  const outgoingBox=$('messages').querySelector('.outgoing').getBoundingClientRect();
  if(incomingBox.left>=outgoingBox.left||incomingBox.right>=outgoingBox.right)throw Error('message alignment');
  if(!$('talkActions').querySelector('[data-bind]')||!$('channelFilter').closest('.peerRow'))throw Error('chat header');
  if(!right.hidden){
   const top=b=>b.getBoundingClientRect().top;
   for(const b of right.querySelectorAll('[data-ask],[data-clear]')){
    if(Math.abs(top(b)-top($('sendTalk')))>1)throw Error('chat actions '+top(b)+' / '+top($('sendTalk')))
   }
  }
  const sample=document.createElement('button');
  $('messages').lastElementChild.append(sample);
  const png=document.createElement('canvas').toDataURL().split(',')[1];
  previewChatImage(sample,{name:'test.png'},()=>decodeChatBytes(png));
  for(let i=0;i<100&&!sample.querySelector('img');i++)await new Promise(ok=>setTimeout(ok,20));
  if(!sample.querySelector('img')?.naturalWidth)throw Error('inline image');
  // Один канал с двумя адресами не должен переносить текст, ИИ и привязки между ними.
  await contact(p.id);
  const edit=$('agendaDialog').firstChild;
  $('extraChannel').value=prefs.channels.findIndex(c=>c.id==='telegram');
  $('addRoute').click();$('contactFields').lastChild.lastElementChild.firstChild.value=peer+'2';
  $('addField').click();$('contactFields').lastChild.lastElementChild.firstChild.value='Тестовая организация';
  edit.requestSubmit();
  for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
  if($('agendaDialog').open||!byId(p.id).fields.some(f=>f.value==='Тестовая организация'))throw Error('contact fields '+$('agendaError')?.textContent);
  const first=$('toAddress').value,changeTo=v=>{$('toAddress').value=v;$('toAddress').dispatchEvent(new Event('change'))};
  $('talkText').value='Первый адрес';$('talkText').dispatchEvent(new Event('input'));
  changeTo(peer+'2');
  if($('talkText').value||$('messages').querySelector('article'))throw Error('address leak');
  changeTo(first);
  if($('talkText').value!=='Первый адрес'||!$('attachTalk').querySelector('svg'))throw Error('address draft');
  const ai=right.querySelector('.talkAI');
  for(let i=0;i<80&&!ai.querySelector('option');i++)await new Promise(ok=>setTimeout(ok,20));
  ai.querySelector('[data-prompt]').click();await Promise.resolve();
  ai.querySelector('[data-ask]').click();
  for(let i=0;i<80&&!$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
  if(!$('agendaDialog').querySelector('.aiPreview')?.textContent.includes('Проверка очереди'))throw Error('AI preview');
  $('agendaDialog').firstChild.requestSubmit();
  changeTo(peer+'2');
  for(let i=0;i<100&&($('agendaDialog').open||discussion.busy());i++)await new Promise(ok=>setTimeout(ok,20));
  if(right.querySelector('[data-insert]'))throw Error('AI isolation');
  changeTo(first);
  const insert=right.querySelector('[data-insert]');if(!insert)throw Error('AI reply '+$('notice').textContent);
  insert.click();await Promise.resolve();
  if(!$('talkText').value.includes('Первый адрес')||!$('talkText').value.includes('Уточню время'))throw Error('AI insert');
  const candidate=tasks.find(t=>!t.trash&&!t.shared);
  if(candidate){
   document.querySelector('#messages .messageTask').click();
   const bind=$('agendaDialog').firstChild;bind.elements.task.value=candidate.id;bind.requestSubmit();
   for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
   if(!talk.links?.some(l=>l.task===candidate.id&&l.anchor))throw Error('discussion link');
   // Узкая панель не должна сжимать название обсуждения до одной буквы.
   const tmp=document.createElement('aside');tmp.style.cssText='position:absolute;width:284px;visibility:hidden';
   document.body.append(tmp);discussion.panel(tmp,candidate);
   const item=tmp.querySelector('[data-link]');
   if(!item||item.offsetWidth<180||item.scrollWidth>item.clientWidth)throw Error('discussion width');
   tmp.remove();
   await tmp.onclick({target:tmp.querySelector('[data-link]')});
   if(!$('messages').querySelector('.highlight'))throw Error('discussion jump')
  }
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
  // Записываем снимок до изменения действующих настроек, чтобы ошибка не оставила частично применённую правку.
  async saveOptions(next){await agendaSave('preferences',{...prefs,...next});Object.assign(prefs,next)},
  async finishDraft(){if(delay){clearTimeout(delay);delay=null;await agenda.save('talk',talk)}},
  // В ключе доступа нет пароля. Смена сервера или пользователя исключает старую историю.
  messageSource(){
   const s=chats.session();
   return s?JSON.stringify([new URL(s.address).origin,s.accounts?.[s.user]||s.user]):'local'
  },
  // Служебные ключи маршрутов остаются в WebView. Чтение не меняет отметки и не вызывает сеть.
  aiMessages(){
   const rows=talk.messages.map(m=>{
    const key=JSON.stringify({contact:m.contact,channel:m.channel,address:m.address,box:'',topic:''});
    const draft=talk.drafts?.[key],parts=(m.parts||[]).map(({id,name,size})=>({id,name,size}));
    if(m.telegramFile)parts.push({name:m.telegramFile.name||'Вложение Telegram',size:m.telegramFile.size});
    return {id:m.id,ref:JSON.parse(key),anchor:m.id,thread:key,at:m.at,peer:byId(m.contact)?.name||m.contact,channel:m.channel,incoming:!!m.incoming,queued:!!m.queued,text:m.body||'',unread:!!m.unread,parts,hasDraft:!!(draft?.text||draft?.parts?.length)}
   });
   const s=chats.session();
   if(s)for(const m of s.rows){
    const room=m.to===s.user?m.from:m.to;
    const key=JSON.stringify([room,m.task?.id]),d=s.drafts.get(key);
    if(s.rooms.has(room))rows.push({id:'pim-'+m.seq,internal:true,ref:internalRef(s,room),anchor:m.id||String(m.seq),parts:m.file?[{name:m.file.name,size:m.file.size}]:[],thread:key,at:m.at,peer:s.rooms.get(room).name||room,author:m.from,channel:'PIM',incoming:m.from!==s.user,text:m.text||'',unread:m.from!==s.user&&m.seq>(s.read[room]||0),hasDraft:!!(d?.text||d?.file||d?.sending)})
   }
   const linked=new Set((talk.links||[]).filter(l=>l.anchor&&tasks.some(t=>t.id===l.task&&!t.trash)).map(l=>JSON.stringify([l.key,l.anchor])));
   return rows.filter(m=>!aiThread||JSON.stringify(m.ref)===aiThread.key).map(m=>({...m,linked:linked.has(JSON.stringify([JSON.stringify(m.ref),m.anchor]))}))
  },
  // Используем тот же формат, что у кнопки «К задаче». Для внутренних комнат не сохраняем текст в превью.
  async linkMessage(m,task){
   const ref=m.ref,key=JSON.stringify(ref),links=talk.links??=[];
   if(links.some(l=>l.key===key&&l.task===task.id&&l.anchor===m.anchor))return task;
   const link={id:crypto.randomUUID(),key,ref,anchor:m.anchor,task:task.id,title:m.peer+' · '+m.channel,preview:m.internal?'Внутренний чат':m.text.slice(0,100),at:m.at};
   links.push(link);
   try{await agenda.save('talk',talk)}catch(e){talk.links=links.filter(l=>l!==link);throw e}
   return task
  },
  // Вызывается после решения пользователя. Не вызываем roster: открытие диалога может отправить отметку чтения.
  async applyMessage(tool,m,text){
   if(m.internal){
    if(tool!=='message_draft_reply')throw Error('Для чата PIM доступен только черновик');
    return chats.putDraft(m.thread,text)
   }
   const original=talk.messages.find(x=>x.id===m.id);
   if(!original?.incoming)throw Error('Входящее сообщение недоступно');
   if(tool==='message_draft_reply'){
    const {contact,channel,address}=JSON.parse(m.thread);
    if(!byId(contact)||!addressesOf(byId(contact),channel).includes(address))throw Error('Адрес больше не доступен у контакта');
    const d=(talk.drafts??={})[m.thread]??={text:'',parts:[]};
    if(d.text||d.parts.length)throw Error('Черновик уже занят');
    d.text=text;
    try{await agenda.save('talk',talk)}catch(e){if(d.text===text)d.text='';throw e}
    if($('talkText')?.dataset.route===m.thread)$('talkText').value=d.text
   }else{
    if(!['message_mark_read','message_mark_unread'].includes(tool))throw Error('Неизвестная операция');
    const old=original.unread;original.unread=tool==='message_mark_unread';
    try{await agenda.save('talk',talk)}catch(e){original.unread=old;throw e}
   }
   return {id:m.id}
  },
  discussion:discussion.panel,
  async internal(task){
   if(!chats.active()){page='profile';return open('settings')}
   await open('talk');if(section==='talk')chats.show(task)
  },
  enqueue,messages:q=>talk.messages.filter(m=>[m.body,...m.parts.map(f=>f.name)].join(' ').toLowerCase().includes(q)),
  async jump(id,message){
   if(message)return navigate({contact:id,channel:message.channel,address:message.address,box:'',topic:''},message.id);
   search=filter=channel='';who=id;await open('talk')
  },
  directory:chats.directory,autoConnect:chats.auto,transport,categories,test,refreshMessages,prefs,open,leave,editCat,contact,removeContact,checkList,taskTree,active:()=>section,busy:()=>readOnly||transport.busy()||discussion.busy(),
 async init(){
  Object.assign(prefs,await invoke('agenda_load',{area:'preferences'}));
  talk=await invoke('agenda_load',{area:'talk'})||talk;
 },
 async migrate(contacts){
  for(const old of contacts){
   if(people.some(p=>addressesOf(p,'email').some(v=>v.toLowerCase()===old.email.toLowerCase())))continue;
   let name=(old.name||old.email).slice(0,80);
   if(people.some(p=>p.name.toLowerCase()===name.toLowerCase()))name=old.email.slice(0,80);
   const base=name.slice(0,70);let suffix=1;
   while(people.some(p=>p.name.toLowerCase()===name.toLowerCase()))name=base+' '+(++suffix);
   people=await invoke('person',{id:null,name:name.slice(0,80),remove:false,routes:{email:old.email}});
  }
  redrawFilters()
 }};
}
