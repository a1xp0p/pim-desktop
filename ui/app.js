'use strict';
const $ = id => document.getElementById(id);
const invoke = window.__TAURI__.core.invoke;
const states = ['Новая','Неразобрано','В работе','Поручено','На контроле','Завершено','Отменено'];
const levels = ['Низкий','Обычный','Высокий'];
const personName=id=>people.find(p=>p.id===id)?.name||'Я';
const esc = x => String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const stamp = x => new Date(x*1000).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
function date(n=0){
 const d=new Date(); d.setDate(d.getDate()+n);
 return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
let tasks=[],cats=[],tree=[],people=[],view=null,persons=false,selected=null;
const notes=noteWorkspace();
const agenda=agendaWorkspace();
const assistant=aiWorkspace();
let ready=false,dirty=false,timer,writing=null;
function status(text,error=false){
 $('notice').textContent=text;
 $('notice').title=text;
 $('notice').className=error?'error':'';
 $('retry').hidden=!error||!dirty;
}
function ordered(parent=null,depth=0){
 return siblings(parent).flatMap(c=>[{...c,depth},...ordered(c.id,depth+1)]);
}
const catName=id=>cats.find(c=>c.id===id)?.name||'Все категории';
function late(t){return t.state<5 && t.due && t.due<date()}
const columnLayout=setupColumns(()=>list(true),message=>status(message,true));
let sortKey='due', direction=1, draggingId='';
const collator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
function sortValue(t){
 if(['requester','assignee'].includes(sortKey))return personName(t[sortKey]);
 if(sortKey==='cat')return catName(t.cat);
 return t[sortKey];
}
function compare(a,b){
 if((a.priority===2)!==(b.priority===2))return a.priority===2?-1:1;
 const x=sortValue(a),y=sortValue(b);
 if(sortKey==='due'&&(!x||!y)&&x!==y)return x?-1:1;
 return direction*(typeof x==='number'?x-y:collator.compare(x,y))||b.number-a.number;
}
function redrawFilters(){
 const a=$('assigneeFilter'),c=$('categoryFilter'),prevA=a.value,prevC=c.value;
 $('requesterFilter').innerHTML='<option value="">Все постановщики</option>'+personOptions($('requesterFilter').value);
 a.innerHTML='<option value="">Все исполнители</option>'+personOptions(prevA);
 c.innerHTML='<option value="">Все категории</option>'+catOptions(prevC);
}
function row(t){
 const day=!t.due?'—':t.due===date()?'Сегодня':t.due===date(1)?'Завтра':t.due===date(-1)?'Вчера':t.due.split('-').reverse().join('.');
 const cells={
  number:esc(t.number),name:(t.deal?'Сделка · ':'')+(t.star?'★ ':'')+(t.shared?'⇄ ':'')+esc(t.name),
  state:`<span class="tag t${[2,1,0,2,1,3,3][t.state]}">${sharedTasks.phaseName(t)}</span>`,
  due:day,requester:esc(personName(t.requester)),assignee:esc(personName(t.assignee)),cat:esc(catName(t.cat)),
  priority:levels[t.priority],created:stamp(t.created),modified:stamp(t.modified)
 };
 const html=columnLayout.visible.map(c=>{
  const style=c.key==='due'&&late(t)?'late':c.key==='priority'&&t.priority===2?'strong':'';
  return `<td title="${esc(c.key==='state'?states[t.state]:c.key==='cat'?catName(t.cat):['assignee','requester'].includes(c.key)?personName(t[c.key]):c.key==='priority'?levels[t.priority]:c.key==='modified'||c.key==='created'?stamp(t[c.key]):t[c.key])}" data-col="${c.key}" class="${style}">${cells[c.key]}</td>`;
 }).join('');
 return `<tr tabindex="0" draggable="${!t.trash}" data-task="${t.id}" class="${selected===t?'selected':''}">${html}</tr>`;
}
function list(keep=false){
 // Фильтры скрытой таблицы не должны менять выбор на доске.
 if(kanban){
  if(selected?.trash)selected=null;
  kanban.draw();
  if(!keep)card();
  return
 }
 $('activeTasks').setAttribute('aria-pressed',String(view instanceof Set&&view.size===5&&[0,1,2,3,4].every(n=>view.has(n))&&!$('categoryFilter').value));
 desk.taskTree();
 const q=localFilter.trim().toLowerCase();
 const from=$('requesterFilter').value,by=$('assigneeFilter').value,cat=$('categoryFilter').value;
 const matches=s=>s.toLowerCase().includes(q);
 const visible=tasks.filter(t=>sharedTasks.matches(t,$('sharedFilter').value)&&(!from||t.requester===from)&&(!by||t.assignee===by)&&(!cat||inside(t.cat,cat))&&
 (!q||matches([t.number,t.name,t.crmStage,t.deal?'Сделка':'Задача',t.description,t.result,t.wait,t.due,states[t.state],catName(t.cat),personName(t.assignee),personName(t.requester)].join(' '))));
 const all=visible.filter(t=>!t.trash);
 const rows=(!q&&view==='trash'?visible.filter(t=>t.trash):all.filter(t=>q||view===null||view.has(t.state))).sort(compare);
 $('resetFilters').disabled=!from&&!by&&!cat&&!$('sharedFilter').value&&view===null;
 $('matches').innerHTML=q?[...people,...cats].filter(o=>matches(o.name)).map(o=>{
  const person=people.includes(o);
  return `<button data-kind="${person?'person':'cat'}" data-id="${o.id}">${person?'Контакт':'Категория'} · ${esc(o.name)}</button>`;
 }).join(''):'';
 if(q){notes.searchLinks(q);agenda.links(q)}
 $('filters').innerHTML=states.map((s,i)=>`<button aria-pressed="${q||view===null||view!=='trash'&&view.has(i)?'true':'false'}" data-view="${i}">${s}<span>${all.filter(t=>t.state===i).length}</span></button>`).join('');
 $('bin').classList.toggle('active',!q&&view==='trash');
 const old=selected;
 if(!keep&&!rows.includes(selected))selected=rows[0]||null;
 columnLayout.render(sortKey,direction);
 $('rows').innerHTML=rows.map(row).join('');
 $('empty').hidden=rows.length>0;
 $('empty').textContent=tasks.length?'Нет подходящих задач. Измените отбор.':'Введите название новой задачи выше и нажмите Ctrl+Enter.';
 if(!keep||old!==selected)card();
}
$('columns').onclick=async e=>{
 const key=e.target.closest('button')?.dataset.sort;
 if(!key||!await flush())return;
 direction=key===sortKey?-direction:1;
 sortKey=key;list();$('items').scrollTop=0;
};
$('requesterFilter').onchange=$('assigneeFilter').onchange=$('categoryFilter').onchange=async()=>{
 if(await flush()){list();$('items').scrollTop=0}
};
$('activeTasks').onclick=async()=>{
 if(!await flush())return;
 $('sharedFilter').value='';
 view=new Set([0,1,2,3,4]);localFilter='';
 $('categoryFilter').value=$('assigneeFilter').value=$('requesterFilter').value='';list()
};
$('resetFilters').onclick=async()=>{
 if(!await flush())return;
 $('sharedFilter').value='';
 view=null;$('requesterFilter').value=$('assigneeFilter').value=$('categoryFilter').value='';list();
};
$('sharedFilter').onchange=async()=>{
 if(!await flush())return;
 view=null;localFilter='';$('requesterFilter').value=$('assigneeFilter').value=$('categoryFilter').value='';list()
};
function clearDrag(){
 draggingId='';
 document.querySelectorAll('.drop-target,.dragged').forEach(el=>el.classList.remove('drop-target','dragged'));
}
$('rows').ondragstart=e=>{
 const tr=e.target.closest('tr[data-task]');
 if(!tr||!tr.draggable){e.preventDefault();return}
 draggingId=tr.dataset.task;
 e.dataTransfer.effectAllowed='move';
 e.dataTransfer.setData('text/plain',draggingId);
 tr.classList.add('dragged');
};
document.addEventListener('dragend',clearDrag);
$('filters').ondragover=e=>{
 const target=e.target.closest('[data-view]');
 if(!draggingId||!target)return;
 e.preventDefault();e.dataTransfer.dropEffect='move';
 for(const b of $('filters').children)b.classList.toggle('drop-target',b===target);
};
$('filters').ondragleave=e=>{
 if(!$('filters').contains(e.relatedTarget))$('filters').querySelector('.drop-target')?.classList.remove('drop-target');
};
$('filters').ondrop=async e=>{
 const b=e.target.closest('[data-view]');
 if(!draggingId||!b)return;
 e.preventDefault();
 const task=tasks.find(t=>t.id===draggingId&&!t.trash),next=Number(b.dataset.view);
 clearDrag();
 if(!task||task.state===next||!await flush())return;
 selected=task;card();
 change('state',next);
 if(await flush()){
  list();status('Задача № '+task.number+' → '+states[next]);
 }else card();
};
function options(values,value){
 return values.map((v,i)=>`<option value="${i}" ${i===value?'selected':''}>${esc(v)}</option>`).join('');
}
function inside(id,root){
 while(id){
  if(id===root)return true;
  id=cats.find(c=>c.id===id)?.parent;
 }
 return false;
}
function personOptions(value){
 return people.map(p=>`<option value="${p.id}" ${value===p.id?'selected':''}>${esc(p.name)}</option>`).join('');
}
function catOptions(value,exclude){
 return tree.filter(c=>!exclude||!inside(c.id,exclude)).map(c=>
 `<option value="${c.id}" ${value===c.id?'selected':''}>${'　'.repeat(c.depth)}${esc(c.name)}</option>`).join('');
}
function history(t){
 return sharedTasks.events(t)+`<div class="sub">Создана ${stamp(t.created)}<br>Изменена ${stamp(t.modified)}${t.closed?'<br>Закрыта '+stamp(t.closed):''}</div>`+
 t.history.slice().reverse().map(e=>`<div class="event">${stamp(e.at)}　${e.trash?'В корзине':states[e.state]}</div>`).join('');
}
function card(){
 // Фоновое обновление задач не должно уничтожить незаписанный черновик.
 if(kanban?.draft)return;
 const t=selected,box=$('detail');
 box.scrollTop=0;
 if(!t){box.innerHTML='<div class="cap">Карточка задачи</div><p class="sub">Выберите карточку для редактирования.</p>';return}
 box.innerHTML=`<div class="row"><div class="cap">${t.deal?'Сделка':'Задача'} № ${t.number}</div>
 ${t.trash?'':'<button class="fav" data-action="star" title="Избранное">'+(t.star?'★ В избранном':'☆ В избранное')+'</button>'}</div>`+
 (t.trash?`<h2>${esc(t.name)}</h2><p>${states[t.state]}</p><button class="primary" data-action="trash">Восстановить</button>`:
 `<div class="editTask"></div><div class="row taskActions"><button class="primary" data-action="close">${t.state<5?'Завершить':'Вернуть в работу'}</button><button data-action="trash">В корзину</button></div>
 ${t.state===5?'<button data-action="summary">Создать заметку с итогом</button>':''}`);
 if(!t.trash){
  taskForm(box.querySelector('.editTask'),t,change);objects.panel(box,t.id);
  if(t.shared){
   box.querySelector('[data-action=close]').remove();
   box.querySelector('[data-action=trash]').textContent='В локальную корзину'
  }
 }
}

// Сохраняем изменения последовательно, чтобы запоздавший ответ не затёр новый ввод.
async function flush(){
 clearTimeout(timer);
 if(writing){if(!await writing)return false}
 if(!dirty)return true;
 const t=selected;
 if(!t.name.trim()){status('Введите название или нажмите Esc для отмены правок',true);return false}
 if(t.shared&&t.needsSync){
  try{sharedTasks.enqueue(t);delete t.needsSync}
  catch(err){status(String(err),true);return false}
 }
 dirty=false;
 const wasCompleting=t.state===5&&!t.closed&&!t.trash;
 writing=invoke('write_task',{id:t.id,revision:t.revision,fields:{...t}}).then(saved=>{
  if(dirty){
   for(const k of ['revision','modified','closed','deleted','history'])t[k]=saved[k];
  }else Object.assign(t,saved);
  if(!testingMode&&saved.state===5&&wasCompleting)desk.enqueue(saved.notify,saved.methods,'Завершено · '+saved.name+'\n'+saved.result,saved.id+':'+saved.revision).catch(e=>status(String(e),true));
  if(!testingMode&&saved.state===5&&saved.history.at(-1)?.state===5&&wasCompleting&&!document.querySelector('dialog[open]'))summaryNote(saved);
  status(dirty?'Сохранение…':'Сохранено на этом компьютере');
  if($('events'))$('events').innerHTML=history(t);
  if(!draggingId)list(true);
  return true;
 }).catch(e=>{dirty=true;status(String(e),true);return false}).finally(()=>writing=null);
 if(!await writing)return false;
 return !dirty||flush();
}
function change(k,v){
 selected[k]=v;
 if(selected.shared&&['name','state','priority','requester','assignee','due','description','rich','wait','result','attachments'].includes(k)){
  if(k==='state')selected.shared.phase=sharedTasks.phaseFor(v);
  selected.needsSync=true
 }
 dirty=true;
 status('Сохранение…');
 clearTimeout(timer);
 timer=setTimeout(flush,450);
}
// Формируем итог отдельной записью, чтобы не менять существующие заметки.
function summaryNote(t){
 agenda.modal('Заметка с итогом',`<label>Название<input name="title" maxlength="200" required value="${esc(('Итог · '+t.name).slice(0,200))}"></label><label>Итог<textarea rows="5" name="result" required>${esc(t.result||t.description)}</textarea></label>`,async v=>{
  const body=['Задача № '+t.number+' · '+t.name,v.result,...(t.notify.length?['Оповестить: '+t.notify.map(personName).join(', ')]:[])].map(text=>({tag:'p',children:[text]}));
  const saved=await invoke('write_note',{edit:{title:v.title,cat:t.cat,revision:0,body,trash:false}});
  notes.accept(saved);status('Итог сохранён в «Данные»')
 },'Создать');
}
$('detail').onclick=async e=>{
 const share=e.target.closest('button')?.dataset.share;
 if(share){
  if(selected&&await flush())sharedTasks.action(selected,share).catch(err=>status(String(err),true));
  return
 }
 const action=e.target.closest('button')?.dataset.action;
 if(!action||!await flush()||!selected)return;
 const t=selected;

 if(action==='summary')return summaryNote(t);
 if(action==='close')change('state',t.state<5?5:2);
 else change(action,!t[action]);
 if(!await flush())return;
 if(action==='trash'&&!t.trash)view=new Set([t.state]);
 list();
};
$('items').onclick=async e=>{
 const id=e.target.closest('tr[data-task]')?.dataset.task;
 if(!id||!await flush())return;
 selected=tasks.find(t=>t.id===id);
 list();
};
$('rows').onkeydown=e=>{
 if(e.key==='Enter'||e.key===' '){e.preventDefault();e.target.click()}
};
$('quick').onsubmit=async e=>{
 e.preventDefault();
 const name=$('titleInput').value.trim();
 if(!name||!ready||!await flush())return;
 const form=$('quick');
 if(form.inert)return;
 form.inert=true;
 try{await createTask(newFields(name))}catch(e){status(String(e),true)}
 finally{form.inert=false;$('titleInput').focus()}
};
$('add').onclick=newTaskWindow;
async function filter(next){
 if(!await flush())return;
 // null означает все статусы, пустое множество — ни одного.
 if(next==='trash'&&kanban&&!kanban.close())return;
 if(next==='trash')view=view==='trash'?null:'trash';
 else{
  const chosen=view==='trash'?new Set():view||new Set(states.keys());
  if(chosen.has(next))chosen.delete(next);else chosen.add(next);
  view=chosen.size===states.length?null:chosen
 }
 localFilter='';
 list();
}
$('filters').onclick=e=>{
 const b=e.target.closest('button');
 if(b)return filter(Number(b.dataset.view));
};
$('bin').onclick=()=>notes.active()?notes.trash():filter('trash');
async function directory(mode,id=''){
 if(!ready||!await flush()||!await notes.finish())return;
 persons=mode;
 $('treePanel').hidden=persons;
 $('choiceLabel').hidden=!persons;
 if(!persons)$('tree').innerHTML=branch(null);
 $('dirTitle').textContent=persons?'Исполнители':'Категории';
 $('catChoice').innerHTML='<option value="">＋ '+(persons?'Новый исполнитель':'Новая категория')+'</option>'+
 (persons?personOptions(id):catOptions(id));
 $('parentLabel').hidden=persons;
 fillCategory();$('categories').showModal();
}
$('matches').onclick=e=>{
 const b=e.target.closest('button');
 if(b?.dataset.jump)return agenda.open(b.dataset.jump,b.dataset.id);
 if(b?.dataset.note)return notes.open(b.dataset.note);
 if(b){if(b.dataset.kind==='person')desk.contact(b.dataset.id);else desk.categories(b.dataset.id)}
};
function branch(parent){
 return cats.filter(c=>c.parent===parent).map(c=>{
  const children=branch(c.id);
  const title=`<button type="button" data-cat="${c.id}">${esc(c.name)}</button>`;
  return children?`<details open><summary>${title}</summary><div>${children}</div></details>`:`<div class="leaf">${title}</div>`;
 }).join('');
}
$('tree').onclick=e=>{
 const id=e.target.closest('[data-cat]')?.dataset.cat;
 if(!id)return;
 e.preventDefault();$('catChoice').value=id;fillCategory();
};
$('newCat').onclick=()=>{
 const current=$('catChoice').value;
 $('catChoice').value='';fillCategory();
 if([...$('parent').options].some(o=>o.value===current))$('parent').value=current;
 $('catName').focus();
};
function fillCategory(){
 const c=(persons?people:cats).find(x=>x.id===$('catChoice').value);
 $('catName').value=c?.name||'';
 for(const b of $('tree').querySelectorAll('button'))b.classList.toggle('active',c?.id===b.dataset.cat);
 $('catName').disabled=persons&&c===people[0];
 $('catForm').querySelector('.primary').disabled=$('catName').disabled;
 $('parent').innerHTML='<option value="">Верхний уровень</option>'+catOptions(c?.parent,c?.id);
 if(!persons){
  const depth=tree.find(x=>x.id===c?.id)?.depth??0;
  const height=c?Math.max(...tree.filter(x=>inside(x.id,c.id)).map(x=>x.depth-depth)):0;
  for(const opt of [...$('parent').options]){
   const p=tree.find(x=>x.id===opt.value);
   if(p&&p.depth+height>=4)opt.remove();
  }
 }
 $('parent').disabled=persons||c===cats[0];
 $('remove').hidden=!c||c===(persons?people[0]:cats[0]);
 $('catError').textContent='';
}
async function category(remove){
 const id=$('catChoice').value||null;
 try{
  $('catForm').inert=true;
  const args={id,name:$('catName').value.trim(),remove};
  if(persons)people=await invoke('person',args);
  else{
   cats=await invoke('category',{...args,parent:$('parent').value||null});
   tree=ordered();
  }
  redrawFilters();$('categories').close();
  list();await notes.refresh();status('Справочник сохранён');
 }catch(e){$('catError').textContent=String(e)}
 finally{$('catForm').inert=false}
}
$('catChoice').onchange=fillCategory;
$('catForm').onsubmit=e=>{e.preventDefault();category(false)};
$('remove').onclick=()=>category(true);
$('cancel').onclick=()=>$('categories').close();
// Внутренний отбор списка не должен скрывать совпадения из других разделов.
let localFilter='';
const lookup=globalSearch(),updates=updatePanel();
$('retry').onclick=async()=>{if(await flush())list()};
document.addEventListener('keydown',e=>{
 if(document.querySelector('dialog[open]'))return;
 if(e.ctrlKey&&e.code==='KeyF'){e.preventDefault();$('query').focus();$('query').select();return}
 if(assistant.active()||desk.active())return;
 if(agenda.active())return agenda.key(e);
 if(notes.active())return notes.key(e);
 if(e.code==='Escape'&&dirty&&!writing&&!$('categories').open){
  clearTimeout(timer);
  invoke('load').then(p=>{tasks=p.tasks;selected=tasks.find(t=>t.id===selected?.id);dirty=false;list();status('Несохранённые изменения отменены')});
  return;
 }
 if(!e.ctrlKey||$('categories').open)return;
 if(['KeyN','KeyF','KeyS'].includes(e.code)){
  e.preventDefault();
  if(e.code==='KeyN'&&kanban)kanban.add();
  else if(e.code==='KeyS')flush();
  else $(e.code==='KeyN'?'titleInput':'query').focus();
 }
});
async function start(){
 document.querySelector('main').inert=true;
 try{
  const win=window.__TAURI__.window.getCurrentWindow();
  await win.onCloseRequested(async e=>{
   e.preventDefault();
   // Не прерываем копирование посередине файла при закрытии окна.
   if(profileBusy||desk.busy()||!await assistant.finish())return;
   if(notes.busy()){status('Дождитесь окончания копирования файлов');return}
   if($('quick').inert||$('catForm').inert)return;
   await desk.finishDraft();
   if(await agenda.finish()&&await flush()&&await notes.finish())await win.destroy();
  });
  const profile=await invoke('load');
  if(restoreView(profile))return;
  columnLayout.load(profile.self_test);
  await records.init();await services.init();await desk.init();
  await notes.init(profile);
  testingMode=profile.self_test;
  tasks=profile.tasks;people=profile.people;cats=profile.categories;tree=ordered();redrawFilters();
  await agenda.init(profile.self_test);
  await objects.init();await dataAI.init();
  await desk.migrate(agenda.mail.previousContacts());
  await agenda.mail.migrated();
  agenda.mail.schedule();
  list();
  ready=true;
  document.querySelector('main').inert=false;
  status(profile.recovered.length?'Восстановлено из копий: '+profile.recovered.join(', '):'Локальный профиль · '+tasks.length+' задач');
  if(!profile.self_test){desk.autoConnect();updates.check(true);desk.transport.start()}
  if(profile.self_test){
   try {if(profile.test_port&&profile.test_phase?.startsWith('inventory:')){await testInventory(profile);await invoke('finish_test',{message:'OK'});return}await smoke();await notes.test();await lookup.test();await agenda.test();await assistant.test();await desk.test();await work.test();await services.test();await records.test();await dataAI.test();if(profile.test_port)await testInternal(profile.test_port,profile.test_phase);await invoke('finish_test',{message:'OK'})}
   catch(e){await invoke('finish_test',{message:String(e)+' '+(e.stack||'')})}
   return;
  }
  if(!tasks.length)$('titleInput').focus();
  let day=date();
  setInterval(()=>{if(date()!==day){day=date();list(true)}},30000);
 }catch(e){
  $('items').innerHTML='<h2>Профиль не открыт</h2><p>'+esc(e)+'</p>';
  status('Ошибка запуска',true)
 }
}
// Exercise the real WebView and IPC only in the isolated --self-test profile.
async function smoke(){
 const check=(v,step)=>{if(!v)throw Error(step+' '+$('notice').textContent)};
 const event=target=>({target,preventDefault(){}});
 const action=k=>$('detail').onclick(event(document.querySelector('[data-action="'+k+'"]')));
 if(tasks.length){
  // Проверяем отдельно новую задачу из письма и прежние сценарии работы с задачами.
  const fromMail=tasks.filter(t=>t.name==='Задача из письма');
  check(fromMail.length&&fromMail.every(t=>!t.trash&&t.state===0&&t.description.endsWith('Проверить ответ')),'mail task restart');
  // Задача из нового сценария подтверждается через общий план и должна пережить перезапуск.
  const fromMission=tasks.filter(t=>t.name==='Проверка поручения по переписке');
  check(fromMission.length&&fromMission.every(t=>!t.trash&&t.state===0&&cats.some(c=>c.id===t.cat)),'mission task restart');
  const fromMessages=tasks.filter(t=>t.name==='Задача по сообщению');
  check(fromMessages.length&&fromMessages.every(t=>!t.trash&&t.description.includes('Тест входящего')&&t.description.includes('Источник ·')),'message task restart');
  // Проверяем сохранённый этап сделки и адреса контакта из одного подтверждённого плана.
  const deals=tasks.filter(t=>t.name.startsWith('Карточка ')&&t.deal&&!t.bitrixId);
  check(deals.length&&deals.every(t=>!t.trash&&t.crmStage==='Переговоры'&&people.some(p=>p.name===t.name&&p.routes.phone&&p.routes.email===t.name.slice(9)+'@example.invalid')),'deal and contact restart');
  check(tasks.filter(t=>!deals.includes(t)&&!fromMessages.includes(t)&&!fromMission.includes(t)&&!fromMail.includes(t)&&!t.bitrixId).every(t=>t.shared?t.state===5&&t.shared.phase==='accepted'&&t.shared.history.length>=5:t.state===2&&!t.trash&&t.star&&t.description==='Проверка'),'restart');
 }
 $('titleInput').value='Tauri <test>';

 // На повторном запуске создаём ту же тестовую карточку через панель доски.
 if(tasks.length){
  await openKanban();await kanban.add();
  const field=$('detail').querySelector('[data-key=name]');
  field.value=$('titleInput').value;field.dispatchEvent(new Event('input',{bubbles:true}));
  await $('detail').querySelector(':scope > .row .primary').onclick();
  check(!kanban.draft&&$('kanban').querySelector('[aria-pressed=true]')?.dataset.id===selected.id,'kanban create');
  kanban.close();
  check($('titleInput').value==='Tauri <test>','kanban preserves quick input');
  $('titleInput').value=''
 }else await $('quick').onsubmit(event($('quick')));
 check(selected?.assignee===people[0].id&&$('items').innerText.includes('<test>'),'create');
 const id=selected.id;
 check(selected.due===date(5)&&compare({...selected,priority:2},selected)<0,'default deadline and priority');
 await testBitrixBoard(check,id);
 const dueInput=$('detail').querySelector('[data-key=due]');
 dueInput.focus();dueInput.dispatchEvent(new Event('change',{bubbles:true}));await flush();
 check(document.activeElement===dueInput,'date focus');
 const description=document.querySelector('[data-key=description]');
 description.innerHTML='<b>Проверка</b>';description.dispatchEvent(new Event('input',{bubbles:true}));
 // Проверяем настоящую вставку и повторное чтение PNG из тестового профиля.
 const selection=getSelection(),range=document.createRange(),clip=new DataTransfer();
 description.focus();range.selectNodeContents(description);range.collapse(false);
 selection.removeAllRanges();selection.addRange(range);
 const png=await new Promise(ok=>document.createElement('canvas').toBlob(ok));
 clip.items.add(new File([png],'test.png',{type:'image/png'}));
 await description.onpaste({preventDefault(){},clipboardData:clip});
 check(await flush(),'save task image');
 const rich=(await invoke('load')).tasks.find(t=>t.id===id).rich;
 check(rich.includes('data-image=')&&rich.includes('<b>Проверка</b>')&&!rich.includes('blob:'),'rich task');
 check((await invoke('load_image',{id:description.querySelector('img').dataset.image})).byteLength>0,'task image');
 await action('star');
 await action('close');
 view=new Set([5]);list();
 selected=tasks.find(t=>t.id===id);list();
 check(selected?.closed,'close');
 await action('trash');
 view='trash';list();
 check(selected?.deleted,'delete');
 await action('trash');
 await action('close');
 const saved=(await invoke('load')).tasks.find(t=>t.id===id);
 check($('filters').children.length===7,'status filters');
 view=null;await filter(0);await filter(1);
 check(view.size===5&&!view.has(0)&&!view.has(1),'multiple states');
 await filter(1);await filter(0);
 await $('activeTasks').onclick();
 check(view.size===5&&!view.has(5)&&!view.has(6)&&!$('categoryFilter').value,'active tasks');view=null;list();
 await newTaskWindow();check($('newTask').querySelector('[data-key=requester]').value===people[0].id,'full form');
 const dlg=$('newTask'),height=dlg.offsetHeight;
 dlg.querySelector('[data-key=name]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 check(dlg.open&&document.activeElement.dataset.key==='requester','enter navigation');
 for(const tab of ['notify','result','files','history','task']){
  dlg.querySelector('[data-page='+tab+']').click();
  check(dlg.offsetHeight===height&&!dlg.querySelector('[data-tab='+tab+']').hidden,'task tab '+tab)
 }
 dlg.close();
 localFilter='Проверка';list();
 check($('items').querySelector('[data-task]'),'global search');
 localFilter='';view=null;list();
 const toggle=$('collapse'),before=$('left').hidden;
 toggle.click();check($('left').hidden!==before,'collapse');toggle.click();
 const handle=document.querySelectorAll('.split')[1];
 const previous=localStorage.getItem('pim.taskPanels');
 const width=handle.width;
 handle.onkeydown({key:width===handle.maximum?'ArrowRight':'ArrowLeft',preventDefault(){}});
 check(handle.width!==width,'resize');
 handle.ondblclick();
 check(handle.width>=handle.minimum&&handle.width<=handle.maximum,'reset width');
 if(previous===null)localStorage.removeItem('pim.taskPanels');
 else localStorage.setItem('pim.taskPanels',previous);
 people=await invoke('person',{id:null,name:'Test '+id,remove:false,routes:{}});redrawFilters();
 const personId=people.at(-1).id;
 check(personId!==people[0].id,'new person');
 card();
 $('detail').querySelector('[data-page=notify]').click();
 $('taskNotify').querySelector('[data-invite]').click();await flush();
 const method=$('taskNotify').querySelector('[data-method]');
 method.value='local';method.dispatchEvent(new Event('change',{bubbles:true}));await flush();
 const savedRecipients=(await invoke('load')).tasks.find(t=>t.id===id);
 check(savedRecipients.notify.includes(people[0].id)&&savedRecipients.methods[people[0].id]==='local','notify list');
 $('detail').querySelector('[data-page=files]').click();
 const filesInput=$('detail').querySelector('[data-tab=files] input');
 const payload=new DataTransfer();payload.items.add(new File(['abc'],'test.txt'));
 filesInput.files=payload.files;await filesInput.onchange({target:filesInput});
 const part=(await invoke('load')).tasks.find(t=>t.id===id).attachments[0];
 check(part.name==='test.txt'&&(await invoke('get_part',{id:part.id})).byteLength===3,'task attachment');
 $('requesterFilter').value=personId;list();check(!$('rows').children.length,'requester filter');
 $('requesterFilter').value='';list();
 selected=tasks.find(t=>t.id===id);
 change('assignee',personId);check(await flush(),'assign');
 localFilter='Test '+id;list();
 check($('items').querySelector('[data-task]')&&$('matches').children.length===1,'person search');
 localFilter='';redrawFilters();
 $('assigneeFilter').value=personId;
 $('categoryFilter').value=cats[0].id;
 list();
 check($('rows').children.length===1&&selected.id===id,'combined filters');
 $('assigneeFilter').value=people[0].id;list();
 check(!$('rows').querySelector('[data-task="'+id+'"]'),'exclude other assignees');
 await $('resetFilters').onclick();
 selected=tasks.find(t=>t.id===id);card();
 await directory(false);
 check(!$('treePanel').hidden&&$('tree').querySelector('[data-cat]'),'category tree');
 $('categories').close();
 const original=cats;
 try{
  cats=[...original,{id:'branch',parent:cats[0].id,name:'branch'},{id:'child',parent:'branch',name:'child'}];
  tree=ordered();redrawFilters();
  selected.cat='child';
  $('categoryFilter').value='branch';list();
  check($('rows').children.length===1&&selected.id===id,'subcategories');
 }finally{
  tasks.find(t=>t.id===id).cat=original[0].id;
  cats=original;tree=ordered();redrawFilters();list();
 }
 change('assignee',people[0].id);check(await flush(),'unassign');
 people=await invoke('person',{id:personId,name:'',remove:true});
 redrawFilters();localFilter='';view=null;list();
 const tr=$('rows').querySelector('[data-task="'+id+'"]');
 const transfer=new DataTransfer();
 const drag=target=>({target,dataTransfer:transfer,preventDefault(){}});
 $('rows').ondragstart(drag(tr));
 const target=$('filters').children[3];
 $('filters').ondragover(drag(target));
 check(target.classList.contains('drop-target'),'drag target');
 await $('filters').ondrop(drag(target));
 check((await invoke('load')).tasks.find(t=>t.id===id).state===3,'drop');
 change('state',2);await flush();
 await $('columns').onclick(event(document.querySelector('[data-sort=number]')));
 check(sortKey==='number'&&direction===1,'ascending');
 await $('columns').onclick(event(document.querySelector('[data-sort=number]')));
 check(direction===-1,'descending');
 columnLayout.test(check);
 check(saved.state===2&&!saved.trash&&saved.star&&saved.description==='Проверка'&&saved.history.length===5,'restore');
}
let testingMode=false;
const objects=objectLinks();
const records=recordWorkspace(),services=serviceWorkspace(),desk=desktopWorkspace();
start();
