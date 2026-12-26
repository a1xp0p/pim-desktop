'use strict';
const $ = id => document.getElementById(id);
const invoke = window.__TAURI__.core.invoke;
const states = ['Новая','В работе','Ожидает','Выполнена','Отменена'];
const levels = ['Низкий','Обычный','Высокий'];
const scopes = ['Рабочее','Личное'];
const views = ['Активные','Избранные','Просроченные','Без срока',...states,'Корзина'];
const esc = x => String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const stamp = x => new Date(x*1000).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
function date(n=0){
 const d=new Date(); d.setDate(d.getDate()+n);
 return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
let tasks=[],cats=[],tree=[],group='',view=0,selected=null;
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
function inside(id,root){
 while(id){
  if(id===root)return true;
  id=cats.find(c=>c.id===id)?.parent;
 }
 return !root;
}
function late(t){return t.state<3 && t.due && t.due<date()}
function match(t,v){
 if(v===9)return t.trash;
 if(t.trash)return false;
 switch(v){
  case 0:return t.state<3;
  case 1:return t.star;
  case 2:return late(t);
  case 3:return t.state<3&&!t.due;
  default:return t.state===v-4;
 }
}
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
 <div class="sub"><i class="dot ${t.scope?'home':''}"></i>${scopes[t.scope]} · ${esc(catName(t.cat))} · № ${t.number}
 ${t.priority===2?'<strong class="strong"> ↑ Высокий</strong>':''}</div></div>
 <span class="tag t${[2,0,1,3,3][t.state]}">${states[t.state]}</span>
 <time class="${late(t)?'late':''}">${day}</time></button>`;
}
function list(keep=false){
 const q=$('query').value.trim().toLowerCase();
 const all=tasks.filter(t=>(!$('area').selectedIndex||t.scope===$('area').selectedIndex-1)&&
 [t.number,t.name,t.description,t.result,t.wait,catName(t.cat)].join(' ').toLowerCase().includes(q));
 const filtered=all.filter(t=>inside(t.cat,group));
 const rows=filtered.filter(t=>match(t,view)).sort(compare);
 const button=(s,on,n,attr,pad=0)=>`<button ${attr} class="${on?'active':''}" style="padding-left:${12+pad*12}px">${esc(s)}<span>${n}</span></button>`;
 $('filters').innerHTML=views.map((s,i)=>button(s,i===view,filtered.filter(t=>match(t,i)).length,'data-view="'+i+'"')).join('')+
 '<hr><button class="outline" id="manage">Категории <span>Изменить</span></button>'+
 [{id:'',name:'Все категории',depth:0},...tree].map(c=>button(c.name,c.id===group,
 all.filter(t=>match(t,view)&&inside(t.cat,c.id)).length,'data-group="'+c.id+'"',c.depth)).join('');
 $('context').textContent=$('area').value+'　/　'+catName(group);
 $('heading').textContent=views[view]+' · '+rows.length;
 $('quickArea').hidden=!!$('area').selectedIndex;
 const old=selected;
 if(!keep&&!rows.includes(selected))selected=rows[0]||null;
 $('items').innerHTML=rows.map(row).join('')||`<div class="empty"><h2>${tasks.length?'Нет подходящих задач':'Первая задача'}</h2>${tasks.length?'Измените фильтры или добавьте задачу.':'Введите название выше и нажмите Enter. Категорию можно выбрать позже.'}</div>`;
 if(!keep||old!==selected)card();
}
function options(values,value){
 return values.map((v,i)=>`<option value="${i}" ${i===value?'selected':''}>${esc(v)}</option>`).join('');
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
 field('name','Название')+`<div class="row">${field('scope','Область',scopes)}
 <label>Категория<select data-key="cat">${catOptions(t.cat)}</select></label></div>
 <div class="row">${field('state','Статус',states)}${field('priority','Приоритет',levels)}</div>
 <label>Крайний срок<input type="date" min="0001-01-01" max="9999-12-31" data-key="due" value="${esc(t.due)}"></label>`+
 field('description','Описание')+(t.state===2?field('wait','Чего ждём'):'')+field('result',t.state===4?'Причина отмены':'Результат')+
 `<button class="primary" data-action="close">${t.state<3?'Завершить':'Вернуть в работу'}</button>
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
 change(k,['cat','due'].includes(k)?el.value:Number(el.value));
 if(await flush())list();
};
$('detail').onclick=async e=>{
 const action=e.target.closest('button')?.dataset.action;
 if(!action||!await flush()||!selected)return;
 const t=selected;
 if(action==='close')change('state',t.state<3?3:1);
 else change(action,!t[action]);
 if(!await flush())return;
 if(action==='trash'&&!t.trash)view=t.state+4;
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
 const fields={name,scope:($('area').selectedIndex||$('quickArea').selectedIndex+1)-1,cat:group||cats[0].id,
 state:0,priority:1,due:'',description:'',result:'',wait:'',star:false,trash:false};
 try{
  selected=await invoke('write_task',{id:null,revision:0,fields});
  tasks.push(selected);view=0;$('query').value='';$('titleInput').value='';
  list();$('items').querySelector('.selected')?.scrollIntoView({block:'nearest'});
  status('Создана задача № '+selected.number);
 }catch(e){status(String(e),true)}
 finally{form.inert=false;$('titleInput').focus()}
};
$('filters').onclick=async e=>{
 const b=e.target.closest('button');
 if(!b||!await flush())return;
 if(b.id==='manage'){
  $('catChoice').innerHTML='<option value="">＋ Новая категория</option>'+catOptions(group);
  fillCategory();$('categories').showModal();return;
 }
 if('view' in b.dataset)view=Number(b.dataset.view);
 if('group' in b.dataset)group=b.dataset.group;
 list();
};
function fillCategory(){
 const c=cats.find(x=>x.id===$('catChoice').value);
 $('catName').value=c?.name||'';
 $('parent').innerHTML='<option value="">Верхний уровень</option>'+catOptions(c?c.parent:group,c?.id);
 $('parent').disabled=c===cats[0];
 $('remove').hidden=!c||c===cats[0];
 $('catError').textContent='';
}
async function category(remove){
 const id=$('catChoice').value||null;
 try{
  $('catForm').inert=true;
  cats=await invoke('category',{id,name:$('catName').value.trim(),parent:$('parent').value||null,remove});
  tree=ordered();
  if(remove&&group===id)group='';
  if(!id)group=cats.at(-1).id;
  $('categories').close();
  list();status('Категории сохранены');
 }catch(e){$('catError').textContent=String(e)}
 finally{$('catForm').inert=false}
}
$('catChoice').onchange=fillCategory;
$('catForm').onsubmit=e=>{e.preventDefault();category(false)};
$('remove').onclick=()=>category(true);
$('cancel').onclick=()=>$('categories').close();
$('query').oninput=$('sort').onchange=$('area').onchange=async()=>{if(await flush())list()};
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
  tasks=profile.tasks;cats=profile.categories;tree=ordered();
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
  check(tasks.every(t=>t.state===1&&!t.trash&&t.star&&t.description==='Проверка'),'restart');
 }
 $('titleInput').value='Tauri <test>';
 $('quickArea').selectedIndex=1;
 await $('quick').onsubmit(event($('quick')));
 check(selected?.scope===1&&$('items').innerText.includes('<test>'),'create');
 const id=selected.id;
 const description=document.querySelector('[data-key=description]');
 description.value='Проверка';
 $('detail').oninput(event(description));
 await action('star');
 await action('close');
 view=7;list();
 selected=tasks.find(t=>t.id===id);list();
 check(selected?.closed,'close');
 await action('trash');
 view=9;list();
 check(selected?.deleted,'delete');
 await action('trash');
 await action('close');
 const saved=(await invoke('load')).tasks.find(t=>t.id===id);
 check(saved.state===1&&!saved.trash&&saved.star&&saved.description==='Проверка'&&saved.history.length===5,'restore');
}
start();
