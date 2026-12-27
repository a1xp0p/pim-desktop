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
 return cats.filter(c=>c.parent===parent).flatMap(c=>[{...c,depth},...ordered(c.id,depth+1)]);
}
const catName=id=>cats.find(c=>c.id===id)?.name||'Все категории';
function late(t){return t.state<5 && t.due && t.due<date()}
const columnLayout=setupColumns(()=>list(true),message=>status(message,true));
let sortKey='due', direction=1, draggingId='';
const collator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
function sortValue(t){
 if(sortKey==='assignee')return personName(t.assignee);
 if(sortKey==='cat')return catName(t.cat);
 return t[sortKey];
}
function compare(a,b){
 const x=sortValue(a),y=sortValue(b);
 if(sortKey==='due'&&(!x||!y)&&x!==y)return x?-1:1;
 return direction*(typeof x==='number'?x-y:collator.compare(x,y))||b.number-a.number;
}
function redrawFilters(){
 const a=$('assigneeFilter'),c=$('categoryFilter'),prevA=a.value,prevC=c.value;
 a.innerHTML='<option value="">Все исполнители</option>'+personOptions(prevA);
 c.innerHTML='<option value="">Все категории</option>'+catOptions(prevC);
}
function row(t){
 const day=!t.due?'—':t.due===date()?'Сегодня':t.due===date(1)?'Завтра':t.due===date(-1)?'Вчера':t.due.split('-').reverse().join('.');
 const cells={
  number:esc(t.number),name:(t.star?'★ ':'')+esc(t.name),
  state:`<span class="tag t${[2,1,0,2,1,3,3][t.state]}">${states[t.state]}</span>`,
  due:day,assignee:esc(personName(t.assignee)),cat:esc(catName(t.cat)),
  priority:levels[t.priority],created:stamp(t.created),modified:stamp(t.modified)
 };
 const html=columnLayout.visible.map(c=>{
  const style=c.key==='due'&&late(t)?'late':c.key==='priority'&&t.priority===2?'strong':'';
  return `<td title="${esc(c.key==='state'?states[t.state]:c.key==='cat'?catName(t.cat):c.key==='assignee'?personName(t.assignee):c.key==='priority'?levels[t.priority]:c.key==='modified'||c.key==='created'?stamp(t[c.key]):t[c.key])}" data-col="${c.key}" class="${style}">${cells[c.key]}</td>`;
 }).join('');
 return `<tr tabindex="0" draggable="${!t.trash}" data-task="${t.id}" class="${selected===t?'selected':''}">${html}</tr>`;
}
function list(keep=false){
 desk.taskTree();
 const q=$('query').value.trim().toLowerCase();
 const by=$('assigneeFilter').value,cat=$('categoryFilter').value;
 const matches=s=>s.toLowerCase().includes(q);
 const visible=tasks.filter(t=>(!by||t.assignee===by)&&(!cat||inside(t.cat,cat))&&
 (!q||matches([t.number,t.name,t.description,t.result,t.wait,t.due,states[t.state],catName(t.cat),personName(t.assignee)].join(' '))));
 const all=visible.filter(t=>!t.trash);
 const rows=(!q&&view==='trash'?visible.filter(t=>t.trash):all.filter(t=>q||view===null||t.state===view)).sort(compare);
 $('resetFilters').disabled=!by&&!cat;
 $('matches').innerHTML=q?[...people,...cats].filter(o=>matches(o.name)).map(o=>{
  const person=people.includes(o);
  return `<button data-kind="${person?'person':'cat'}" data-id="${o.id}">${person?'Контакт':'Категория'} · ${esc(o.name)}</button>`;
 }).join(''):'';
 if(q){notes.searchLinks(q);agenda.links(q)}
 $('filters').innerHTML=states.map((s,i)=>`<button class="${!q&&view===i?'active':''}" data-view="${i}">${s}<span>${all.filter(t=>t.state===i).length}</span></button>`).join('');
 $('bin').classList.toggle('active',!q&&view==='trash');
 const old=selected;
 if(!keep&&!rows.includes(selected))selected=rows[0]||null;
 columnLayout.render(sortKey,direction);
 $('rows').innerHTML=rows.map(row).join('');
 $('empty').hidden=rows.length>0;
 $('empty').textContent=tasks.length?'Нет подходящих задач. Измените отбор.':'Введите название новой задачи выше и нажмите Enter.';
 if(!keep||old!==selected)card();
}
$('columns').onclick=async e=>{
 const key=e.target.closest('button')?.dataset.sort;
 if(!key||!await flush())return;
 direction=key===sortKey?-direction:1;
 sortKey=key;list();$('items').scrollTop=0;
};
$('assigneeFilter').onchange=$('categoryFilter').onchange=async()=>{
 if(await flush()){list();$('items').scrollTop=0}
};
$('resetFilters').onclick=async()=>{
 if(!await flush())return;
 $('assigneeFilter').value=$('categoryFilter').value='';list();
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
 return `<div class="sub">Создана ${stamp(t.created)}<br>Изменена ${stamp(t.modified)}${t.closed?'<br>Закрыта '+stamp(t.closed):''}</div>`+
 t.history.slice().reverse().map(e=>`<div class="event">${stamp(e.at)}　${e.trash?'В корзине':states[e.state]}</div>`).join('');
}
function card(){
 const t=selected,box=$('detail');
 box.scrollTop=0;
 if(!t){box.innerHTML='<div class="cap">Карточка задачи</div><p class="sub">Выберите задачу в списке для редактирования.</p>';return}
 const field=(k,s,values)=>`<label>${s}${values?
 `<select data-key="${k}">${options(values,t[k])}</select>`:
 `<textarea data-key="${k}" rows="${k==='description'?4:2}" ${k==='name'?'maxlength="200" required':''}>${esc(t[k])}</textarea>`}</label>`;
 box.innerHTML=`<div class="row"><div class="cap">Задача № ${t.number}</div>
 ${t.trash?'':'<button class="fav" data-action="star" title="Избранное">'+(t.star?'★ В избранном':'☆ В избранное')+'</button>'}</div>`+
 (t.trash?`<h2>${esc(t.name)}</h2><p>${states[t.state]}</p><button class="primary" data-action="trash">Восстановить</button>`:
 `<div class="buttons taskTabs"><button class="active" data-page="task">Задача</button><button data-page="notify">Оповестить · ${t.notify.length}</button></div><div id="taskNotify" hidden>${desk.checkList('notify',t.notify)}</div><div id="taskFields">`+field('name','Название')+`<div class="row"><label>Исполнитель<select data-key="assignee">${personOptions(t.assignee)}</select></label>
 <label>Категория<select data-key="cat">${catOptions(t.cat)}</select></label></div>
 <div class="row">${field('state','Статус',states)}${field('priority','Приоритет',levels)}</div>
 <label>Крайний срок<input type="date" min="0001-01-01" max="9999-12-31" data-key="due" value="${esc(t.due)}"></label>`+
 field('description','Описание')+(t.state===4?field('wait','Чего ждём'):'')+field('result',t.state===6?'Причина отмены':'Результат')+
 `<button class="primary" data-action="close">${t.state<5?'Завершить':'Вернуть в работу'}</button>
 ${t.state===5?'<button data-action="summary">Создать заметку с итогом</button>':''}<button data-action="trash">В корзину</button></div>`)+
 `<details><summary>История изменений</summary><div id="events">${history(t)}</div></details>`;
}

// Serialize writes so that a newer edit cannot be overwritten by a slower response.
async function flush(){
 clearTimeout(timer);
 if(writing){if(!await writing)return false}
 if(!dirty)return true;
 const t=selected;
 if(!t.name.trim()){status('Введите название или нажмите Esc для отмены правок',true);return false}
 dirty=false;
 const wasCompleting=t.state===5&&!t.closed&&!t.trash;
 writing=invoke('write_task',{id:t.id,revision:t.revision,fields:{...t}}).then(saved=>{
  if(dirty){
   for(const k of ['revision','modified','closed','deleted','history'])t[k]=saved[k];
  }else Object.assign(t,saved);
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
 dirty=true;
 status('Сохранение…');
 clearTimeout(timer);
 timer=setTimeout(flush,450);
}
$('detail').oninput=e=>{
 const el=e.target,k=el.dataset.key;
 if(!k||el.tagName==='SELECT'||k==='due')return;
 change(k,el.value);
};
$('detail').onchange=async e=>{
 if(e.target.name==='notify'){
  const ids=[...$('taskNotify').querySelectorAll('input:checked')].map(b=>b.value);
  change('notify',ids);$('detail').querySelector('[data-page=notify]').textContent='Оповестить · '+ids.length;await flush();return;
 }
 const el=e.target,k=el.dataset.key;
 if(!k||el.tagName==='TEXTAREA')return;
 if(!el.validity.valid){el.reportValidity();return}
 change(k,['cat','due','assignee'].includes(k)?el.value:Number(el.value));
 if(await flush()){
  if(k==='state'&&typeof view==='number')view=selected.state;
  list();
 }
};
// Формируем итог отдельной записью, чтобы не менять существующие заметки.
function summaryNote(t){
 agenda.modal('Заметка с итогом',`<label>Название<input name="title" maxlength="200" required value="${esc(('Итог · '+t.name).slice(0,200))}"></label><label>Итог<textarea rows="5" name="result" required>${esc(t.result||t.description)}</textarea></label>`,async v=>{
  const body=['Задача № '+t.number+' · '+t.name,v.result,...(t.notify.length?['Оповестить: '+t.notify.map(personName).join(', ')]:[])].map(text=>({tag:'p',children:[text]}));
  const saved=await invoke('write_note',{edit:{title:v.title,cat:t.cat,revision:0,body,trash:false}});
  notes.accept(saved);status('Итог сохранён в «Данные»')
 },'Создать');
}
$('detail').onclick=async e=>{
 const page=e.target.closest('button')?.dataset.page;
 if(page){$('taskFields').hidden=page==='notify';$('taskNotify').hidden=page==='task';$('detail').querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page));return}

 const action=e.target.closest('button')?.dataset.action;
 if(!action||!await flush()||!selected)return;
 const t=selected;
 if(action==='summary')return summaryNote(t);
 if(action==='close')change('state',t.state<5?5:2);
 else change(action,!t[action]);
 if(!await flush())return;
 if(action==='trash'&&!t.trash)view=t.state;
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
 const fields={name,assignee:people[0].id,cat:$('categoryFilter').value||cats[0].id,
 state:0,priority:1,due:'',description:'',result:'',wait:'',star:false,trash:false};
 try{
  selected=await invoke('write_task',{id:null,revision:0,fields});
  if($('assigneeFilter').value!==selected.assignee)$('assigneeFilter').value='';
  tasks.push(selected);view=view===null?null:0;$('query').value='';$('titleInput').value='';
  list();$('items').querySelector('.selected')?.scrollIntoView({block:'nearest'});
  status('Создана задача № '+selected.number);
 }catch(e){status(String(e),true)}
 finally{form.inert=false;$('titleInput').focus()}
};
async function filter(next){
 if(!await flush())return;
 view=view===next?null:next;
 $('query').value='';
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
 if(b){if(b.dataset.kind==='person')desk.contact(b.dataset.id);else directory(false,b.dataset.id)}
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
$('query').oninput=async()=>{if(!ready||assistant.active()||desk.active())return;if(agenda.active())return agenda.search();if(notes.active())return notes.search();if(await flush())list()};
$('retry').onclick=async()=>{if(await flush())list()};
document.addEventListener('keydown',e=>{
 if(document.querySelector('dialog[open]'))return;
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
  if(e.code==='KeyS')flush();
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
   if(desk.busy()||!await assistant.finish())return;
   if(notes.busy()){status('Дождитесь окончания копирования файлов');return}
   if($('quick').inert||$('catForm').inert)return;
   if(await agenda.finish()&&await flush()&&await notes.finish())await win.destroy();
  });
  const profile=await invoke('load');
  columnLayout.load(profile.self_test);
  await services.init();await desk.init();
  await notes.init(profile);
  tasks=profile.tasks;people=profile.people;cats=profile.categories;tree=ordered();redrawFilters();
  testingMode=profile.self_test;
  await agenda.init(profile.self_test);
  await desk.migrate(agenda.mail.previousContacts());
  await agenda.mail.migrated();
  agenda.mail.schedule();
  list();
  ready=true;
  document.querySelector('main').inert=false;
  status(profile.recovered.length?'Восстановлено из копий: '+profile.recovered.join(', '):'Локальный профиль · '+tasks.length+' задач');
  if(profile.self_test){
   try {await smoke();await notes.test();await agenda.test();await assistant.test();await desk.test();await services.test();await invoke('finish_test',{message:'OK'})}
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
  check(tasks.every(t=>t.state===2&&!t.trash&&t.star&&t.description==='Проверка'),'restart');
 }
 $('titleInput').value='Tauri <test>';

 await $('quick').onsubmit(event($('quick')));
 check(selected?.assignee===people[0].id&&$('items').innerText.includes('<test>'),'create');
 const id=selected.id;
 const description=document.querySelector('[data-key=description]');
 description.value='Проверка';
 $('detail').oninput(event(description));
 await action('star');
 await action('close');
 view=5;list();
 selected=tasks.find(t=>t.id===id);list();
 check(selected?.closed,'close');
 await action('trash');
 view='trash';list();
 check(selected?.deleted,'delete');
 await action('trash');
 await action('close');
 const saved=(await invoke('load')).tasks.find(t=>t.id===id);
 check($('filters').children.length===7,'status filters');
 $('query').value='Проверка';list();
 check($('items').querySelector('[data-task]'),'global search');
 $('query').value='';view=null;list();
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
 const notify=$('taskNotify').querySelector('input');notify.checked=true;await $('detail').onchange({target:notify});
 check((await invoke('load')).tasks.find(t=>t.id===id).notify.includes(people[0].id),'notify list');
 selected=tasks.find(t=>t.id===id);
 change('assignee',personId);check(await flush(),'assign');
 $('query').value='Test '+id;list();
 check($('items').querySelector('[data-task]')&&$('matches').children.length===1,'person search');
 $('query').value='';redrawFilters();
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
 redrawFilters();$('query').value='';view=null;list();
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
const services=serviceWorkspace(),desk=desktopWorkspace();
start();
