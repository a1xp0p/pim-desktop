'use strict';
// Поддерживаем два источника: перенос из Проводника и обычный выбор файлов.
// Оба пути приводят к одной и той же проверке и записи в Rust.
function fileWorkspace(ui){
 let storage={root:'',files:[],error:''},busy=false;
 const icon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 2h9l5 5v15H5z M14 2v6h5 M9 13h6 M9 17h4"/></svg>';
 function size(n){
  const i=Math.min(4,Math.floor(Math.log(Math.max(1,n))/Math.log(1024)));
  return (n/1024**i).toLocaleString('ru-RU',{maximumFractionDigits:1})+' '+['Б','КБ','МБ','ГБ','ТБ'][i];
 }
 function summary(n){
  return n.missing?'Не найден':n.changed?'Изменён вне PIM':size(n.size);
 }
 async function scan(){
  storage=await invoke('file_list');
  // В индексе файлов время хранится с миллисекундами для проверки изменений.
  return storage.files.map(f=>({...f,filename:f.title,title:f.label||f.title,file:true,body:[],missing:f.missing||!!storage.error,modified:f.modified/1000}));
 }
 function update(deleted){
  $('folderOnDisk').title=storage.error?'Хранилище недоступно':'Открыть папку «'+catName(ui.destination())+'» в Проводнике';
  $('folderOnDisk').hidden=deleted;
  $('folderOnDisk').disabled=!!storage.error;
  $('addFile').disabled=busy||!!storage.error;
 }
 function lock(on){
  busy=on;
  for(const id of ['dataView','tasksView','settings','bin','query','tasksNav','dataNav'])$(id).inert=on;
  $('addFile').disabled=on||!!storage.error;
 }
 async function folder(id=null,cat=null){
  try{await invoke('show_file',{id,cat})}
  catch(e){status(String(e),true)}
 }
 $('folderOnDisk').onclick=()=>folder(null,ui.destination());
 $('openStorage').onclick=()=>folder();
 $('storageSettings').onclick=async()=>{
  if(!ready||busy||!await flush()||!await ui.finish())return;
  await ui.refresh();
  $('rootPath').textContent=storage.root;
  $('newRoot').value='';
  $('rootError').textContent=storage.error;
  $('storageDialog').showModal();
 };
 $('cancelRoot').onclick=()=>$('storageDialog').close();
 $('storageDialog').oncancel=e=>{if(busy)e.preventDefault()};
 $('useRoot').onclick=async()=>{
  const root=$('newRoot').value.trim();
  if(!root){$('rootError').textContent='Укажите путь к существующей пустой папке';return}
  lock(true);$('storageDialog').inert=true;
  $('rootError').textContent='Копирование и проверка…';
  try{
   await invoke('set_storage',{root});
   await ui.refresh();$('storageDialog').close();
   status('Каталог файлов изменён. Прежняя копия сохранена.');
  }catch(e){$('rootError').textContent=String(e)}
  finally{lock(false);$('storageDialog').inert=false}
 };
 $('rescan').onclick=async()=>{
  if(!await ui.finish())return;
  await ui.refresh();status(storage.error||'Файлы проверены',!!storage.error);
 };
 // Не заменяем чужой файл. Показываем имя предложенной копии до начала записи.
 function duplicate(name){
  const i=name.lastIndexOf('.'),stem=i>0?name.slice(0,i):name,ext=i>0?name.slice(i):'';
  const dialog=$('collision');
  dialog.returnValue='';$('copyName').value=stem+' (копия)'+ext;
  return new Promise(resolve=>{
   dialog.onclose=()=>resolve(dialog.returnValue==='copy'?$('copyName').value.trim():'');
   dialog.showModal();$('copyName').select();
  });
 }
 async function upload(file,cat,position){
  let name=file.name,token;
  while(!token){
   try{token=await invoke('begin_upload',{cat,name,size:file.size})}
   catch(e){
    if(!String(e).includes('Имя уже занято'))throw e;
    name=await duplicate(name);
    if(!name)return null;
   }
  }
  try{
   // Ждём подтверждение каждой порции, чтобы не заполнять очередь WebView2.
   const chunk=2*1024*1024;
   for(let offset=0;offset<file.size;offset+=chunk){
    const part=await file.slice(offset,offset+chunk).arrayBuffer();
    await invoke('append_chunk',new Uint8Array(part),{headers:{'x-upload':token}});
    status(position+' · '+Math.round((offset+part.byteLength)*100/file.size)+'% · '+name);
   }
   return await invoke('finish_upload',{token});
  }catch(e){await invoke('abort_upload',{token}).catch(()=>{});throw e}
 }
 async function importFiles(files,cat){
  if(busy||!files.length||!await ui.finish())return;
  lock(true);
  let count=0,last=null;const errors=[];
  try{
   for(const [i,file] of files.entries()){
    try{
     const id=await upload(file,cat,(i+1)+' / '+files.length);
     if(id){count++;last=id}
    }catch(e){errors.push(file.name+' — '+e)}
   }
   await ui.refresh();
   if(last)ui.reveal(last,cat);
   status('Загружено '+count+' из '+files.length+' · '+catName(cat)+(errors.length?' · '+errors.join(' · '):''),!!errors.length);
  }finally{lock(false)}
 }
 $('addFile').onclick=()=>$('fileInput').click();
 $('fileInput').onchange=e=>{
  const batch=Array.from(e.target.files);e.target.value='';
  return importFiles(batch,ui.destination());
 };
 // HTML5 Drag & Drop позволяет сохранить отдельные жесты для задач и колонок.
 // Файлы извлекаем синхронно: после первого await браузер очищает DataTransfer.
 function clearDrop(){
  document.querySelectorAll('.fileOver').forEach(el=>el.classList.remove('fileOver'));
 }
 const filesOnly=e=>e.dataTransfer?.types.includes('Files');
 document.addEventListener('dragover',e=>{
  if(!filesOnly(e))return;
  e.preventDefault();clearDrop();
  if(!ui.active()||busy||storage.error){e.dataTransfer.dropEffect='none';return}
  e.dataTransfer.dropEffect='copy';
  // Подсветка появляется только во время переноса файлов из Проводника.
  (e.target.closest('.folderRow')||$('noteCenter')).classList.add('fileOver');
 });
 document.addEventListener('dragleave',e=>{if(!e.relatedTarget)clearDrop()});
 document.addEventListener('drop',handleDrop);
 async function handleDrop(e){
  clearDrop();
  if(!filesOnly(e))return;
  e.preventDefault();
  if(!ui.active()||busy)return;
  const target=e.target.closest('.folderRow')?.querySelector('[data-dir]');
  const cat=target?(target.dataset.dir||cats[0].id):ui.destination();
  const objects=Array.from(e.dataTransfer.items);
  if(objects.some(item=>item.webkitGetAsEntry?.()?.isDirectory)){
   status('Выберите отдельные файлы вместо папок',true);return;
  }
  await importFiles(Array.from(e.dataTransfer.files),cat);
 }
 function card(n){
  const r=$('reader'),mime=(n.filename||n.title).split('.').pop().toLowerCase();
  r.innerHTML=`<div class="cap">Файл · ${esc(catName(n.cat))}</div><h2>${esc(n.title)}</h2>
   <div class="sub">${summary(n)} · ${stamp(n.modified)}</div>
   <div id="filePreview"></div>
   <button id="revealFile" class="outline">Показать в Проводнике ↗</button>
   <div class="diskPath">${esc(n.path||storage.error)}</div>
   <details><summary>Свойства файла</summary><p>${size(n.size)} · Загружен ${stamp(n.created)}</p>
   <small>SHA-256 при загрузке</small><div class="diskPath">${esc(n.hash)}</div></details><hr>
   ${n.trash?'':`<label>Название<input id="fileLabel" maxlength="250" placeholder="${esc(n.filename)}" value="${esc(n.label||'')}"></label><label>Имя файла<input id="fileName" value="${esc(n.filename)}"></label>
   <label>Категория<select id="fileCategory">${catOptions(n.cat)}</select></label>
   <button id="fileApply" class="primary">Сохранить</button>`}
   <p class="sub">При перемещении в удалённые файл остаётся на диске.</p>
   <button id="fileTrash">${n.trash?'Восстановить':'В удалённые'}</button>`;
  $('revealFile').onclick=()=>n.missing?folder(null,n.cat):folder(n.id);
  async function change(cat,name,trash){
   if(busy)return;
   try{
    await invoke('change_file',{id:n.id,cat,name,trash,label:$('fileLabel')?.value.trim()??null});
    await ui.refresh();
    if(!trash)ui.reveal(n.id,cat);
    status(trash?'Карточка перемещена в удалённые':'Файл сохранён');
   }catch(e){status(String(e),true)}
  }
  if(!n.trash)$('fileApply').onclick=()=>change($('fileCategory').value,$('fileName').value.trim(),false);
  $('fileTrash').onclick=()=>change(n.cat,n.filename,!n.trash);
  const target=$('filePreview');
  if(n.missing){target.textContent=storage.error||'Файл не найден. Проверьте путь на диске.';return}
  // Встроенный просмотр не выполняет код загруженных документов.
  const media={jpg:'jpeg',jpeg:'jpeg',png:'png',webp:'webp',gif:'gif'};
  if(!Object.hasOwn(media,mime)&&!['txt','log','md','json','csv'].includes(mime)){
   target.textContent='Для просмотра откройте файл через Проводник.';return;
  }
  const session=ui.session();
  invoke('preview_file',{id:n.id}).then(bytes=>{
   if(session!==ui.session())return;
   if(Object.hasOwn(media,mime)){
    const img=document.createElement('img');target.append(img);
    ui.attach(img,new Blob([bytes],{type:'image/'+media[mime]}));
    img.alt=n.title;img.onclick=()=>ui.preview(img);
   }else{
    const pre=document.createElement('pre');pre.textContent=new TextDecoder().decode(bytes);target.append(pre);
   }
  }).catch(e=>{target.textContent=String(e)});
 }
 async function test(check){
  // Прогоняем реальный обработчик drop с отдельной тестовой категорией.
  const testName='Тест файлов';
  let c=cats.find(x=>x.name===testName);
  if(!c){
   cats=await invoke('category',{id:null,parent:null,name:testName,remove:false});
   c=cats.find(x=>x.name===testName);tree=ordered();ui.render();
  }
  if(storage.files.length)check(storage.files.every(f=>!f.missing),'reopen files');
  const batch=new DataTransfer();
  const name=crypto.randomUUID()+'.txt';
  batch.items.add(new File(['Пример из Проводника'],name));
  batch.items.add(new File([new Uint8Array(2*1024*1024+10)],name+'.bin'));
  const target=$('noteTree').querySelector('[data-dir="'+c.id+'"]');
  await handleDrop({target,dataTransfer:batch,preventDefault(){}});
  const first=storage.files.find(f=>f.title===name);
  check(first&&first.cat===c.id&&!first.missing,'drop file');
  check(storage.files.some(f=>f.title===name+'.bin'&&f.size===2097162),'chunks');
  check(new TextDecoder().decode(await invoke('preview_file',{id:first.id}))==='Пример из Проводника','preview');
 }
 return {scan,update,summary,icon,card,test,busy:()=>busy,error:()=>storage.error};
}
