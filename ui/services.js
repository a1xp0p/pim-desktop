'use strict';
// Секреты не являются реквизитами JSON. Новую версию пароля сначала сохраняем
// под собственным ключом и только затем меняем ссылку в карточке сервиса.

// История хранится отдельно от открытых полей карточки и контекста ИИ.
function itPanel(root,selectService){
 const api=request=>invoke('messenger',{request});
 const actions=document.createElement('div'),result=document.createElement('div');
 root.append(actions,result);
 actions.innerHTML='<button type="button">Загрузить снимки</button>';
 if(selectService.tagName==='SELECT'){
  actions.innerHTML+='<button type="button">Получить одноразовый код</button>';
  selectService.onchange=()=>result.replaceChildren();
 }
 const buttons=actions.querySelectorAll('button');
 async function request(pair){
  const id=selectService.value;
  if(!id)return;
  result.textContent='Подключение…';
  buttons.forEach(b=>b.disabled=true);
  try{
   const reply=await api({op:pair?'itpair':'ithistory',id});
   if(id!==selectService.value||!actions.isConnected)return;
   if(pair){
    result.textContent='Сервер '+reply.address+' · один снимок в течение 10 минут. Оставайтесь в сеансе PIM.';
    const code=document.createElement('input');
    code.readOnly=true;code.value=reply.code;code.style.width='100%';
    code.onclick=()=>code.select();result.append(code);code.select();
    setTimeout(()=>code.remove(),600000);
    return
   }
   result.textContent=reply.length?'Снимков · '+reply.length:'Снимков пока нет';
   reply.forEach(({received,report},i)=>{
    const block=document.createElement('details'),head=document.createElement('summary'),pre=document.createElement('pre');
    head.textContent=report.host+' · получено '+new Date(received*1000).toLocaleString();
    block.open=i===0;block.append(head);result.append(block);
    const prev=reply[i+1]?.report.facts;
    if(prev){
     const changes=[...new Set([...Object.keys(prev),...Object.keys(report.facts)])].filter(k=>JSON.stringify(prev[k])!==JSON.stringify(report.facts[k]));
     block.append('Изменились разделы относительно предыдущего снимка · '+(changes.join(', ')||'нет'));
    }
    pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;user-select:text';
    pre.textContent=JSON.stringify(report,null,2);block.append(pre);
   });
  }catch(e){result.textContent='Проверьте вход по HTTPS и поддержку ИТ-агента на сервере. '+String(e)}
  finally{buttons.forEach(b=>b.disabled=false)}
 }
 buttons[0].onclick=()=>request(false);
 if(buttons[1])buttons[1].onclick=()=>request(true);
}
function itSettings(body,right){
 right.append('Используется активное HTTPS-подключение из раздела «Профиль → Сервер PIM». Создайте отдельный ИТ-сервис для каждого узла. Код разрешает только отправку в выбранную карточку. Повторный выпуск в этом сеансе заменяет прежний код.');
 const label=document.createElement('label'),select=document.createElement('select');
 label.textContent='ИТ-сервис';label.append(select);body.append(label);
 for(const n of services.list().filter(x=>!x.trash))select.add(new Option(n.title+' · '+n.id.slice(0,8),n.id));
 if(!select.options.length){body.append('Сначала создайте ИТ-сервис в разделе «Данные».');return}
 itPanel(body,select)
}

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
  if(!n.trash)itPanel(r,{value:n.id});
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

// Только --self-test с отдельным профилем. Сервер слушает loopback,
// временный код забирает тестовый процесс из каталога этой самопроверки.
async function testInventory(profile){
 const [_,mode,ca]=profile.test_phase.split(':');
 const api=request=>invoke('messenger',{request});
 const address='https://127.0.0.1:'+profile.test_port;
 await api({op:'login',address,user:'inventory',password:'test',remember:false,ca});
 try{
  const title='Проверка инвентаризации';
  let item=services.list().find(x=>x.title===title);
  if(!item){
   if(mode!=='send')throw Error('Карточка не сохранилась');
   const {id}=await services.updatePublic(null,{title,memo:'Контрольное описание',cat:'00000000-0000-0000-0000-000000000000'});
   item=services.list().find(x=>x.id===id);
  }
  if(item.memo!=='Контрольное описание')throw Error('Изменились ручные поля');
  const id=item.id;
  const wait=async(fn,label,n=300)=>{
   for(let i=0;i<n;i++){if(fn())return;await new Promise(r=>setTimeout(r,100))}
   throw Error(label)
  };
  if(mode==='send'){
   await desk.open('settings');
   document.querySelector('[data-page=itAgent]').click();
   const body=$('hubBody'),select=body.querySelector('select');
   select.value=id;
   const pair=[...body.querySelectorAll('button')].find(x=>x.textContent.includes('одноразовый'));
   pair.click();
   await wait(()=>body.querySelector('input[readonly]'),'Код не выдан');
   if(!body.textContent.includes(address))throw Error('Адрес сервера');
   const before=await api({op:'ithistory',id});
   await invoke('test_inventory_code',{code:body.querySelector('input[readonly]').value});
   let accepted=false;
   for(let i=0;i<180;i++){
    await new Promise(r=>setTimeout(r,1000));
    const rows=await api({op:'ithistory',id});
    if(rows.length>before.length){accepted=true;break}
   }
   if(!accepted)throw Error('Агент не отправил снимок');
  }
  await notes.open(id);
  const reader=$('reader');
  const load=[...reader.querySelectorAll('button')].find(x=>x.textContent==='Загрузить снимки');
  if(!load)throw Error('Нет кнопки в карточке');
  load.click();
  await wait(()=>reader.querySelector('details pre'),'Снимок не отображается');
  const rows=await api({op:'ithistory',id});
  const visible=[...reader.querySelectorAll('details pre')].map(el=>JSON.parse(el.textContent));
  if(!visible.length||JSON.stringify(visible)!==JSON.stringify(rows.map(x=>x.report))||
     !visible[0].facts.OS?.length||!visible[0].host)throw Error('Содержимое карточки');
  if(mode==='read'&&(visible.length!==2||!reader.textContent.includes('Изменились разделы')))throw Error('Сравнение истории');
 }finally{await api({op:'logout'})}
}
