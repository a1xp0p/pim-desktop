'use strict';
// Секреты не являются реквизитами JSON. Новую версию пароля сначала сохраняем
// под собственным ключом и только затем меняем ссылку в карточке сервиса.
function serviceWorkspace(){
 let data=[];
 const fields={title:'Название',url:'URL и точки входа',purpose:'Назначение',state:'Состояние',environment:'Окружение',vendor:'Поставщик',support:'Поддержка',critical:'Критичность',hours:'Режим работы',check:'Проверка доступности',checked:'Последняя проверка и результат',backup:'Резервирование и восстановление',location:'Расположение копий',restored:'Контрольное восстановление',cost:'Стоимость и валюта',period:'Период оплаты',renew:'Дата продления',contract:'Договор',memo:'Примечание'};
 const secret=(id,action,value=null)=>invoke('service_secret',{id,action,value});
 const store=async next=>{await invoke('agenda_save',{area:'services',data:next});data=next;await notes.refresh()};
 const text=(k,label,v='',attr='')=>`<label>${label}<input name="${k}" ${attr} value="${esc(v||'')}"></label>`;
 function account(a={}){
  const el=document.createElement('fieldset');
  el.dataset.key=a.key||'';
  el.innerHTML=text('label','Название',a.label,'required')+text('site','URL',a.site)+text('login','Логин',a.login)+text('secret','Пароль','','type="password" autocomplete="new-password" '+(a.key?'placeholder="Оставьте пустым, чтобы сохранить"':'required'))+text('comment','Примечание',a.comment)+'<button type="button">Убрать запись</button>';
  el.querySelector('button').onclick=()=>el.remove();$('serviceAccounts').append(el);
 }
 async function edit(n){
  if(!await notes.finish())return;
  const inputs=Object.entries(fields).map(([k,label])=>['backup','memo','purpose','check'].includes(k)?`<label>${label}<textarea name="${k}">${esc(n?.[k]||'')}</textarea></label>`:text(k,label,n?.[k],k==='title'?'required maxlength="180"':k==='renew'?'type="date"':''));
  const form=agenda.modal('ИТ-сервис',inputs.slice(0,3).join('')+`<div class="row"><label>Категория<select name="cat">${catOptions(n?.cat||notes.folder())}</select></label><label>Ответственный<select name="owner">${personOptions(n?.owner)}</select></label></div>
  <details><summary>Эксплуатация и поддержка</summary>${inputs.slice(3,14).join('')}<h3>Зависимости</h3>${data.filter(s=>s.id!==n?.id&&!s.trash).map(s=>`<label class="personCheck"><input name="links" type="checkbox" value="${s.id}" ${n?.links?.includes(s.id)?'checked':''}>${esc(s.title)}</label>`).join('')}</details>
  <details><summary>Оплата и договор</summary>${inputs.slice(14,-1).join('')}</details>${inputs.at(-1)}
  <h3>Учётные записи</h3><div id="serviceAccounts"></div><button type="button" id="morePassword">＋ Пароль</button>`,async v=>{
   if(!v.title.trim())throw Error('Введите название');
   const now=Math.floor(Date.now()/1000);
   const item={id:n?.id||crypto.randomUUID(),created:n?.created||now,modified:now,cat:v.cat,owner:v.owner,accounts:[],links:new FormData(form).getAll('links')};
   for(const k of Object.keys(fields))item[k]=v[k];
   for(const el of form.querySelectorAll('fieldset')){
    const get=k=>el.querySelector('[name="'+k+'"]').value;
    const key=get('secret')?crypto.randomUUID():el.dataset.key;
    if(get('secret'))await secret(key,'save',get('secret'));
    item.accounts.push({key,label:get('label'),site:get('site'),login:get('login'),comment:get('comment')});
   }
   await store([item,...data.filter(x=>x.id!==item.id)]);
   for(const a of n?.accounts||[])if(!item.accounts.some(x=>x.key===a.key))await secret(a.key,'remove').catch(e=>status(String(e),true));
   await notes.open(item.id);
  });
  for(const a of n?.accounts||[])account(a);
  $('morePassword').onclick=()=>account()
 }
 function card(n){
  const r=$('reader');
  r.innerHTML=`<div class="cap">ИТ-сервис · ${esc(catName(n.cat))}</div><h2>${esc(n.title)}</h2><button class="primary" id="serviceEdit">${n.trash?'Восстановить':'Изменить'}</button>
   <p>Ответственный · ${esc(personName(n.owner))}</p>${Object.entries(fields).filter(([k])=>k!=='title'&&n[k]).map(([k,label])=>`<small>${label}</small><p class="letterText">${esc(n[k])}</p>`).join('')}
   ${data.filter(x=>n.links?.includes(x.id)).map(x=>`<button data-link="${x.id}">→ ${esc(x.title)}</button>`).join('')}
   ${n.accounts.map((a,i)=>`<hr><b>${esc(a.label)}</b><p>${esc(a.site)}<br>${esc(a.login)}<br>${esc(a.comment)}</p><button data-show="${i}">Показать пароль</button>`).join('')}
   ${n.trash?'':'<button id="serviceTrash">В удалённые</button>'}`;
  if(!n.trash)dataAI.servicePanel(r,n);
  $('serviceEdit').onclick=()=>n.trash?move(n):edit(n);
  if(!n.trash)$('serviceTrash').onclick=()=>move(n);
  for(const b of r.querySelectorAll('[data-link]'))b.onclick=()=>notes.open(b.dataset.link);
  for(const b of r.querySelectorAll('[data-show]'))b.onclick=async()=>{
   try{
    const a=n.accounts[b.dataset.show],value=await secret(a.key,'read');
    const f=agenda.modal(a.label,'<input readonly aria-label="Пароль">',async()=>{},'Закрыть');
    f.querySelector('input').value=value;f.querySelector('input').select();
    setTimeout(()=>{if(f.isConnected)$('agendaDialog').close()},20000)
   }catch(e){status(String(e),true)}
  }
 }
 async function move(n){
  try{await store(data.map(x=>x.id===n.id?{...x,trash:!x.trash}:x))}catch(e){status(String(e),true)}
 }
 $('newService').onclick=()=>edit();
 $('indexDisk').onclick=async()=>{
  if(!await notes.finish()||notes.busy())return;
  $('indexDisk').disabled=true;status('Индексация хранилища…');
  try{
   const [files,dirs,skipped]=await invoke('index_files');
   cats=(await invoke('load')).categories;tree=ordered();redrawFilters();list();await notes.refresh();
   status(`Добавлено файлов ${files} · Категорий ${dirs} · Пропущено ${skipped}`)
  }catch(e){status(String(e),true)}finally{$('indexDisk').disabled=false}
 };
 // Проверяем настоящую форму и одноразовую тестовую запись в хранилище ОС.
 async function test(){
  await notes.switchTo(true);await edit();
  const f=$('agendaDialog').querySelector('form');
  f.elements.namedItem('title').value='Проверка сервиса';$('morePassword').click();
  f.querySelector('[name=label]').value='Тест';
  const dummy=crypto.randomUUID();f.querySelector('[name=secret]').value=dummy;
  f.requestSubmit();
  for(let i=0;i<150&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
  const saved=await invoke('agenda_load',{area:'services'}),item=saved?.[0],key=item?.accounts[0]?.key;
  if($('agendaDialog').open||!key)throw Error('service form '+$('agendaError')?.textContent);
  try{
   if(JSON.stringify(saved).includes(dummy)||await secret(key,'read')!==dummy||!$('serviceEdit'))throw Error('service credential')
  }finally{await secret(key,'remove');await store(data.filter(n=>n.id!==item.id))}
  await notes.switchTo(false);
 }
 // Изменение только открытых полей. Массив учётных записей всегда берём из текущей карточки.
 async function updatePublic(id,patch){
  const old=data.find(x=>x.id===id);
  if(id&&(!old||old.trash))throw Error('Сервис недоступен');
  const item={...(old||{id:crypto.randomUUID(),accounts:[],links:[],created:Math.floor(Date.now()/1000)}),...patch,modified:Math.floor(Date.now()/1000)};
  await store([item,...data.filter(x=>x.id!==item.id)]);return {id:item.id}
 }
 return {updatePublic,fields,test,init:async()=>{data=await invoke('agenda_load',{area:'services'})||[]},list:()=>data.map(n=>({...n,service:true,body:[n.purpose,n.url,n.vendor,n.memo].filter(Boolean)})),card};
}
