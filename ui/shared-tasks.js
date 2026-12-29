'use strict';
// Серверу передаём только общие поля. UUID локальных контактов, категории,
// избранное, настройки оповещений и связи с записями остаются в профиле.
const sharedTasks=(()=>{
 const fields=['name','description','rich','due','priority','state','wait','result'];
 const labels={name:'Название',description:'Описание',rich:'Оформление',due:'Срок',priority:'Приоритет',state:'Статус',wait:'Ожидание',result:'Результат',requester:'Постановщик',assignee:'Исполнитель',files:'Файлы',phase:'Этап'};
 const phases={assigned:'Назначена',review:'Ожидает приёмки',accepted:'Принята и закрыта',returned:'На доработке',cancelled:'Отменена',rejected:'Отклонена'};
 const phaseFor=state=>({3:'assigned',4:'review',5:'accepted',6:'cancelled'}[state]||'active');
 const phaseName=t=>phases[t.shared?.phase]||states[t.state];
 const account=(dir,id)=>{
  if(id===people[0].id)return dir.actor;
  const r=people.find(p=>p.id===id)?.routes;
  if(!r||r.pimServer!==dir.server)return null;
  return r.pimId||dir.accounts?.[r.pimLogin]
 };
 function context(){
  const d=desk.directory();
  if(d?.accounts?.[d.user])return {...d,actor:d.accounts[d.user]}
 }
 function eligible(t){
  const d=context();
  if(!d)return false;
  const a=account(d,t.assignee),b=account(d,t.requester);
  return a!==b&&[a,b].includes(d.actor)&&[a,b].every(x=>Object.values(d.accounts).includes(x))
 }
 function begin(t){
  if(!eligible(t))throw Error('Выберите «Я» и контакт с аккаунтом текущего сервера');
  const {server,actor,accounts}=context();
  const draft={...t,state:3,shared:{id:crypto.randomUUID(),server,actor,accounts,phase:'assigned',revision:0,queue:[],history:[],files:[]}};
  enqueue(draft);t.state=draft.state;t.shared=draft.shared
 }
 // Каждая сохранённая редакция получает ключ повтора. При потере ответа
 // отправляем ту же операцию, сохраняя порядок офлайн-изменений и комментариев.
 function enqueue(t,comment=''){
  const s=t.shared;
  if(!s||s.removed)return;
  const body=Object.fromEntries(fields.map(k=>[k,t[k]]));
  const live=context();
  if(live?.actor===s.actor&&live.server===s.server)s.accounts=live.accounts;
  // Перепривязка контакта сама по себе не передаёт уже назначенные задачи
  // другому человеку. Смена участника выполняется в самой карточке.
  const roles={};
  for(const key of ['requester','assignee']){
   body[key]=s.roles?.[key]?.local===t[key]?s.roles[key].id:account(s,t[key]);
   if(!body[key]||!Object.values(s.accounts).includes(body[key]))throw Error('Нужен контакт с аккаунтом этого сервера')
   roles[key]={local:t[key],id:body[key]}
  }
  if(body.assignee===body.requester)throw Error('Выберите двух разных участников');
  body.phase=s.phase;
  const item={body,attachments:structuredClone(t.attachments),comment,op:crypto.randomUUID()};
  if(t.attachments.length+new Set([...t.rich.matchAll(/data-image="([a-f0-9-]+)"/gi)].map(m=>m[1])).size>100)throw Error('До 100 вложений и снимков на задачу');
  if(new TextEncoder().encode(JSON.stringify(item)).length>220000)throw Error('Сократите текст общей задачи до 220 КБ');
  s.roles=roles;s.queue.push(item)
 }
 const login=(d,id)=>Object.keys(d.accounts).find(name=>d.accounts[name]===id)||id;
 // Получателю не требуется вручную создавать постановщика в справочнике.
 async function person(d,id){
  if(d.actor===id)return people[0].id;
  const found=people.find(p=>account(d,p.id)===id);
  if(found)return found.id;
  const user=login(d,id);
  let name=user,n=1;
  while(people.some(p=>p.name.toLowerCase()===name.toLowerCase()))name=user+' · PIM '+n++;
  people=await invoke('person',{id:null,name,remove:false,routes:{pimLogin:user,pimServer:d.server,pimId:id}});
  redrawFilters();return people.find(p=>p.name===name).id
 }
 // Ссылки на снимки переименовываем только в очищенной разметке.
 function markup(html,translate){
  const box=document.createElement('template');box.innerHTML=safeBody(html,[],'task');
  for(const img of box.content.querySelectorAll('img[data-image]')){
   const id=translate(img.dataset.image);
   if(id)img.dataset.image=id;else img.remove()
  }
  return box.innerHTML
 }
 async function outbound(s,item,api){
  const body={...item.body,files:[]},images=new Set();
  markup(body.rich,id=>{images.add(id);return id});
  const local=[...item.attachments.map(f=>({...f,image:false})),...[...images].map(id=>({id,name:'Снимок.png',image:true}))];
  for(const f of local){
   let link=s.files.find(x=>x.local===f.id&&x.image===f.image);
   if(!link){
    const uploaded=await api({op:'upload',id:s.id,local:f.id,image:f.image});
    link={...uploaded,local:f.id,image:f.image};s.files.push(link)
   }
   body.files.push({file:link.file,name:f.name,size:link.size,image:f.image})
  }
  body.rich=markup(body.rich,id=>s.files.find(x=>x.image&&x.local===id)?.file.id);
  return {base:s.revision,op:item.op,body,comment:item.comment}
 }
 async function inbound(d,t,s,r,api){
  const b=r.body,next=t?{...t}:newFields(b.name);
  if(!t)next.cat=cats[0].id;
  for(const k of fields)next[k]=b[k];
  next.requester=await person(d,b.requester);
  next.assignee=await person(d,b.assignee);
  next.attachments=[];
  const files=[];
  for(const f of b.files){
   const known=s.files.find(x=>x.file.id===f.file.id&&x.file.owner===f.file.owner&&x.image===f.image);
   const local=known?.local||await api({op:'download',id:s.id,file:f.file,image:f.image});
   files.push({...f,local});
   if(!f.image)next.attachments.push({id:local,size:f.size,name:f.name})
  }
  next.rich=markup(b.rich,id=>files.find(x=>x.image&&x.file.id===id)?.local);
  const roles={requester:{local:next.requester,id:b.requester},assignee:{local:next.assignee,id:b.assignee}};
  next.shared={...s,roles,revision:r.revision,phase:b.phase,history:r.history,files,conflict:null,removed:false};
  return next
 }
 const errors=new Map();
 function info(s){
  if(s.removed)return 'Участники изменились · локальный архив';
  if(s.conflict)return 'Есть конфликт редакций';
  if(errors.has(s.id))return errors.get(s.id);
  return s.queue.length?'В очереди · '+s.queue.length:'Синхронизировано · ред. '+s.revision
 }
 function refresh(t){
  if(t===selected){
   if($('sharedStatus'))$('sharedStatus').textContent=info(t.shared);
   if($('events'))$('events').innerHTML=history(t)
  }
 }
 async function exchange(d,id,t,revision,api,active){
  if(t&&!t.shared.removed&&!t.shared.queue.length&&t.shared.revision===revision)return;
  const version=t?.revision;
  const s=t?structuredClone(t.shared):{server:d.server,actor:d.actor,id,revision:0,files:[],queue:[],history:[]};
  s.accounts=d.accounts;
  if(s.conflict||s.removed&&!revision)return;
  let next={...t,shared:s},redraw=false;
  if(!revision&&s.revision){
   s.removed=true;redraw=true
  }else if(s.queue.length||s.revision!==revision||s.removed){
   const item=s.queue[0];
   const edit=item?await outbound(s,item,api):null;
   const reply=await api({op:'task',id,edit});
   if(!active())return;
   if(reply.removed){s.removed=true;redraw=true}
   else if(reply.conflict){s.conflict=reply.conflict;redraw=true}
   else{
    if(item)s.queue.shift();
    const ours=item&&reply.history.at(-1)?.op===item.op;
    if(!s.queue.length&&!ours){
     next=await inbound(d,t,s,reply,api);redraw=true
    }else{
     // Если после принятия нашей записи успел другой участник, следующая
     // правка должна пройти проверку по исходной базе, а не затереть его ввод.
     s.revision=item?reply.history.find(e=>e.op===item.op).revision:reply.revision;
     s.history=reply.history.slice(0,s.revision)
    }
   }
  }else return;
  if(!active()||dirty||writing||profileBusy||t&&(!tasks.includes(t)||version!==t.revision||t===selected&&$('agendaDialog').open))return;
  // Блокируем только короткую запись на диск. Во время HTTP пользователь
  // свободно редактирует карточку, устаревшие ответы повторим в новом цикле.
  const lock=selected===t&&!!t;
  if(lock)$('detail').inert=true;
  const write=invoke('write_task',{id:t?.id||null,revision:version||0,fields:next}).then(saved=>{
   errors.delete(id);
   if(t)Object.assign(t,saved);else tasks.push(saved);
   if(!dirty){
    if(t&&selected===t&&redraw)card();
    list(true);if(t)refresh(t)
   }
   return true
  });
  writing=write.catch(()=>false);
  try{await write}finally{writing=null;if(lock)$('detail').inert=false}
 }
 async function sync(dir,index,api,active){
  const d={...dir,actor:dir.accounts[dir.user]};
  if(!d.actor||profileBusy)return;
  const mine=tasks.filter(t=>t.shared?.server===d.server&&t.shared.actor===d.actor);
  const known=new Map(mine.map(t=>[t.shared.id,t]));
  // Проверка актуальности перед каждым сетевым вызовом защищает от смены аккаунта.
  const request=req=>{if(!active())throw Error('Сеанс завершён');return api(req)};
  for(const id of new Set([...known.keys(),...Object.keys(index)])){
   if(!active()||dirty||writing||profileBusy)return;
   const t=known.get(id);
   try{
    await exchange(d,id,t,index[id],request,active);
    // Накопленные правки одного поручения отправляем в рамках одного опроса.
    for(let n=1;n<20&&t?.shared.queue.length&&!t.shared.conflict&&!t.shared.removed&&active()&&!dirty&&!writing&&!profileBusy;n++){
     const before=t.revision;
     await exchange(d,id,t,t.shared.revision,request,active);
     if(t.revision===before)break
    }
   }
   catch(err){
    if(String(err)==='AUTH')throw err;
    errors.set(id,String(err));if(t)refresh(t);status('Обмен задачами · '+err,true)
   }
  }
 }
 function events(t){
  const s=t.shared;if(!s)return '';
  return s.history.slice().reverse().map(e=>{
   const changes=Object.entries(e.changes).map(([k,v])=>{
    const value=k==='phase'?phases[v]||'Активна':k==='state'?states[v]:k==='priority'?levels[v]:['requester','assignee'].includes(k)?login(s,v):v;
    return esc(labels[k]||k)+' · '+esc(value||'—')
   });
   return `<div class="event"><b>${esc(e.user)}</b> · ${stamp(e.at)} · № ${e.revision}<br>${changes.join('<br>')}${e.comment?'<p>'+esc(e.comment)+'</p>':''}</div>`
  }).join('')
 }
 function matches(t,filter){
  if(!filter)return true;
  if(filter==='mine')return !t.shared;
  if(!t.shared||t.shared.removed)return false;
  if(filter==='review')return t.shared.phase==='review';
  return t[filter]===people[0].id
 }
 function controls(t){
  const s=t.shared;
  if(!s)return eligible(t)?'<button data-share="send">Передать исполнителю через PIM</button>':'';
  return `<div class="sub">${esc(s.server)} · ${esc(login(s,s.actor))}<br>${esc(phaseName(t))} · <span id="sharedStatus">${esc(info(s))}</span></div>`+
   (s.removed?'':s.conflict?'<button data-share="resolve">Сравнить версии</button>':
   `<div class="buttons">${s.phase==='review'?'<button class="primary" data-share="accepted">Принять результат</button><button data-share="returned">На доработку</button>':t.state>=5?'<button data-share="active">Вернуть в работу</button>':'<button data-share="active">В работу</button><button class="primary" data-share="review">На приёмку</button><button data-share="rejected">Отклонить</button>'}<button data-share="comment">Комментарий</button><button data-share="cancelled">Отменить задачу</button></div>`)
 }
 async function action(t,key){
  const s=t.shared;
  if(key==='send'){
   return agenda.modal('Передать задачу через PIM?',`<p>${esc(personName(t.requester))} → ${esc(personName(t.assignee))}</p><p>Оба участника смогут менять задачу. На сервер уйдут описание, результат, снимки и файлы. Категория и оповещения останутся личными.</p>`,async()=>{
    if(t!==selected)throw Error('Откройте задачу заново');
    begin(t);change('shared',t.shared);if(await flush())list()
   },'Передать')
  }
  if(key==='resolve'){
   const r=s.conflict;
   const describe=b=>[b.name,b.phase?login(s,b.requester)+' → '+login(s,b.assignee):personName(t.requester)+' → '+personName(t.assignee),phaseName({...b,shared:{phase:b.phase||s.phase}}),b.due,levels[b.priority],b.description,b.wait,b.result,b.files.map(f=>f.name).join(', ')].join('\n');
   return agenda.modal('Одновременные изменения',`<p>Сервер · ${esc(r.history.at(-1).user)}</p><pre>${esc(describe(r.body))}</pre><p>Моя версия</p><pre>${esc(describe({...t,files:t.attachments}))}</pre><label>Применить<select name="choice" required><option value="">Выберите версию</option><option value="remote">Серверную · отменить местную очередь</option><option value="local">Мою · заменить серверные поля</option></select></label>`,async v=>{
    if(t!==selected||s!==t.shared)throw Error('Задача изменилась');
    if(v.choice==='remote'){
     const d=context();if(d?.actor!==s.actor||d.server!==s.server)throw Error('Войдите на сервер задачи');
     Object.assign(t,await inbound(d,t,{...s,queue:[]},r,request=>invoke('messenger',{request})))
    }else{s.revision=r.revision;s.history=r.history;s.conflict=null}
    change('shared',t.shared);if(await flush())list()
   },'Применить')
  }
  const title=key==='comment'?'Комментарий':phases[key]||'В работу';
  agenda.modal(title,`<label>${key==='review'?'Результат':'Комментарий'}<textarea rows="4" name="text" maxlength="1800" ${['comment','returned','rejected'].includes(key)?'required':''}>${key==='review'?esc(t.result):''}</textarea></label>`,async v=>{
   if(t!==selected||t.shared!==s)throw Error('Задача изменилась, откройте действие заново');
   const draft={...t,shared:structuredClone(s)};
   if(key!=='comment'){
    draft.state=({review:4,accepted:5,returned:2,active:2,cancelled:6,rejected:6})[key];
    draft.shared.phase=key;if(key==='review')draft.result=v.text
   }
   enqueue(draft,key==='review'?'':v.text);
   Object.assign(t,draft);change('shared',draft.shared);
   if(await flush())list()
  })
 }
 return {sync,events,phaseName,phaseFor,eligible,begin,enqueue,controls,action,matches,account}
})();
