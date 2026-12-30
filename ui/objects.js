'use strict';
// Один диалог используется разными разделами. Размер события не должен менять другие формы.
function rememberEventSize(dialog){
 const key=testingMode?'pim.testEventSize':'pim.eventSize';
 dialog.classList.add('eventForm');
 try{
  const [w,h]=JSON.parse(localStorage.getItem(key));
  if(w>0&&h>0){dialog.style.width=w+'px';dialog.style.height=h+'px'}
 }catch{}
 const observer=new ResizeObserver(()=>{
  if(dialog.open&&dialog.offsetWidth)try{localStorage.setItem(key,JSON.stringify([dialog.offsetWidth,dialog.offsetHeight]))}catch{}
 });
 observer.observe(dialog);
 dialog.addEventListener('close',()=>{observer.disconnect();dialog.classList.remove('eventForm');dialog.style.width=dialog.style.height=''},{once:true})
}

function objectLinks(){
 let edges=[];
 const labels={task:'Задача',event:'Событие',mail:'Письмо',note:'Заметка',file:'Файл',service:'ИТ-сервис',record:'Запись',person:'Контакт'};
 // Снимок каталога нужен для названий сохранённых связей и поиска по текущим объектам.
 function catalog(){
  return [
   ...tasks.filter(t=>!t.trash).map(t=>({id:t.id,title:t.name,kind:'task'})),
   ...agenda.calendar.entries().map(t=>({id:t.id,title:t.title,kind:'event'})),
   ...agenda.mail.entries().filter(m=>m.folder!=='trash').map(m=>({id:m.id,title:m.subject||'Без темы',kind:'mail'})),
   ...notes.entries().filter(n=>!n.trash).map(n=>({id:n.id,title:n.title,kind:n.custom?'record':n.service?'service':n.file?'file':'note'})),
   ...people.map(p=>({id:p.id,title:p.name,kind:'person'}))
  ]
 }
 // Связь хранится один раз. Старые письма уже содержат ссылку на задачу.
 // Явное снятие такой связи запоминаем, сохраняя защиту от повторного создания по правилу.
 function related(id){
  const set=new Set();
  for(const m of agenda.mail.entries())if(m.task){if(m.id===id)set.add(m.task);if(m.task===id)set.add(m.id)}
  for(const e of edges)if(e.a===id||e.b===id){
   const other=e.a===id?e.b:e.a;if(e.removed)set.delete(other);else set.add(other)
  }
  return set
 }
 async function change(a,b,remove,relation){
  if(a===b||!a||!b)return;
  const next=edges.filter(e=>!(e.a===a&&e.b===b||e.a===b&&e.b===a));
  if(!remove)next.push({a,b,relation});
  else if(agenda.mail.entries().some(m=>m.id===a&&m.task===b||m.id===b&&m.task===a))next.push({a,b,removed:true});
  await invoke('agenda_save',{area:'links',data:next});edges=next
 }
 async function jump(id){
  const target=catalog().find(t=>t.id===id);
  if(!target)throw Error('Объект удалён или недоступен');
  if(target.kind==='task')return agenda.task(id);
  if(target.kind==='event')return agenda.open('calendar',id);
  if(target.kind==='mail')return agenda.open('mail',id);
  if(target.kind==='person')return desk.jump(id);
  return notes.open(id)
 }
 function panel(host,id){
  const box=document.createElement('div');box.className='objectBar';
  host.querySelector('.objectBar')?.remove();host.prepend(box);
  const title=o=>esc(labels[o.kind]+' · '+o.title);
  function draw(open){
   const linked=related(id);
   box.classList.toggle('showLinks',open);
   box.innerHTML=`<div class="buttons"><button data-card class="${open?'':'active'}">Карточка</button><button data-links class="${open?'active':''}">Связи · ${linked.size}</button><button data-assist title="Открыть в новом диалоге">${$('aiNav').querySelector('.wand').outerHTML} ИИ</button></div>`;
   if(!open)return;
   // Без сохранённых связей откладываем сбор каталога до первого запроса.
   let items=linked.size?catalog():null;
   const byId=new Map((items||[]).filter(o=>linked.has(o.id)).map(o=>[o.id,o]));
   box.innerHTML+=`<div class="linksList">${[...linked].map(k=>`<div class="row"><button data-jump="${esc(k)}" ${byId.has(k)?'':'disabled'}>${byId.has(k)?title(byId.get(k)):'Объект недоступен'}</button><button data-unlink="${esc(k)}" title="Убрать связь">×</button></div>`).join('')||'<p class="sub">Нет связей</p>'}</div>
   <button data-graph>Граф связей</button><h3>Добавить связь</h3><select aria-label="Вид объекта"><option value="">Все виды</option>${Object.entries(labels).map(([v,n])=>`<option value="${v}">${n}</option>`).join('')}</select><input type="search" aria-label="Поиск по названию" placeholder="Введите часть названия"><select data-relation aria-label="Связь">${dataAI.relations.map(v=>'<option>'+esc(v)+'</option>').join('')}</select><div class="linkOptions" hidden></div>`;
   const query=box.querySelector('input'),kind=box.querySelector('select'),results=box.querySelector('.linkOptions');
   function filter(){
    const q=query.value.trim().toLowerCase();
    // Выбор вида только сужает поиск. Пустая строка не должна раскрывать весь профиль.
    results.hidden=!q;
    if(!q){results.replaceChildren();return}
    items??=catalog();
    results.innerHTML=items.filter(o=>o.id!==id&&!linked.has(o.id)&&(!kind.value||o.kind===kind.value)&&o.title.toLowerCase().includes(q)).map(o=>`<button data-bind="${esc(o.id)}">＋ ${title(o)}</button>`).join('')||'Нет совпадений'
   }
   query.oninput=kind.onchange=filter
  }
  box.onclick=async e=>{
   e.stopPropagation();
   const d=e.target.closest('button')?.dataset;if(!d)return;
   try{
    if('card'in d||'links'in d)return draw('links'in d);
    if('graph'in d)return dataAI.showGraph(id);
    if('assist'in d)return await assistant.forObject(id);
    if(d.jump)return await jump(d.jump);
    if(d.bind||d.unlink){box.inert=true;await change(id,d.bind||d.unlink,!!d.unlink,box.querySelector('[data-relation]').value);draw(true)}
   }catch(err){status(String(err),true)}finally{box.inert=false}
  };
  draw(false)
 }
 return {edges:()=>edges,panel,jump,related,change,catalog,async init(){edges=await invoke('agenda_load',{area:'links'})||[]}}
}
