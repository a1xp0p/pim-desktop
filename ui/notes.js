'use strict';
function noteWorkspace(){
 let data=[],folder='',current=null,deleted=false,testing=false,collapsed=new Set();
 // Карточки файлов и заметки используют единые дерево, фильтры и поиск.
 let kind='all',anchor='',visible=[],context='';
 const picked=new Set();
 // Привязываем выделение к UUID. Сортировка и обновление индекса меняют порядок строк.
 function selectRow(id,ctrl,shift){
  const first=visible.indexOf(anchor),last=visible.indexOf(id);
  if(!ctrl&&!shift)picked.clear();
  if(shift&&first>=0){
   if(!ctrl)picked.clear();
   for(const key of visible.slice(Math.min(first,last),Math.max(first,last)+1))picked.add(key)
  }else{
   if(ctrl&&picked.has(id))picked.delete(id);else picked.add(id);
   anchor=id
  }
  current=data.find(n=>n.id===(picked.has(id)?id:[...picked].at(-1)))||null
 }
 function filterKind(value){
  kind=value;deleted=false;localFilter='';render()
 }
 $('clearPick').onclick=()=>{picked.clear();anchor='';current=null;showList(true);read()};
 $('noteList').onkeydown=async e=>{
  const row=e.target.closest('tr[data-id]');
  if(row&&['Enter',' '].includes(e.key)){
   e.preventDefault();row.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:e.ctrlKey,shiftKey:e.shiftKey}));return
  }
  if(e.ctrlKey&&e.code==='KeyA'){
   e.preventDefault();if(!await finish())return;
   visible.forEach(id=>picked.add(id));showList(true)
  }
 };
 // Состав операции фиксируем до открытия диалога или до начала перетаскивания.
 // Внешний drop из Проводника независимо обрабатывается в files.js.
 let changing=false,dragIds=[];
 const dragType='application/x-pim-materials';
 const selection=()=>visible.filter(id=>picked.has(id));
 async function reload(profile){
  await services.init();await records.init();
  data=profile.notes;const id=current?.id;
  await refresh();
  if(id&&visible.includes(id))current=data.find(n=>n.id===id);
  render()
 }
 async function applySelection(ids,target){
  if(changing||files.busy()||!ids.length||!await finish())throw Error('Закончите редактирование и повторите действие');
  changing=true;
  const screen=$('dataView');screen.inert=true;
  try{
   status(target?'Перемещение материалов…':'Перенос в удалённые…');
   let failure;
   try{await invoke('change_selection',{ids,target})}catch(err){failure=err}
   // После ошибки ввода-вывода отдельные файлы могли уже переместиться.
   // Отображаем фактическое состояние индекса, не затирая успешные записи.
   if(!failure){
    picked.clear();anchor='';current=null;
    if(target){
     folder=target;deleted=false;localFilter='';
     for(let id=target;id;id=cats.find(c=>c.id===id)?.parent)collapsed.delete(id)
    }
   }
   await reload(await invoke('load'));
   if(failure)throw Error(String(failure)+' Проверьте обновлённый список.');
   if(target){
    picked.clear();for(const id of ids)if(visible.includes(id))picked.add(id);
    anchor=[...picked][0]||'';current=data.find(n=>n.id===anchor)||current;
    render();$('noteList').querySelector('.selected')?.scrollIntoView({block:'nearest'})
   }
   status((target?'В категории «'+catName(target)+'»':'В удалённых')+' · '+ids.length)
  }finally{screen.inert=false;changing=false}
 }
 $('movePick').onclick=()=>{
  const ids=selection();if(!ids.length)return;
  agenda.modal('Переместить материалы',`<p>Выбрано · ${ids.length}</p><label>Категория<select name="destination" required><option value="">Выберите категорию</option>${catOptions()}</select></label><p class="sub">Файлы будут перемещены на диске вместе с карточками.</p>`,v=>applySelection(ids,v.destination),'Переместить')
 };
 $('trashPick').onclick=()=>{
  const ids=selection();if(!ids.length)return;
  agenda.modal('Перенести в «Удалённые»?',`<p>Выбрано · ${ids.length}</p><p>Записи можно восстановить. Файлы останутся на диске.</p>`,()=>applySelection(ids,null),'В удалённые')
 };
 const dropRow=e=>e.target.closest('.folderRow')?.querySelector('[data-dir]');
 function clearDragMark(){
  $('noteTree').querySelectorAll('.fileOver').forEach(el=>el.classList.remove('fileOver'))
 }
 $('noteList').ondragstart=e=>{
  if(e.target.closest('thead'))return;
  const id=e.target.closest('[data-id]')?.dataset.id;
  if(!id||deleted||editing||files.busy()||changing){e.preventDefault();return}
  dragIds=picked.has(id)?selection():[id];
  e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(dragType,'move');
  $('noteList').classList.add('moving');
  for(const b of $('noteList').querySelectorAll('[data-id]'))b.classList.toggle('movingRow',dragIds.includes(b.dataset.id));
  status('Перетащите на категорию · '+dragIds.length)
 };
 function endDrag(){
  dragIds=[];clearDragMark();$('noteList').classList.remove('moving');
  $('noteList').querySelectorAll('.movingRow').forEach(b=>b.classList.remove('movingRow'))
 }
 $('noteList').ondragend=endDrag;
 $('noteTree').ondragover=e=>{
  if(!dragIds.length||!e.dataTransfer.types.includes(dragType))return;
  clearDragMark();const b=dropRow(e);if(!b?.dataset.dir)return;
  e.preventDefault();e.dataTransfer.dropEffect='move';b.closest('.folderRow').classList.add('fileOver')
 };
 $('noteTree').ondragleave=e=>{if(dragIds.length&&!$('noteTree').contains(e.relatedTarget))clearDragMark()};
 $('noteTree').ondrop=async e=>{
  if(!dragIds.length||!e.dataTransfer.types.includes(dragType))return;
  e.preventDefault();const ids=dragIds,target=dropRow(e)?.dataset.dir;endDrag();
  if(target)try{await applySelection(ids,target)}catch(err){status(String(err),true)}
 };
 const active=()=>!$('dataView').hidden;
 const files=fileWorkspace({
  destination:()=>folder||cats[0].id,active,finish,render,refresh,
  preview,attach,session:()=>session,
  reveal(id,cat,trash=false){
   deleted=trash;folder=cat;kind='all';localFilter='';
   current=data.find(n=>n.id===id);render();
   $('noteList').querySelector('.selected')?.scrollIntoView({block:'nearest'});
  }
 });
 async function refresh(){
  // Сохраняем выбранный UUID: обновление диска возвращает новые объекты карточек.
  const entries=await files.scan();
  data=data.filter(n=>!n.file&&!n.service&&!n.custom).concat(entries,services.list(),records.list());
  if(current?.custom||current?.service)current=data.find(n=>n.id===current.id);
  if(current?.file)current=data.find(n=>n.id===current.id);
  if(folder&&!cats.some(c=>c.id===folder))folder='';
  render();
 }
 let editing=false,changed=false,timer,writing=null,session=0;
 const pictureIds=new Map(),urls=new Set(),pending=new Set();
 const body=$('textEditor');
 const foldKey=()=>testing?'pim.testFolders':'pim.dataFolders';
 const tags=new Set('div p br h2 h3 b i u em strong s strike pre code ul ol li blockquote mark table tbody thead th tr td'.split(' '));
 const icons=[
 'M5 3h14v14l-4 4H5z M9 8h6 M9 12h5 M14 21v-5h5',
 'M2 5h8l2 3h10v12H2z',
 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z'
 ];
 const icon=i=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[i]}"/></svg>`;
 const titleOf=id=>id?catName(id):'Все данные';
 const path=id=>{
  const parts=[];
  while(id){parts.unshift(catName(id));id=cats.find(c=>c.id===id)?.parent}
  return parts.join(' / ');
 };
 const plain=parts=>parts.map(p=>typeof p==='string'?p:p.image?'':plain(p.children)+(p.tag==='br'||['p','div','li'].includes(p.tag)?' ':'')).join('');
 // Для сервиса разрешены только обычные реквизиты. Ссылки на пароли не раскрываем.
 function matches(n,q){return [n.title,n.filename,plain(n.body),path(n.cat),...(dataAI.tags(n.id)),...(n.service?Object.keys(services.fields).map(k=>n[k]):[])].join(' ').toLowerCase().includes(q)}
 function searchLinks(q){
  for(const n of data.filter(n=>!n.trash&&matches(n,q))){
   const b=document.createElement('button');b.dataset.note=n.id;b.textContent=(n.custom?n.custom+' · ':n.service?'ИТ-сервис · ':n.file?'Файл · ':'Заметка · ')+n.title;$('matches').append(b);
  }
 }
 async function init(profile){
  data=profile.notes;testing=profile.self_test;
  await refresh();
  try{collapsed=new Set(JSON.parse(localStorage.getItem(foldKey()))||[])}catch{}
 }
 function folders(){
  const used=data.filter(n=>!n.trash);
  function node(c){
   const id=c?.id||'',children=siblings(id||null),closed=collapsed.has(id);
   const count=id?used.filter(n=>inside(n.cat,id)).length:used.length;
   const toggle=children.length&&id?`<button class="twisty" data-fold="${id}" aria-label="Раскрыть или свернуть" aria-expanded="${!closed}">${closed?'›':'⌄'}</button>`:id?'<i></i>':'';
   return `<div class="folderRow ${c&&!c.parent?'rootCat':''} ${id===folder&&!deleted?'active':''}">${toggle}<button data-dir="${id}">${icon(id?1:2)}<b>${esc(titleOf(id))}</b><span>${count}</span></button>${id?'<button title="Изменить категорию" class="catEdit" data-editcat="'+id+'">✎</button>':''}</div>`+(closed?'':children.map(node).join(''));
  }
  $('noteTree').innerHTML=node(null);
  // В WebView ограничены встроенные стили, поэтому задаём отступ через DOM.
  for(const row of $('noteTree').querySelectorAll('.folderRow')){
   const id=row.querySelector('[data-dir]').dataset.dir;
   row.style.paddingLeft=(tree.find(c=>c.id===id)?.depth||0)*12+'px'
  }
 }
 const table=materialTable(()=>showList(true),plain,files);
 function showList(keep=false){
  const q=localFilter.trim().toLowerCase();
  const branch=n=>!folder||($('includeChildren').checked?inside(n.cat,folder):n.cat===folder);
  const items=data.filter(n=>kind==='all'||(n.custom?n.type:n.service?'service':n.file?'file':'note')===kind).filter(n=>q?!n.trash&&matches(n,q):deleted?n.trash:!n.trash&&branch(n));
  table.render(items,kind,testing);items.sort((a,b)=>Number(dataAI.pinned(b.id))-Number(dataAI.pinned(a.id)));
  const next=JSON.stringify([q,folder,kind,deleted,$('includeChildren').checked]);
  if(next!==context){picked.clear();anchor='';context=next}
  visible=items.map(n=>n.id);
  const valid=new Set(visible);
  for(const id of picked)if(!valid.has(id))picked.delete(id);
  if(!keep&&!items.includes(current))current=items.find(n=>picked.has(n.id))||items[0]||null;
  if(current&&valid.has(current.id)&&!picked.has(current.id)){
   picked.clear();picked.add(current.id);anchor=current.id
  }
  const parent=cats.find(c=>c.id===folder)?.parent;
  $('notePath').textContent='Данные'+(!q&&!deleted&&parent?' / '+path(parent):'');
  $('noteHeading').textContent=q?'Результаты':deleted?'Удалённые':titleOf(folder);
  $('includeChildren').disabled=!!q||deleted||!folder;
  $('bin').classList.toggle('active',deleted&&!q);
  $('noteCount').textContent='Материалы · '+items.length;
  if(picked.size>1)$('noteCount').textContent+=' · Выбрано '+picked.size;
  $('clearPick').hidden=picked.size<2;
  $('movePick').hidden=$('trashPick').hidden=deleted||picked.size<2;
  files.update(deleted);
  $('kinds').querySelectorAll('[data-kind]').forEach(b=>b.classList.toggle('active',b.dataset.kind===kind));
  table.rows(items,picked,!deleted&&!editing,q?'Ничего не найдено':deleted?'Нет удалённых материалов':'Нет материалов по выбранному отбору');
  $('relatedTasks').replaceChildren();
  if(q){
   const linked=tasks.filter(t=>!t.trash&&[t.number,t.name,t.description,t.result,t.wait,personName(t.assignee),catName(t.cat)].join(' ').toLowerCase().includes(q));
   if(linked.length)$('relatedTasks').insertAdjacentHTML('beforeend','<h3>Задачи</h3>'+linked.map(t=>`<button class="item" data-related="${t.id}">№ ${t.number} · ${esc(t.name)}</button>`).join(''));
  }
 }
 function releaseImages(){session++;for(const url of urls)URL.revokeObjectURL(url);urls.clear();pictureIds.clear()}
 function attach(img,blob){
  const url=URL.createObjectURL(blob);urls.add(url);
  img.src=url;img.alt='Снимок экрана';img.draggable=false;
 }
 async function image(img,id,token){
  try{
   const bytes=await invoke('load_image',{id});
   if(token===session)attach(img,new Blob([bytes],{type:'image/png'}));
  }catch{img.alt='Снимок недоступен';img.classList.add('missing')}
 }
 function paint(container,parts){
  for(const part of parts){
   if(typeof part==='string'){container.append(document.createTextNode(part));continue}
   if(part.image){
    const img=document.createElement('img');img.dataset.image=part.image;
    container.append(img);image(img,part.image,session);
   }else if(tags.has(part.tag)){
    const el=document.createElement(part.tag);paint(el,part.children);container.append(el);
   }
  }
 }
 function encode(root){
  const result=[];
  for(const n of root.childNodes){
   if(n.nodeType===3){result.push(n.data);continue}
   if(n.nodeType!==1)continue;
   const tag=n.localName;
   if(tag==='img'){
    const id=n.dataset.image||pictureIds.get(n.src);if(id)result.push({image:id});
    continue;
   }
   const children=encode(n);
   if(tags.has(tag))result.push({tag,children});
   else if(tag==='span'&&n.style.backgroundColor)result.push({tag:'mark',children});
   else result.push(...children);
  }
  return result;
 }
 function read(){showRecord();if(current&&!current.trash){dataAI.toolsFor(current,$('reader'));objects.panel($('reader'),current.id)}}
 function showRecord(){
  releaseImages();const n=current,r=$('reader');
  $('composer').hidden=true;r.hidden=false;$('noteRight').scrollTop=0;
  if(n?.custom){records.card(n);return}
  if(n?.service){services.card(n);return}
  if(n?.file){files.card(n);return}
  if(!n){r.innerHTML='<div class="cap">Содержание</div><h2>Данные</h2><p class="sub">Выберите материал, создайте заметку или перетащите файлы в категорию. В редактор можно вставить снимок экрана с помощью Ctrl+V.</p>';return}
  r.innerHTML=`<div class="row noteBar"><div class="cap">Заметка</div><button class="outline" id="editNote">${n.trash?'Восстановить':'Изменить'}</button></div>
  <h2>${esc(n.title)}</h2><small>${stamp(n.modified)} · ${esc(catName(n.cat))}</small>
  <div class="noteTabs"><button class="active" id="contentTab">Содержание</button><button id="infoTab">Свойства</button><button id="noteHistory">Версии</button></div>
  <article class="rich" id="noteContent"></article><div id="noteInfo" hidden><label>Категория</label>${esc(path(n.cat))}<label>Создана</label>${stamp(n.created)}<label>Изменена</label>${stamp(n.modified)}</div>
  ${n.trash?'':'<hr><button id="trashNote">В удалённые</button>'}`;
  $('noteHistory').onclick=()=>dataAI.history(n.id).catch(e=>status(String(e),true));
  paint($('noteContent'),n.body);if(!n.trash)dataAI.decorate(n,$('noteContent'));
  const info=on=>{
   $('noteInfo').hidden=!on;$('noteContent').hidden=on;
   $('contentTab').classList.toggle('active',!on);$('infoTab').classList.toggle('active',on);
  };
  $('infoTab').onclick=()=>info(true);$('contentTab').onclick=()=>info(false);
  $('editNote').onclick=()=>n.trash?move(n,false):edit(n);
  if(!n.trash)$('trashNote').onclick=()=>move(n,true);
 }
 function render(){if(!active()||editing)return;folders();showList();read();notesLayout()}
 function update(saved){
  const index=data.findIndex(x=>x.id===saved.id);
  if(index<0)data.unshift(saved);else data[index]=saved;
  current=saved;
 }
 async function move(n,trash){
  try{
   const saved=await invoke('write_note',{edit:{...n,trash}});
   update(saved);
   if(!trash){deleted=false;folder=n.cat}
   localFilter='';render();status(trash?'Заметка перемещена в удалённые':'Заметка восстановлена');
  }catch(e){status(String(e),true)}
 }
 function edit(n){
  releaseImages();editing=true;current=n;changed=false;
  $('reader').hidden=true;$('composer').hidden=false;
  $('noteTitle').value=n?.title||'';
  $('noteCategory').innerHTML=catOptions(n?.cat||folder||cats[0].id);
  body.replaceChildren();if(n)paint(body,n.body);
  $('undoNote').disabled=true;
  $('saveInfo').textContent='Ctrl+V · вставить снимок';
  $('noteRight').scrollTop=0;
  if(n)body.focus();else $('noteTitle').focus();
 }
 function mark(){
  changed=true;$('undoNote').disabled=false;clearTimeout(timer);$('saveInfo').textContent='Изменено';
  timer=setTimeout(saveNote,800);
 }
 async function saveNote(){
  clearTimeout(timer);
  if(writing&&!(await writing))return false;
  if(changing)return false;
  if(!editing)return true;
  while(pending.size)await Promise.all([...pending]);
  if(writing&&!(await writing))return false;
  if(!changed)return true;
  const parts=encode(body),title=$('noteTitle').value.trim()||Array.from(plain(parts).trim()).slice(0,70).join('')||(body.querySelector('img')?'Снимок экрана':'Без названия');
  if(!parts.length&&!$('noteTitle').value.trim()&&!current){changed=false;return true}
  const draft={id:current?.id||null,revision:current?.revision||0,title,cat:$('noteCategory').value,body:parts,trash:false};
  changed=false;$('undoNote').disabled=true;
  writing=invoke('write_note',{edit:draft}).then(n=>{
   update(n);folders();showList(true);
   $('saveInfo').textContent=changed?'Изменено':'Сохранено';status('Заметка сохранена');
   return true;
  }).catch(e=>{changed=true;$('undoNote').disabled=false;$('saveInfo').textContent='Ошибка сохранения';status(String(e),true);return false}).finally(()=>writing=null);
  if(!await writing)return false;
  return !changed||saveNote();
 }
 async function finish(){
  if(!editing)return true;
  if(!await saveNote())return false;
  editing=false;
  if(current&&!localFilter&&folder&&!(inside(current.cat,folder)&&$('includeChildren').checked))folder=current.cat;
  render();return true;
 }
 function preview(img){
  if(!img.src)return;
  $('imagePreview').querySelector('img').src=img.src;
  $('imagePreview').showModal();
 }
 async function storePicture(file,img){
  try{
   let png=file;
   if(file.type!=='image/png'){
    const bitmap=await createImageBitmap(file);
    const canvas=document.createElement('canvas');
    canvas.width=bitmap.width;canvas.height=bitmap.height;
    canvas.getContext('2d').drawImage(bitmap,0,0);bitmap.close();
    png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
   }
   const id=await invoke('store_image',new Uint8Array(await png.arrayBuffer()));
   img.dataset.image=id;
   pictureIds.set(img.src,id);
   mark();
  }catch(e){img.remove();status('Снимок не вставлен. '+String(e),true)}
 }
 function pastePicture(file){
  const token=crypto.randomUUID();
  const url=URL.createObjectURL(file);urls.add(url);
  document.execCommand('insertHTML',false,`<img id="p-${token}" draggable="false" alt="Снимок экрана" src="${url}"><br>`);
  const img=$('p-'+token);
  if(!img){status('Установите курсор внутри заметки и повторите вставку',true);return}
  const job=storePicture(file,img);
  pending.add(job);job.finally(()=>pending.delete(job));
 }
 body.onpaste=e=>{
  e.preventDefault();
  const images=Array.from(e.clipboardData.files).filter(f=>/^image\/(png|jpeg|webp|bmp)$/.test(f.type));
  if(images.length){for(const file of images)pastePicture(file);return}
  const text=e.clipboardData.getData('text/plain');
  if(text)document.execCommand('insertText',false,text);
 };
 $('noteTitle').onpaste=e=>{
  if(![...e.clipboardData.files].some(f=>f.type.startsWith('image/')))return;
  body.focus();
  const range=document.createRange();range.selectNodeContents(body);range.collapse(false);
  const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
  body.onpaste(e);
 };
 body.ondrop=e=>e.preventDefault();
 const tools=[
  ['bold','<b>Ж</b>','Полужирный · Ctrl+B'],['italic','<i>К</i>','Курсив · Ctrl+I'],
  ['underline','<u>Ч</u>','Подчёркнутый · Ctrl+U'],['strikeThrough','<s>А</s>','Зачёркнутый'],
  ['h2','H2','Заголовок'],['h3','H3','Подзаголовок'],['p','¶','Обычный абзац'],
  ['insertUnorderedList','• ≡','Маркированный список'],['insertOrderedList','1.','Нумерованный список'],
  ['blockquote','❞','Цитата'],['pre','&lt;/&gt;','Фрагмент кода'],['removeFormat','Т×','Очистить оформление'],
  ['undo','↶','Отменить'],['redo','↷','Повторить']
 ];
 $('format').innerHTML=tools.map(([cmd,html,label])=>`<button title="${label}" aria-label="${label}" data-command="${cmd}">${html}</button>`).join('');
 $('format').onmousedown=e=>e.preventDefault();
 $('format').onclick=e=>{
  const cmd=e.target.closest('button')?.dataset.command;
  if(!cmd)return;
  body.focus();
  if(['p','h2','h3','blockquote','pre'].includes(cmd))document.execCommand('formatBlock',false,cmd);
  else document.execCommand(cmd,false,null);
  mark();
 };
 body.oninput=$('noteTitle').oninput=$('noteCategory').onchange=mark;

 $('doneNote').onclick=finish;
 $('undoNote').onclick=async()=>{
  if(writing||pending.size)return;
  clearTimeout(timer);changed=false;editing=false;render();
 };
 $('noteRight').onclick=e=>{if(e.target.tagName==='IMG'&&!editing)preview(e.target)};
 $('noteTree').onclick=async e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.editcat)return desk.editCat(b.dataset.editcat);
  if(b.dataset.fold){
   const id=b.dataset.fold;
   if(collapsed.has(id))collapsed.delete(id);else collapsed.add(id);
   try{localStorage.setItem(foldKey(),JSON.stringify([...collapsed]))}catch{}
   folders();return;
  }
  if(!await finish())return;
  folder=b.dataset.dir;deleted=false;localFilter='';render();
 };
 $('noteList').onclick=async e=>{
  const b=e.target.closest('tr[data-id],[data-related]');
  if(!b||!await finish())return;
  if(b.dataset.related){
   await switchTo(false);view=null;$('assigneeFilter').value=$('categoryFilter').value='';
   selected=tasks.find(t=>t.id===b.dataset.related);list();$('items').querySelector('.selected')?.scrollIntoView({block:'nearest'});return;
  }
  selectRow(b.dataset.id,e.ctrlKey||e.metaKey,e.shiftKey);
  showList(true);read();
  $('noteList').querySelector('[data-id="'+b.dataset.id+'"]')?.focus({preventScroll:true});
 };
 $('kinds').onclick=async e=>{
  if(!e.target.dataset.kind||!await finish())return;
  kind=e.target.dataset.kind;render();
 };
 $('includeChildren').onchange=async()=>{if(await finish())render()};
 $('newNote').onclick=async()=>{
  if(!await finish())return;
  deleted=false;kind='all';localFilter='';render();edit(null);showList(true);
 };
 $('editCats').onclick=()=>desk.categories();
 async function switchTo(on){
  if(!ready||!await flush()||!await finish()||!await desk.leave()||!await agenda.leave())return false;
  localFilter='';
  $('tasksView').hidden=on;$('dataView').hidden=!on;
  $('tasksNav').classList.toggle('active',!on);$('dataNav').classList.toggle('active',on);
  $('bin').title=on?'Восстановление материалов':'Восстановление задач';
  if(on){await refresh();status(files.error()||'Локальные данные',!!files.error())}
  else{releaseImages();tasksLayout();list();status('Локальные задачи')}
  return true;
 }
 $('tasksNav').onclick=()=>switchTo(false);
 $('dataNav').onclick=()=>switchTo(true);
 async function open(id){
  if(!await switchTo(true))return;
  kind='all';current=data.find(n=>n.id===id);if(!current)return;folder=current.cat;deleted=false;render();
  $('noteList').querySelector('[data-id="'+id+'"]')?.scrollIntoView({block:'nearest'});
 }
 async function trash(){
  if(!await finish())return;
  deleted=!deleted;localFilter='';render();
 }
 function key(e){
  if(!e.ctrlKey)return;
  if(['KeyN','KeyF','KeyS'].includes(e.code)){
   e.preventDefault();
   if(e.code==='KeyS')saveNote();
   if(e.code==='KeyN')$('newNote').click();
   if(e.code==='KeyF')$('query').focus();
  }
 }
 async function search(){if(await finish())render()}

 async function test(){
  function check(v,label){if(!v)throw Error('Notes: '+label+' '+$('notice').textContent)}
  await switchTo(true);
  if(data.some(n=>!n.file)){
   const old=data.find(n=>n.title==='Проверка снимка'&&!n.trash);
   check(old,'restart');
   current=old;render();
   const photo=$('noteContent').querySelector('img');
   for(let i=0;i<100&&!photo?.src;i++)await new Promise(r=>setTimeout(r,20));
   check(photo?.src,'load PNG');await photo.decode();
   check(photo.naturalWidth===160&&$('noteContent').querySelector('b,strong'),'format after restart');
  }
  edit(null);
  $('noteTitle').value='Проверка снимка';
  body.focus();
  const range=document.createRange();range.selectNodeContents(body);
  const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
  document.execCommand('bold');document.execCommand('insertText',false,'Инструкция');
  check(body.querySelector('b,strong'),'bold');
  const canvas=document.createElement('canvas');canvas.width=160;canvas.height=90;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#193548';ctx.fillRect(0,0,160,90);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve));
  const transfer=new DataTransfer();
  transfer.items.add(new File([blob],'test.png',{type:'image/png'}));
  body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
  check(body.querySelector('img'),'paste');
  $('noteTitle').focus();
  $('noteTitle').dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
  check(body.querySelectorAll('img').length===2,'paste from title');
  check(await finish(),'save');
  check($('noteContent').querySelectorAll('img').length===2,'stored images');
  const note=current;
  await move(note,true);check(!data.some(n=>n.id===note.id&&!n.trash),'trash');
  await move(data.find(n=>n.id===note.id),false);
  check(current.id===note.id&&!current.trash,'restore');
  await files.test(check);
  // Тестовая раскладка переживает два запуска, не затрагивая рабочие настройки.
  const savedLayout=JSON.parse(localStorage.getItem('pim.testDataColumns.v1'))?.file;
  filterKind('file');
  const head=$('data-columns');
  if(savedLayout)check(head.querySelector('[data-col=size]').getAttribute('aria-sort')==='ascending'&&
   head.querySelector('[data-col=size] .grip').getAttribute('aria-valuenow')==='106','file columns restart');
  if(!savedLayout){
   head.querySelector('[data-sort=size]').click();
   head.querySelector('[data-col=size] .grip').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))
  }
  const sizes=[...$('data-rows').rows].map(row=>data.find(n=>n.id===row.dataset.id).size);
  check(sizes.length>=2&&sizes.every((v,i)=>!i||sizes[i-1]<=v),'numeric size sort');
  filterKind('note');
  check(!head.querySelector('[data-col=size]'),'separate note layout');
  kind='all';folder='';deleted=false;render();
  if(visible.length>=2){
   selectRow(visible[0],false,false);selectRow(visible[1],true,false);showList(true);
   check($('noteList').querySelectorAll('.selected').length===2,'Ctrl');
   selectRow(visible[0],false,false);selectRow(visible.at(-1),false,true);
   check(picked.size===visible.length,'Shift');picked.clear();
   const file=data.find(n=>n.file&&!n.trash&&n.cat!==cats[0].id);
   check(file,'test file');
   selectRow(note.id,false,false);selectRow(file.id,true,false);showList(true);
   check(!$('trashPick').hidden&&!$('movePick').hidden,'batch controls');
   const dt=new DataTransfer();
   $('noteList').ondragstart({target:$('noteList').querySelector('[data-id="'+file.id+'"]'),dataTransfer:dt});
   await $('noteTree').ondrop({target:$('noteTree').querySelector('[data-dir="'+cats[0].id+'"]'),dataTransfer:dt,preventDefault(){}});
   check(picked.size===2&&data.find(n=>n.id===file.id).cat===cats[0].id,'group drag');
   await applySelection([note.id,file.id],file.cat);
   check(data.find(n=>n.id===note.id).cat===file.cat,'group move');
   $('trashPick').click();check($('agendaDialog').open,'delete confirmation');
   $('agendaDialog').querySelector('form').requestSubmit();
   for(let i=0;i<150&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
   check(!$('agendaDialog').open&&[note.id,file.id].every(id=>data.find(n=>n.id===id)?.trash),'bulk trash');
   await move(data.find(n=>n.id===note.id),false);
   await invoke('change_file',{id:file.id,cat:file.cat,name:file.title,trash:false});
   await refresh();
  }
  await switchTo(false);
  localFilter='Инструкция';list();check($('matches').querySelector('[data-note]'),'search');
 }
 return {
  reload,filterKind,entries:()=>data,materials:()=>data.filter(n=>!n.custom&&!n.service&&!n.trash&&(!n.file||!n.missing&&/\.(txt|md|log|json|csv)$/i.test(n.filename||n.title))).map(n=>({id:n.id,title:n.title,kind:n.file?'file':'note',text:plain(n.body),revision:n.revision||0})),
  folder:()=>folder, currentId:()=>current?.id,
  accept(n){update(n);if(active()){folder=n.cat;deleted=false;kind='all';localFilter='';render()}},
  find:q=>data.filter(n=>!n.trash&&matches(n,q)).map(n=>[n.id,n.title,n.custom||(n.service?'ИТ-сервис':n.file?'Файл':'Заметка')]),
  switchTo,init,active,finish,render,trash,search,searchLinks,key,open,test,refresh,busy:()=>changing||files.busy()};
}
