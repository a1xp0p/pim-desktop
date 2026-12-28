'use strict';
// Серверные диалоги живут только в текущем сеансе. Профиль, экспорт
// и локальные контакты не получают чужую переписку и данные входа.
function internalMessenger(left,body,right,run,local){
 let session=null,connecting=false;
 const api=request=>invoke('messenger',{request});
 const visible=()=>!$('hubView').hidden&&!!$('internalList');
 const channel=(s,m)=>m.to===s.user?m.from:m.to;
 function settings(){
  const s=session;
  right.innerHTML='<h2>Сервер PIM</h2><p>Используйте доверенную сеть или WireGuard. По HTTP пароль и сообщения передаются открыто.</p><p>Пароль не сохраняется. После перезапуска клиента или сервера и через сутки войдите снова. Переписка хранится на сервере.</p>';
  if(s){
   body.innerHTML='<h2>'+esc(s.user)+'</h2><p>'+esc(s.address)+'</p><div class="buttons"><button class="primary" id="toChats">К диалогам</button><button id="signOut">Выйти</button></div>';
   $('toChats').onclick=run(()=>desk.internal());
   $('signOut').onclick=()=>{
    session=null;document.body.classList.remove('hasServer');clearTimeout(s.timer);$('talkNav').textContent='Коммуникации';
    api({op:'logout'}).catch(()=>status('Локальный выход выполнен. Сервер не подтвердил завершение сеанса.',true));
    settings()
   };return
  }
  body.innerHTML='<form class="internalForm"><label>Адрес сервера<input required name="address" placeholder="http://192.168.1.10:8940"></label><label>Логин<input required name="user" autocomplete="off"></label><label>Пароль<input required name="password" type="password" autocomplete="off"></label><button class="primary">Войти</button><p role="alert"></p></form>';
  const form=body.firstChild;
  form.onsubmit=e=>{
   e.preventDefault();if(form.inert||connecting)return;
   const address=form.elements.address.value.trim(),user=form.elements.user.value.trim();
   connecting=form.inert=true;
   api({op:'login',address,user,password:form.elements.password.value}).then(()=>{
    const s=session={address,user,rows:[],cursor:0,rooms:new Map(),read:{},drafts:new Map(),to:'',task:null};
    document.body.classList.add('hasServer');sync(s);if(form.isConnected||$('hubBody').querySelector('[name=password]')?.closest('.internalForm'))settings();
    status('Выполнен вход на сервер PIM')
   }).catch(err=>form.querySelector('p').textContent=String(err)).finally(()=>{connecting=form.inert=false;form.elements.password.value=''})
  }
 }
 // Один запрос синхронизации за раз. Запоздалый ответ старого сеанса игнорируем.
 async function sync(s){
  if(session!==s)return;
  if(s.busy){s.again=true;return}
  clearTimeout(s.timer);s.busy=true;
  try{
   const r=await api({op:'sync',after:s.cursor});
   if(session!==s)return;
   const rooms=new Map();
   for(const [id,g] of Object.entries(r.groups))rooms.set('@'+id,g);
   for(const u of r.users)if(u!==s.user)rooms.set(u,{name:u,members:[s.user,u]});
   s.rows.push(...r.messages);s.rooms=rooms;s.cursor=r.cursor;s.read=r.read;s.again||=r.more;s.error='';
   if(visible()){
    if(s.newGroup&&rooms.has(s.newGroup)){s.to=s.newGroup;s.newGroup=null;conversation(s)}
    else if(!s.to&&rooms.size&&!s.task){s.to=rooms.keys().next().value;conversation(s)}
    else if(r.messages.some(m=>channel(s,m)===s.to))history(s);
   }
   roster(s)
  }catch(err){s.error=String(err)}
  finally{
   s.busy=false;
   if(session===s){
    if(visible()&&!s.error)$('messages')?.onscroll?.();
    if(visible())$('internalState').textContent=s.error||'На связи · '+s.user;
    s.timer=setTimeout(()=>sync(s),s.again?0:3000);s.again=false
   }
  }
 }
 function roster(s){
  const counts=new Map();
  for(const m of s.rows)if(m.from!==s.user&&m.seq>(s.read[channel(s,m)]||0))counts.set(channel(s,m),(counts.get(channel(s,m))||0)+1);
  const unread=[...counts.values()].reduce((a,b)=>a+b,0);
  $('talkNav').textContent='Коммуникации'+(unread?' · '+unread:'');
  if(!visible())return;
  $('internalList').innerHTML=[...s.rooms].map(([id,g])=>`<button data-room="${esc(id)}" class="${id===s.to?'active':''} ${counts.has(id)?'unread':''}">${id.startsWith('@')?'● ':''}${esc(g.name)}${counts.has(id)?' · '+counts.get(id):''}</button>`).join('');
 }
 function history(s,first=false){
  const el=$('messages'),end=first||el.scrollHeight-el.scrollTop-el.clientHeight<45;
  const rows=s.rows.filter(m=>channel(s,m)===s.to);
  el.innerHTML=rows.map(m=>`<article class="${m.from===s.user?'outgoing':'incoming'}"><small>${esc(m.from)} · ${stamp(m.at)}</small>${m.task?'<button data-reply="'+esc(m.seq)+'">↩ Задача · '+esc(m.task.title)+'</button>':''}<div>${esc(m.text)}</div></article>`).join('')||'<p class="sub">Здесь пока нет сообщений</p>';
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
  $('hubTitle').textContent=g?.name||'Внутренняя переписка';
  right.innerHTML=g?'<div class="cap">'+(to.startsWith('@')?'Группа':'Личный чат')+'</div><h2>'+esc(g.name)+'</h2><p>'+g.members.map(esc).join(' · ')+'</p>':'';
  if(!g){body.innerHTML=(task?'<h2>Обсудить задачу · '+esc(task.title)+'</h2>':'')+'<p>Выберите получателя слева или создайте группу.</p>';return}
  const key=JSON.stringify([to,task?.id]),draft=s.drafts.get(key)||{text:'',id:crypto.randomUUID()};
  s.drafts.set(key,draft);
  body.innerHTML='<div id="messages"></div>'+(task?'<div class="buttons"><button id="cancelTopic">×</button>Комментарий к задаче · '+esc(task.title)+'</div><small>Участники получат название и идентификатор задачи вместе с комментарием.</small>':'')+'<form class="internalForm"><textarea required rows="3" maxlength="8000" placeholder="Сообщение"></textarea><div class="buttons"><button class="primary">Отправить</button><small>Ctrl+Enter</small></div></form>';
  if(task)$('cancelTopic').onclick=()=>{s.task=null;conversation(s)};
  const form=body.lastChild,input=form.firstChild;
  input.value=draft.text;input.oninput=()=>{draft.text=input.value;draft.id=crypto.randomUUID()};
  form.onsubmit=e=>{
   e.preventDefault();if(draft.sending||!draft.text.trim())return;
   draft.sending=true;form.inert=true;
   const id=draft.id;
   api({op:'send',to,text:draft.text,id,task}).then(()=>{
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
  dialog.innerHTML='<form class="internalForm"><h2>Новая группа</h2><label>Название<input name="title" maxlength="80" required></label><p>Вы и выбранные участники</p>'+[...s.rooms.keys()].filter(k=>!k.startsWith('@')).map(k=>'<label class="personCheck"><input name="member" type="checkbox" value="'+esc(k)+'">'+esc(k)+'</label>').join('')+'<div class="buttons"><button type="button">Отмена</button><button class="primary">Создать</button></div><p role="alert"></p></form>';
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
 function show(task){
  const s=session;if(!s)return;
  s.task=null;
  if(task){
   s.task={id:task.id,title:task.name};
   s.to=channelForTask(s,task.id)
  }else if(!s.to&&s.rooms.size)s.to=s.rooms.keys().next().value;
  left.onclick=body.onclick=right.onclick=null;
  left.innerHTML='<button id="localChats">← Контакты и каналы</button><h2>Чаты PIM</h2><small id="internalState"></small><button id="addGroup">＋ Создать группу</button><div id="internalList"></div>';
  $('internalState').textContent=s.error||s.user;
  $('localChats').onclick=local;$('addGroup').onclick=()=>createGroup(s);
  $('internalList').onclick=e=>{
   const to=e.target.closest('[data-room]')?.dataset.room;
   if(to){s.to=to;conversation(s);roster(s)}
  };
  conversation(s);roster(s);sync(s)
 }
 function channelForTask(s,id){
  const m=s.rows.findLast(m=>m.task?.id===id);
  return m?channel(s,m):''
 }
 return {settings,show,active:()=>!!session,visible}
}

// Интеграционная проверка в отдельном профиле с двумя учебными пользователями.
async function testInternal(port){
 const wait=async(fn,label)=>{
  for(let i=0;i<150;i++){if(fn())return;await new Promise(resolve=>setTimeout(resolve,80))}
  throw Error(label+' '+$('notice').textContent+' '+(document.querySelector('.internalForm [role=alert]')?.textContent||''))
 };
 async function login(user){
  await desk.open('settings');document.querySelector('[data-page=internal]').click();
  const form=document.querySelector('.internalForm');
  form.elements.address.value='http://127.0.0.1:'+port;
  form.elements.user.value=user;form.elements.password.value='test';form.requestSubmit();
  await wait(()=>$('toChats'),'login');await desk.internal();await wait(()=>document.querySelector('[data-room]'),'roster')
 }
 async function logout(){
  await desk.open('settings');document.querySelector('[data-page=internal]').click();$('signOut').click()
 }
 const send=async text=>{
  const field=document.querySelector('.internalForm textarea');
  field.value=text;field.dispatchEvent(new Event('input'));field.form.requestSubmit();
  await wait(()=>$('messages').textContent.includes(text),'send')
 };
 await login('one');
 await send('direct <hello>');
 $('addGroup').click();
 const form=document.querySelector('dialog[open] .internalForm');
 form.elements.title.value='Team';form.querySelector('input[type=checkbox]').checked=true;form.requestSubmit();
 await wait(()=>$('hubTitle').textContent==='Team','group');
 await desk.internal({id:crypto.randomUUID(),name:'Test task'});
 document.querySelector('[data-room^="@"]').click();await send('comment');
 await logout();await login('two');
 document.querySelector('[data-room="one"]').click();
 if(!$('messages').textContent.includes('direct <hello>'))throw Error('private');
 document.querySelector('[data-room^="@"]').click();
 if(!$('messages').textContent.includes('Test task'))throw Error('task');
 $('messages').querySelector('[data-reply]').click();await send('reply');await logout()
}
