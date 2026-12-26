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
function compare(a,b){
 switch($('sort').selectedIndex){
 case 0:return (a.due||'z').localeCompare(b.due||'z')||b.priority-a.priority||b.number-a.number;
 case 1:return b.priority-a.priority||b.number-a.number;
 case 3:return b.modified-a.modified||b.number-a.number;
 case 4:return b.created-a.created||b.number-a.number;
 default:return b.number-a.number;
 }
}
function row(t){
 const day=!t.due?'Без срока':t.due===date()?'Сегодня':t.due===date(1)?'Завтра':t.due===date(-1)?'Вчера':t.due.split('-').reverse().join('.');
 return `<button data-task="${t.id}" class="item ${selected===t?'selected':''}">
 <div><b>${t.star?'★ ':''}${esc(t.name)}</b>
 <div class="sub">${esc(personName(t.assignee))} · ${esc(catName(t.cat))} · № ${t.number}
 ${t.priority===2?'<strong class="strong"> ↑ Высокий</strong>':''}</div></div>
 <span class="tag t${[2,1,0,2,1,3,3][t.state]}">${states[t.state]}</span>
 <time class="${late(t)?'late':''}">${day}</time></button>`;
}
function list(keep=false){
 const q=$('query').value.trim().toLowerCase();
 const all=tasks.filter(t=>!t.trash);
 const matches=s=>s.toLowerCase().includes(q);
 const rows=(q?all.filter(t=>matches([t.number,t.name,t.description,t.result,t.wait,t.due,states[t.state],
  catName(t.cat),personName(t.assignee)].join(' '))):view==='trash'?tasks.filter(t=>t.trash):
  all.filter(t=>view===null||t.state===view)).sort(compare);
 $('matches').innerHTML=q?[...people,...cats].filter(o=>matches(o.name)).map(o=>{
  const person=people.includes(o);
  return `<button data-kind="${person?'person':'cat'}" data-id="${o.id}">${person?'Исполнитель':'Категория'} · ${esc(o.name)}</button>`;
 }).join(''):'';
 $('filters').innerHTML=states.map((s,i)=>`<button class="${!q&&view===i?'active':''}" data-view="${i}">${s}<span>${all.filter(t=>t.state===i).length}</span></button>`).join('');
 $('bin').classList.toggle('active',!q&&view==='trash');
 const old=selected;
 if(!keep&&!rows.includes(selected))selected=rows[0]||null;
 $('items').innerHTML=rows.map(row).join('')||`<div class="empty"><h2>${tasks.length?'Нет подходящих задач':'Первая задача'}</h2>${tasks.length?'Измените фильтры или добавьте задачу.':'Введите название выше и нажмите Enter. Категорию можно выбрать позже.'}</div>`;
 if(!keep||old!==selected)card();
}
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
 field('name','Название')+`<div class="row"><label>Исполнитель<select data-key="assignee">${personOptions(t.assignee)}</select></label>
 <label>Категория<select data-key="cat">${catOptions(t.cat)}</select></label></div>
 <div class="row">${field('state','Статус',states)}${field('priority','Приоритет',levels)}</div>
 <label>Крайний срок<input type="date" min="0001-01-01" max="9999-12-31" data-key="due" value="${esc(t.due)}"></label>`+
 field('description','Описание')+(t.state===4?field('wait','Чего ждём'):'')+field('result',t.state===6?'Причина отмены':'Результат')+
 `<button class="primary" data-action="close">${t.state<5?'Завершить':'Вернуть в работу'}</button>
 <button data-action="trash">В корзину</button>`)+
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
 writing=invoke('write_task',{id:t.id,revision:t.revision,fields:{...t}}).then(saved=>{
  if(dirty){
   for(const k of ['revision','modified','closed','deleted','history'])t[k]=saved[k];
  }else Object.assign(t,saved);
  status(dirty?'Сохранение…':'Сохранено на этом компьютере');
  if($('events'))$('events').innerHTML=history(t);
  list(true);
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
 const el=e.target,k=el.dataset.key;
 if(!k||el.tagName==='TEXTAREA')return;
 if(!el.validity.valid){el.reportValidity();return}
 change(k,['cat','due','assignee'].includes(k)?el.value:Number(el.value));
 if(await flush()){
  if(k==='state'&&typeof view==='number')view=selected.state;
  list();
 }
};
$('detail').onclick=async e=>{
 const action=e.target.closest('button')?.dataset.action;
 if(!action||!await flush()||!selected)return;
 const t=selected;
 if(action==='close')change('state',t.state<5?5:2);
 else change(action,!t[action]);
 if(!await flush())return;
 if(action==='trash'&&!t.trash)view=t.state;
 list();
};
$('items').onclick=async e=>{
 const id=e.target.closest('button')?.dataset.task;
 if(!id||!await flush())return;
 selected=tasks.find(t=>t.id===id);
 list();
};
$('quick').onsubmit=async e=>{
 e.preventDefault();
 const name=$('titleInput').value.trim();
 if(!name||!ready||!await flush())return;
 const form=$('quick');
 if(form.inert)return;
 form.inert=true;
 const fields={name,assignee:people[0].id,cat:cats[0].id,
 state:0,priority:1,due:'',description:'',result:'',wait:'',star:false,trash:false};
 try{
  selected=await invoke('write_task',{id:null,revision:0,fields});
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
$('bin').onclick=()=>filter('trash');
async function directory(mode,id=''){
 if(!ready||!await flush())return;
 persons=mode;
 $('dirTitle').textContent=persons?'Исполнители':'Категории';
 $('catChoice').innerHTML='<option value="">＋ '+(persons?'Новый исполнитель':'Новая категория')+'</option>'+
 (persons?personOptions(id):catOptions(id));
 $('parentLabel').hidden=persons;
 fillCategory();$('categories').showModal();
}
$('people').onclick=()=>directory(true);
$('manage').onclick=()=>directory(false);
$('matches').onclick=e=>{
 const b=e.target.closest('button');
 if(b)directory(b.dataset.kind==='person',b.dataset.id);
};
function fillCategory(){
 const c=(persons?people:cats).find(x=>x.id===$('catChoice').value);
 $('catName').value=c?.name||'';
 $('catName').disabled=persons&&c===people[0];
 $('catForm').querySelector('.primary').disabled=$('catName').disabled;
 $('parent').innerHTML='<option value="">Верхний уровень</option>'+catOptions(c?.parent,c?.id);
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
  $('categories').close();
  list();status('Справочник сохранён');
 }catch(e){$('catError').textContent=String(e)}
 finally{$('catForm').inert=false}
}
$('catChoice').onchange=fillCategory;
$('catForm').onsubmit=e=>{e.preventDefault();category(false)};
$('remove').onclick=()=>category(true);
$('cancel').onclick=()=>$('categories').close();
$('query').oninput=$('sort').onchange=async()=>{if(ready&&await flush())list()};
$('retry').onclick=async()=>{if(await flush())list()};
document.addEventListener('keydown',e=>{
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
   if($('quick').inert||$('catForm').inert)return;
   if(await flush())await win.destroy();
  });
  const profile=await invoke('load');
  tasks=profile.tasks;people=profile.people;cats=profile.categories;tree=ordered();
  list();
  ready=true;
  document.querySelector('main').inert=false;
  status(profile.recovered.length?'Восстановлено из копий: '+profile.recovered.join(', '):'Локальный профиль · '+tasks.length+' задач');
  if(profile.self_test){
   try {await smoke();await invoke('finish_test',{message:'OK'})}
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
 await directory(true);
 $('catChoice').value='';fillCategory();
 $('catName').value='Test '+id;await category(false);
 const personId=people.at(-1).id;
 check(personId!==people[0].id,'new person');
 selected=tasks.find(t=>t.id===id);
 change('assignee',personId);check(await flush(),'assign');
 $('query').value='Test '+id;list();
 check($('items').querySelector('[data-task]')&&$('matches').children.length===1,'person search');
 change('assignee',people[0].id);check(await flush(),'unassign');
 people=await invoke('person',{id:personId,name:'',remove:true});
 check(saved.state===2&&!saved.trash&&saved.star&&saved.description==='Проверка'&&saved.history.length===5,'restore');
}
start();
