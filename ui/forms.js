'use strict';
// Общая навигация форм. Не перехватываем ввод через IME, переносы строк и выбор строк в таблицах.
document.addEventListener('keydown',e=>{
 if(e.key!=='Enter'||e.isComposing||e.altKey)return;
 const el=e.target,dialog=el.closest('dialog[open]'),scope=dialog||el.closest('#agendaRight,#quick')||el.closest('aside,section,header,form')||document;
 if(!e.ctrlKey){
  if(el.isContentEditable||el.matches('textarea')||!el.matches('input,select,button'))return;
  if(el.matches('.renameCat')){e.preventDefault();e.stopPropagation();el.blur();return}
  if(el.id==='query'&&!$('hits').hidden){e.preventDefault();e.stopPropagation();$('hits').querySelector('.active')?.focus();return}
  if(el.closest('#hits'))return;
  if(el.matches('button')&&!dialog&&!el.form)return;
  e.preventDefault();e.stopPropagation();
  const inputs=[...scope.querySelectorAll('input,select,textarea,[contenteditable=true]')].filter(n=>!n.disabled&&!n.readOnly&&(n.tabIndex>=0||n.isContentEditable)&&n.getClientRects().length);
  (inputs[inputs.indexOf(el)+1]||inputs[0])?.focus();return
 }
 e.preventDefault();e.stopPropagation();
 if(dialog){
  if(dialog.id==='newTask')return dialog.querySelector(':scope > .row .primary').click();
  const form=el.closest('form')||dialog.querySelector('form');
  if(form)return form.requestSubmit(form.querySelector('button.primary:not([type=button])')||undefined);
  dialog.querySelector('.primary')?.click();return
 }
 if(el.matches('.renameCat'))return el.blur();
 if(el.closest('#quick'))return $('quick').requestSubmit();
 if(el.closest('#detail')&&kanban?.draft)return $('detail').querySelector(':scope > .row .primary').click();
 if(el.closest('#detail')){el.blur();flush().then(ok=>{if(ok){selected=null;list(true);card()}});return}
 if(el.closest('#agendaRight')&&$('mailCompose'))return agenda.mail.closeDraft();
 if(el.closest('#noteRight,#dataView')){if($('fileApply')?.offsetWidth)return $('fileApply').click();if($('doneNote').offsetWidth)return $('doneNote').click()}
 // В чате отправку запускает только кнопка. Ctrl+Enter не передаёт черновик.
 if(el.closest('#hubBody .internalForm')&&$('messages'))return;
 if(el.closest('form'))el.closest('form').requestSubmit();
},true);

// Ручной порядок не меняет родителей или служебный индекс основной категории.
function categoryLayout(){
 try{return JSON.parse(localStorage.getItem(testingMode?'pim.testCategoryOrder':'pim.categoryOrder'))||{}}catch{return {}}
}
function siblings(parent){
 const cfg=categoryLayout(),items=cats.filter(c=>c.parent===parent);
 if(cfg.alpha)return items.sort((a,b)=>a.name.localeCompare(b.name,'ru',{numeric:true}));
 const order=new Map((cfg.ids||[]).map((id,i)=>[id,i]));
 return items.sort((a,b)=>(order.get(a.id)??Infinity)-(order.get(b.id)??Infinity))
}
function categorySorting(show){
 const root=$('settingCats'),mode=$('categoryMode');
 function store(value){
  localStorage.setItem(testingMode?'pim.testCategoryOrder':'pim.categoryOrder',JSON.stringify(value));
  tree=ordered();redrawFilters();show()
 }
 mode.value=categoryLayout().alpha?'alpha':'manual';
 mode.onchange=()=>store({...categoryLayout(),alpha:mode.value==='alpha'});
 for(const el of root.querySelectorAll('[data-dir]'))el.draggable=mode.value==='manual';
 let source;
 root.ondragstart=e=>{source=tree.find(c=>c.id===e.target.dataset.dir);if(!source)return e.preventDefault();e.dataTransfer.setData('text/plain',source.id)};
 function target(e){
  const row=e.target.closest('.folderRow'),id=row?.querySelector('[data-dir]').dataset.dir;
  const to=tree.find(c=>c.id===id);
  if(!source||!to||source.id===id||source.parent!==to.parent)return;
  e.preventDefault();return {row,id,after:e.clientY>row.getBoundingClientRect().top+row.offsetHeight/2}
 }
 function clear(){root.querySelectorAll('.dropBefore,.dropAfter').forEach(n=>n.classList.remove('dropBefore','dropAfter'))}
 root.ondragover=e=>{clear();const t=target(e);if(t)t.row.classList.add(t.after?'dropAfter':'dropBefore')};
 root.ondragend=()=>{clear();source=null};
 root.ondrop=e=>{const t=target(e);clear();if(!t)return;
  const ids=tree.map(c=>c.id).filter(k=>k!==source.id);
  ids.splice(ids.indexOf(t.id)+Number(t.after),0,source.id);store({ids})
 }
}

// Одинаковые таблицы участников и адресатов. В профиль записываются только идентификаторы.
function recipientTable(root,ids=[],methods={},write=()=>{},calendar=false){
 ids=[...ids];methods={...methods};
 function render(){
  const free=people.filter(p=>!ids.includes(p.id)&&(!calendar||p!==people[0]));
  root.innerHTML=`<div class="row"><select aria-label="Контакт">${free.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button type="button" data-invite ${free.length?'':'disabled'}>＋ Добавить</button></div>
  <table><thead><tr><th>Контакт</th><th>Способ оповещения</th><th></th></tr></thead><tbody>${ids.map(id=>{
   const p=people.find(c=>c.id===id);
   return `<tr><td>${esc(personName(id))}</td><td><select aria-label="Способ оповещения" data-method="${id}">${methodOptions(p,methods[id])}</select></td><td><button type="button" data-exclude="${id}">Убрать</button></td></tr>`
  }).join('')}</tbody></table>`
 }
 root.onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  const remove=b.dataset.exclude,id=remove||root.querySelector('select').value;
  if(!id)return;
  if(remove){ids=ids.filter(k=>k!==id);delete methods[id]}else ids.push(id);
  write([...ids],{...methods});render()
 };
 root.onchange=e=>{const k=e.target.dataset.method;if(k){methods[k]=e.target.value;write([...ids],{...methods})}};
 render();return ()=>({participants:ids,methods})
}
function methodOptions(p,chosen=''){
 return Object.entries(channelOptions(p)).map(([key,title])=>`<option value="${esc(key)}" ${chosen===key?'selected':''}>${esc(title)}</option>`).join('')
}
function channelOptions(p){
 const entries=desk.prefs.channels.filter(c=>p?.routes?.[c.id]).map(c=>[c.id,c.name]);
 return Object.fromEntries([['','По контакту'],...(p===people[0]?[['local','В PIM'],['sound','В PIM со звуком']]:[]),...entries,['off','Не оповещать']])
}
async function openAttachment(part){
 try{await invoke('open_part',{id:part.id,name:part.name})}catch(e){status(String(e),true);if($('newTask').open)$('newTask').querySelector('.late').textContent=String(e)}
}
function taskFiles(root,t,write){
 function draw(){
  root.innerHTML='<button data-pick type="button">＋ Прикрепить файл</button><input type="file" multiple hidden><p class="late"></p>'+t.attachments.map((f,i)=>`<div class="row"><button data-open="${i}">${esc(f.name)} · ${Math.ceil(f.size/1024)} КБ</button><button data-unlink="${i}">Убрать</button></div>`).join('');
  root.querySelector('input').onchange=async e=>{
   const owner=root.closest('dialog')||document.body;
   owner.inert=true;
   try{
    const files=[...t.attachments];
    for(const f of e.target.files){
     if(f.size>25*1024*1024)throw Error('Размер файла до 25 МБ');
     const id=await invoke('mail_part',new Uint8Array(await f.arrayBuffer()));
     files.push({id,name:f.name,size:f.size})
    }
    write('attachments',files);if(t.id)await flush();draw()
   }catch(err){root.querySelector('p').textContent=String(err)}finally{owner.inert=false}
  }
 }
 root.onclick=e=>{
  const d=e.target.closest('button')?.dataset;if(!d)return;
  if('pick'in d)root.querySelector('input').click();
  if('open'in d)openAttachment(t.attachments[d.open]);
  if('unlink'in d){write('attachments',t.attachments.filter((_,i)=>i!==+d.unlink));draw()}
 };
 draw()
}
