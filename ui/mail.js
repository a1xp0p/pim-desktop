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
 const inBox=m=>m.box===box;
 function switchFolder(f,id=''){folder=f;selectedId=id;onlyUnread=false;$('query').value='';render()}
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
 function contact(c){
  modal(c?.id?'Изменить контакт':'Новый контакт',field('Имя','name',c?.name)+field('Адрес','email',c?.email,'email'),async v=>{
   if(c?.id)Object.assign(c,v);else data.contacts.push({...v,id:uuid()});
   await commit();render();
  });
 }
 function rule(r){
  modal('Правило для входящих',field('Отправитель содержит','from',r?.from,'text','')+field('Тема содержит','subject',r?.subject,'text','')+`<p>Если совпали все заполненные условия, создать задачу в категории</p><select name="cat">${catOptions(r?.cat)}</select>`,async v=>{
   if(!v.from.trim()&&!v.subject.trim())throw Error('Укажите хотя бы одно условие');
   if(r)Object.assign(r,v);else data.rules.push({...v,id:uuid(),box});
   await commit();render();
  });
 }
 function create(to='',source=null,forward=false){
  if(!account())return settings();
  const id=uuid();
  const m={id,box,from:account().email,to,mid:id+'@'+account().email.split('@').pop(),parent:!forward&&source?.mid||'',folder:'draft',read:true,
   subject:source?(forward?'Fwd: ':'Re: ')+subject(source):'',body:source?'\n\n'+stamp(source.at)+' · '+source.from+'\n'+source.body.split('\n').map(s=>'> '+s).join('\n'):'',parts:forward?[...source.parts]:[],at:now()};
  data.messages.unshift(m);dirty=true;switchFolder('draft',id);$('mailCompose').elements[to?'body':'to'].focus();return commit();
 }
 // Метку очереди пишем до SMTP. При обрыве связи не пытаемся автоматически отправить копию.
 async function send(m){
  if(!m.to.trim())throw Error('Введите адрес получателя');
  // Повторное отправление подтверждается отдельно в карточке очереди.
  m.folder='outbox';m.at=now();await commit();switchFolder('outbox',m.id);status('Передача SMTP…');
  await invoke('send_mail',{account:account(),letter:m});
  m.folder='sent';await commit();switchFolder('sent',m.id);status('Письмо принято сервером SMTP');
 }
 async function makeTask(m,cat){
  if(m.task)return;
  const fields={name:Array.from(subject(m)).slice(0,200).join(''),cat,assignee:people[0].id,state:0,priority:1,due:'',description:[m.from,stamp(m.at),m.body].join('\n'),wait:'',result:'',star:false,trash:false};
  const task=await invoke('write_task',{id:null,revision:0,fields});
  tasks.push(task);m.task=task.id;await commit();
 }
 function matchRule(m){
  return data.rules.find(r=>r.box===m.box&&['from','subject'].every(k=>m[k].toLowerCase().includes(r[k].trim().toLowerCase())));
 }
 async function receive(){
  const a=account();status('Получение писем · '+a.email);
  const known=data.messages.filter(inBox).map(m=>m.remote).filter(Boolean);
  const result=await invoke('receive_mail',{account:a,known});
  const fresh=result.messages.filter(m=>!known.includes(m.remote)).map(m=>({...m,box,to:a.email,read:false}));
  data.messages.unshift(...fresh);
  if(fresh.length)await commit();
  let created=0;
  for(const m of fresh){
   const r=matchRule(m);
   if(r){await makeTask(m,cats.some(c=>c.id===r.cat)?r.cat:cats[0].id);created++}
  }
  switchFolder('inbox');
  status(`Получено ${fresh.length} · Создано задач ${created} · Пропущено по размеру ${result.skipped}`);
 }
 // Для сохранения вложения используем обычную проверку имени и конфликтов раздела «Данные».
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
  return m.parts.map((p,i)=>`<button data-${m.folder==='draft'?'remove':'file'}="${i}" class="outline">${m.folder==='draft'?'×':'↓'} ${esc(p.name)} · ${Math.ceil(p.size/1024)} КБ</button>`).join('');
 }
 function detail(m){
  if(!m){right.innerHTML='<div class="cap">Просмотр</div><h2>Письмо</h2><p class="sub">Выберите письмо в списке или создайте новое.</p>';return}
  if(m.folder==='draft'){
   right.innerHTML=`<div class="cap">${esc(account().email)}</div><h2>Новое письмо</h2>
    <form id="mailCompose">${field('Кому · через запятую','to',m.to,'text','list="addresses"')}
    <datalist id="addresses">${data.contacts.map(c=>`<option value="${esc(c.email)}">${esc(c.name)}</option>`).join('')}</datalist>
    ${field('Тема','subject',m.subject,'text','maxlength="500"')}
    <label>Текст<textarea name="body" rows="10">${esc(m.body)}</textarea></label>
    </form><div id="mailParts">${parts(m)}</div><input hidden type="file" id="mailFiles" multiple>
    <button class="outline" data-act="attach">＋ Вложение</button>
    <button class="primary" data-act="send">Отправить</button><button data-act="save">Сохранить черновик</button><button data-act="trash">Удалить</button>`;
   $('mailCompose').onsubmit=e=>e.preventDefault();
   $('mailCompose').oninput=e=>{
    m[e.target.name]=e.target.value;m.at=now();dirty=true;clearTimeout(timer);list();
    timer=setTimeout(run(async()=>{await commit();status('Черновик сохранён')}),600);
   };
   $('mailFiles').onchange=e=>{const files=Array.from(e.target.files);e.target.value='';operate(async()=>{
    for(const f of files){
     if(m.parts.reduce((n,p)=>n+p.size,f.size)>25*1024*1024)throw Error('Общий размер вложений до 25 МБ');
     const id=await invoke('mail_part',new Uint8Array(await f.arrayBuffer()));
     m.parts.push({id,name:f.name,size:f.size});await commit();$('mailParts').innerHTML=parts(m);
    }
   })};
   return;
  }
  // Собираем ветку по Message-ID и In-Reply-To даже при изменении темы ответа.
  const related=new Map();
  for(const x of data.messages.filter(inBox)){
   if(x.folder==='trash')continue;
   for(const key of [x.mid,x.parent].filter(Boolean)){
    if(!related.has(key))related.set(key,[]);
    related.get(key).push(x);
   }
  }
  const thread=new Set([m]);
  for(const x of thread)for(const key of [x.mid,x.parent]){
   for(const y of related.get(key)||[])thread.add(y);
   related.delete(key);
  }
  const chain=[...thread].filter(x=>x!==m).sort((a,b)=>a.at-b.at);
  right.innerHTML=`<div class="cap">${stamp(m.at)}</div><h2>${esc(subject(m))}</h2><strong>${esc(m.sender||m.from)}</strong>
   <div class="sub">${m.sender?esc(m.from)+'<br>':''}Кому · ${esc(m.to)}</div><hr>
   ${m.folder==='outbox'?'<p class="late">Нет подтверждения доставки. Перед повтором проверьте отправку на сервере.</p><button class="primary" data-act="send">Повторить отправку</button><button data-act="draft">В черновики</button>':''}
   <p class="letterText">${esc(m.body)}</p>${parts(m)}<hr>
   <div class="mailActions">${m.folder==='trash'?'<button data-act="restore">Восстановить</button>':`
   <button class="primary" data-act="reply">Ответить</button><button class="outline" data-act="forward">Переслать</button>
   <button data-act="task">${m.task?'Открыть задачу':'＋ Создать задачу'}</button>
   ${m.remote?'<button data-act="contact">＋ В контакты</button><button data-act="unread">Отметить непрочитанным</button>':''}
   ${m.folder==='inbox'?'<button data-act="archive">В архив</button>':m.folder==='archive'?'<button data-act="inbox">Во входящие</button>':''}
   <button data-act="trash">Удалить</button>`}</div>
   ${chain.length?'<hr><div class="cap">Связанные письма</div>'+chain.map(x=>`<button data-msg="${x.id}">${esc(subject(x))} · ${stamp(x.at)}</button>`).join(''):''}`;
 }
 function list(){
  const q=query();
  const rows=(q?matches(q):data.messages.filter(m=>inBox(m)&&m.folder===folder&&(!onlyUnread||!m.read))).sort((a,b)=>b.at-a.at);
  body.innerHTML=`<div class="listTitle"><h2>${q?'Поиск по ящикам':folders[folder]}</h2><span>${rows.length}</span></div>`+
   (rows.map(m=>`<button class="mailRow ${m.id===selectedId?'active':''} ${m.read?'':'unread'}" data-msg="${m.id}">
   <div><time>${stamp(m.at)}</time>${esc(peer(m))}</div><b>${m.parts.length?'📎 ':''}${esc(subject(m))}</b><small>${esc(m.body.slice(0,180))}</small></button>`).join('')||
   `<div class="vacant"><h3>${q?'Совпадений нет':'Здесь пока нет писем'}</h3>${!q&&folder==='inbox'?'<button data-act="receive" class="outline">Получить с сервера</button>':''}</div>`);
 }
 function render(id){
  const target=data.messages.find(m=>m.id===id);
  if(target){box=target.box;folder=target.folder;selectedId=id;onlyUnread=false;if(!target.read){target.read=true;dirty=true;run(commit)()}}
  const a=account();
  left.onclick=body.onclick=top.onclick=right.onclick=click;body.scrollTop=right.scrollTop=0;
  left.innerHTML=`<div class="cap">Почта</div><h2>Ящики</h2>${data.accounts.map(o=>`<button class="${o.id===box?'active':''}" data-box="${o.id}">${esc(o.email)}</button>`).join('')}
   <button data-act="addBox">＋ Ящик</button>
   ${a?'<hr>'+Object.entries(folders).map(([k,v])=>`<button data-folder="${k}" class="${folder===k?'active':''}">${v}<span>${data.messages.filter(m=>inBox(m)&&m.folder===k&&(k!=='inbox'||!m.read)).length||''}</span></button>`).join(''):''}
   <hr><button data-folder="contacts" class="${folder==='contacts'?'active':''}">Контакты<span>${data.contacts.length}</span></button>
   ${a?'<button data-folder="rules">Правила</button><button data-act="settings">Настройки ящика</button><button data-act="forget">Забыть пароль</button>':''}`;
  top.innerHTML=`<button class="primary" data-act="new">＋ Написать</button>${a?'<button class="outline" data-act="receive">Получить</button>':''}${folder==='inbox'&&a?`<button data-act="filter" class="${onlyUnread?'active':''}">Непрочитанные</button>`:''}`;
  if(['contacts','rules'].includes(folder)){
   const contacts=folder==='contacts';
   const items=contacts?data.contacts:data.rules.filter(inBox);
   body.innerHTML=`<h2>${contacts?'Контакты':'Правила обработки'}</h2><button class="outline" data-act="addItem">＋ ${contacts?'Контакт':'Правило'}</button>`+
    items.map(x=>`<div class="directoryRow"><button data-edit="${x.id}">${esc(contacts?x.name+' · '+x.email:[x.from,x.subject].filter(Boolean).join(' · ')+' → '+catName(x.cat))}</button>${contacts?`<button data-write="${x.id}">Написать</button>`:''}<button data-del="${x.id}" title="Удалить">×</button></div>`).join('');
   right.innerHTML='<h2>'+(contacts?'Адресная книга':'Задачи из писем')+'</h2><p>'+(contacts?'Адреса доступны при заполнении поля «Кому».':'Для нового письма выполняется первое подходящее правило этого ящика. Проверка не зависит от регистра.')+'</p>';return;
  }
  if(!a){
   body.innerHTML='<div class="vacant"><div class="envelope">✉</div><h2>Подключите почту</h2><p>Получайте письма и создавайте из них задачи.</p><button class="primary" data-act="addBox">＋ Подключить ящик</button></div>';
   right.innerHTML='<div class="cap">Подключение</div><h2>Что понадобится</h2><p>Адрес почты, пароль приложения и имена серверов провайдера.</p><hr><b>Получение</b><p>IMAP · 993 или POP3 · 995</p><b>Отправка</b><p>SMTP · 465 или 587</p><hr><p class="sub">Оригиналы писем остаются на сервере. Папки и статусы хранятся на этом компьютере.</p>';return;
  }
  list();detail(active());
 }
 // Сериализуем сетевые команды, чтобы двойной щелчок не отправил письмо дважды.
 const operate=run(async fn=>{
  if(busy)return;
  busy=true;$('agenda').inert=true;
  try{if(dirty)await commit();await fn()}finally{busy=false;$('agenda').inert=false}
 });
 function click(e){
  const b=e.target.closest('button');if(!b)return;
  const d=b.dataset,m=active(),a=account();
  if(d.act==='attach')return $('mailFiles').click();
  if(d.act==='task'&&m.task)return run(ui.task)(m.task);
  operate(async()=>{
   if(d.box){box=d.box;return switchFolder('inbox')}
   if(d.folder)return switchFolder(d.folder);
   if(d.msg){$('query').value='';return render(d.msg)}
   if(d.file!==undefined)return download(m.parts[+d.file]);
   if(d.remove!==undefined){m.parts.splice(+d.remove,1);await commit();return detail(m)}
   const items=folder==='contacts'?data.contacts:data.rules;
   if(d.write)return create(items.find(x=>x.id===d.write).email);
   if(d.del)return modal('Удалить запись?','',async()=>{items.splice(items.findIndex(x=>x.id===d.del),1);await commit();render()},'Удалить');
   if(d.edit||d.act==='addItem')return (folder==='contacts'?contact:rule)(items.find(x=>x.id===d.edit));
   switch(d.act){
    case 'addBox':return settings();
    case 'settings':return settings(a);
    case 'forget':return modal('Забыть пароль?','Локальные письма останутся. Для подключения потребуется ввести пароль заново.',async()=>{
      await invoke('mail_secret',{account:a,password:null});status('Пароль удалён из хранилища Windows');
    },'Забыть');
    case 'new':return create();
    case 'save':await commit();return status('Черновик сохранён');
    case 'filter':onlyUnread=!onlyUnread;return render();
    case 'send':
     if(m.folder==='outbox')return modal('Повторить отправку?','Если сервер уже принял письмо, получатель получит копию.',async()=>{
      busy=true;try{await send(m)}finally{busy=false}
     },'Отправить');
     return send(m);
    case 'receive':return receive();
    case 'forward':return create('',m,true);
    case 'reply':return create(m.remote?m.from:m.to,m);
    case 'contact':return contact({name:m.sender||m.from,email:m.from});
    case 'task':return modal('Создать задачу',`<p>${esc(subject(m))}</p><select name="cat">${catOptions()}</select>`,async v=>{await makeTask(m,v.cat);render()},'Создать');
    case 'unread':m.read=false;selectedId='';await commit();return render();
    case 'draft':case 'trash':case 'restore':case 'archive':case 'inbox':
     if(d.act==='trash')m.previous=m.folder;
     m.folder=d.act==='restore'?m.previous:d.act;await commit();return switchFolder(m.folder,m.id);
   }
  });
 }
 return {
  materials:()=>data.messages.filter(m=>m.remote&&m.folder!=='trash').map(m=>({id:m.id,kind:'mail',title:m.subject,text:'От: '+m.from+'\n'+Array.from(m.body.slice(0,24000)).slice(0,12000).join(''),revision:0})),
  currentId:()=>selectedId,accept(m){data.messages.unshift(m)},
  init(state){data=state||{accounts:[],contacts:[],messages:[],rules:[]};box=data.accounts[0]?.id||''},render,finish,commit,busy:()=>busy,create:()=>operate(()=>create()),
  matches:q=>matches(q).map(m=>[m.id,subject(m)]),search:()=>{if(query()&&account())list();else render()},
  async test(){
   if(account()&&data.messages[0]?.subject!=='Проверка <b>')throw Error('draft restart');
   if(!account()){data.accounts.push({id:uuid(),email:'test@example.invalid'});box=data.accounts[0].id}
   await create('example@example.invalid');
   const m=active(),f=$('mailCompose').elements;f.subject.value='Проверка <b>';f.subject.dispatchEvent(new Event('input',{bubbles:true}));await finish();
   if((await invoke('agenda_load',{area:'mail'})).messages[0].subject!==m.subject||!body.innerText.includes('<b>'))throw Error('draft');
   data.rules=[{box,from:'EXAMPLE',subject:'проверка'}];if(!matchRule(m))throw Error('rule');
   switchFolder('contacts');contact();
   const form=$('agendaDialog').querySelector('form');
   form.elements.namedItem('name').value='Контакт';form.elements.email.value='contact@example.invalid';
   form.requestSubmit();
   for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(resolve=>setTimeout(resolve,20));
   if($('agendaDialog').open||!body.innerText.includes('contact@example.invalid'))throw Error('contact form save');
   settings();const fields=$('agendaDialog').querySelector('form').elements;
   fields.protocol.value='POP3';fields.protocol.onchange();if(+fields.port.value!==995)throw Error('POP3 port');
   $('agendaDialog').close();
  }};
}
