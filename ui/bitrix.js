'use strict';
// Импорт создаёт локальную копию. Сопоставляем пользователей только по точному адресу
// канала, при неоднозначности сохраняем исходные идентификаторы в описании.
function bitrixCard(c,kind,r,key,cat,stage){
 const deal=kind==='deal',owner=r.responsibleId||r.assignedById;
 function person(id){
  const found=id&&String(id)!==c.owner?people.filter(p=>addressesOf(p,c.id).includes(String(id))):[];
  return found.length===1?found[0].id:people[0].id
 }
 const deadline=String(deal?r.closeDate:r.deadline).slice(0,10);
 const title=String(r.title||'').trim()||'Bitrix24 № '+r.id;
 const code=String(r.stageId||'');
 const crmStage=deal?(stage||code):(+code>0?'Проект '+(r.groupId||0)+' · этап '+code:'');
 const state=deal?(/(^|:)LOSE$/.test(code)?6:r.closed==='Y'||r.closed===true||/(^|:)WON$/.test(code)?5:0):
  ({2:0,3:2,4:4,5:5,6:4,7:6}[r.status]??0);
 const description=[title.length>200?title:'',deal?r.comments:r.description,
  deal&&r.opportunity!=null?'Сумма '+r.opportunity+' '+(r.currencyId||''):'',
  owner?'Ответственный № '+owner:'',r.createdBy?'Постановщик № '+r.createdBy:'',
  code?'Код этапа '+code:'','Bitrix24 · '+key].filter(Boolean).join('\n');
 return {...newFields(title.slice(0,200)),cat,deal,bitrixId:key,crmStage:crmStage.slice(0,120),state,description,
  priority:[0,1,2].includes(Number(r.priority))?Number(r.priority):1,assignee:person(owner),requester:person(r.createdBy),
  due:/^\d{4}-\d\d-\d\d$/.test(deadline)&&!deadline.startsWith('0000')?deadline:''}
}
function bitrixName(r){
 return String(r.title||[r.lastName,r.name,r.secondName].filter(Boolean).join(' ')||'Bitrix24 № '+r.id).trim()
}
// Не привязываем телефон и почту CRM к отправке автоматически.
function bitrixContact(r,key,cat){
 const field=(label,value,kind='text')=>({id:crypto.randomUUID(),label,value,kind,channel:'',archived:false});
 const fields=[field('Bitrix24 ID',key)];
 for(const f of Array.isArray(r.fm)?r.fm:[]){
  const value=String(f.value||'').trim();
  if(value)fields.push(field(({PHONE:'Телефон',EMAIL:'Почта',WEB:'Сайт'})[f.typeId]||String(f.typeId||'Контакт'),value))
 }
 const title=bitrixName(r)||'Bitrix24';
 let name=title.slice(0,80),n=0;
 while(people.some(p=>p.name.toLowerCase()===name.toLowerCase()))name=title.slice(0,55)+' · B24 '+r.id+'-'+(++n);
 return {id:null,remove:false,cat,name,description:[r.comments,key].filter(Boolean).join('\n'),fields,routes:{}}
}

// Просмотр истории не меняет курсор фонового приёма. Запись в профиль
// выполняется только для отмеченных строк отдельной кнопкой.
function bitrixWindow(c,call){
 const dlg=document.createElement('dialog');
 dlg.id='bitrixWindow';
 dlg.innerHTML=`<div class="row"><h2>Bitrix24 · ${esc(c.name)}</h2><button class="primary">Закрыть</button></div>
 <div class="row"><select aria-label="Данные Bitrix24"><option value="task">Задачи</option><option value="chat">Сообщения</option><option value="deal">Сделки</option><option value="contact">Контакты</option><option value="company">Компании</option><option value="lead">Лиды</option></select>
 <select aria-label="Категория PIM">${catOptions(cats[0].id)}</select><select hidden aria-label="Диалог"></select>
 <button>Обновить</button></div><p class="sub"></p><div class="b24Rows"></div>
 <div class="row"><button>Выбрать все новые</button><button>Импортировать выбранные</button><button>Назад</button><button>Далее</button></div>`;
 document.body.append(dlg);
 const [close,kind,cat,peer,reload,info,box,all,apply,prev,next]=dlg.querySelectorAll('button,select,p,.b24Rows');
 let rows=[],starts=[0],cursor=null,busy=false;
 const stages=new Map();
 close.onclick=()=>dlg.close();dlg.onclose=()=>dlg.remove();
 dlg.oncancel=e=>{if(busy)e.preventDefault()};
 const run=fn=>async()=>{
  if(busy)return;
  busy=dlg.inert=true;
  try{await fn()}catch(err){info.textContent=String(err)}
  finally{busy=dlg.inert=false}
 };
 function known(key){
  return tasks.some(t=>t.bitrixId===key)||people.some(p=>p.fields?.some(f=>f.label==='Bitrix24 ID'&&f.value===key))
 }
 function draw(){
  box.innerHTML=rows.map(({r,key,stage},i)=>`<label class="personCheck"><input type="checkbox" value="${i}" ${known(key)?'disabled':''}>
  <span>№ ${esc(r.id)} · ${esc(bitrixName(r))} <small>${esc(stage||r.stageId||'')} ${known(key)?' · уже в PIM':''}</small></span></label>`).join('');
  info.textContent=rows.length?(['task','deal'].includes(kind.value)?'Новые карточки в разделе «Задачи».':'Новые записи в справочнике контактов.')+' Повторный импорт пропускает существующие записи.':'Нет данных';
 }
 async function load(reset=false){
  const chat=kind.value==='chat';
  if(reset)starts=[0];
  const start=starts.at(-1);
  rows=[];cursor=null;box.replaceChildren();info.textContent='Чтение…';
  prev.disabled=starts.length===1;next.disabled=true;
  cat.hidden=all.hidden=apply.hidden=chat;peer.hidden=!chat;
  next.textContent=chat?'Раньше':'Далее';
  if(chat){
   if(reset){
    peer.replaceChildren();
    for(const d of (await call('dialogs')).dialogs)peer.add(new Option(d.name,d.peer))
   }
   if(!peer.value){info.textContent='Нет недавних диалогов';return}
   const batch=await call('poll',{peer:peer.value,before:start});
   const items=batch.rows.sort((a,b)=>Number(a.remote)-Number(b.remote));
   box.innerHTML=items.map(m=>`<article><small>${m.incoming?'Автор № '+esc(m.author):'Я'} · ${stamp(m.at)}</small><div>${esc(m.body)}</div></article>`).join('');
   box.scrollTop=box.scrollHeight;
   info.textContent=items.length?'Просмотр без сохранения. Для автоматического приёма привяжите диалог через «Чаты».':'Нет сообщений';
   if(items.length===50)cursor=Number(items[0].remote)
  }else{
   const page=await call('import',{kind:kind.value,start});
   for(const r of page.rows){
    const key=page.portal+'/'+kind.value+'/'+r.id;
    if(kind.value==='deal'){
     const category=Number(r.categoryId||0);
     if(!stages.has(category)){
      // При недостатке прав оставляем код стадии, чтобы не потерять данные.
      try{stages.set(category,new Map((await call('stages',{category})).map(s=>[s.STATUS_ID,s.NAME])))}
      catch{stages.set(category,new Map())}
     }
     rows.push({r,key,stage:stages.get(category).get(r.stageId)})
    }else rows.push({r,key})
   }
   cursor=page.next;draw()
  }
  next.disabled=!cursor
 }
 kind.onchange=reload.onclick=run(()=>load(true));
 peer.onchange=run(()=>{starts=[0];return load()});
 next.onclick=run(()=>{starts.push(cursor);return load()});
 prev.onclick=run(()=>{starts.pop();return load()});
 all.onclick=()=>{
  const inputs=[...box.querySelectorAll('input:enabled')],checked=inputs.some(x=>!x.checked);
  for(const x of inputs)x.checked=checked
 };
 apply.onclick=run(async()=>{
  let count=0;
  try{
   for(const input of box.querySelectorAll('input:checked')){
    const {r,key,stage}=rows[input.value];
    if(known(key))continue;
    if(['task','deal'].includes(kind.value)){
     const fields=bitrixCard(c,kind.value,r,key,cat.value,stage);
     tasks.push(await invoke('write_task',{id:null,revision:0,fields}))
    }else people=await invoke('person',bitrixContact(r,key,cat.value));
    count++
   }
  }catch(err){throw Error('Добавлено '+count+'. '+String(err))}
  finally{redrawFilters();list(true);draw()}
  info.textContent=count?'Добавлено в PIM · '+count:'Отметьте новые записи'
 });
 dlg.showModal();reload.click()
}

// Проверка в изолированном WebView без сети и ключей рабочего профиля.
async function testBitrixBoard(check,id){
 const channel={id:'bitrix',owner:'1'};
 const draft=bitrixCard(channel,'task',{id:4,status:'3',title:'Тест',deadline:'2027-01-03T08:00:00+03:00',priority:'2'},'test/task/4',cats[0].id);
 check(draft.due==='2027-01-03'&&draft.state===2&&draft.priority===2&&!draft.deal,'Bitrix task');
 const deal=bitrixCard(channel,'deal',{id:1,title:'Пример',stageId:'C1:WON',opportunity:55},'test/deal/1',cats[0].id,'Успешно');
 check(deal.deal&&deal.state===5&&deal.crmStage==='Успешно','Bitrix deal');
 bitrixWindow(channel,async op=>{
  if(op==='dialogs')return {dialogs:[{name:'Пример',peer:'chat1'}]};
  if(op==='poll')return {rows:[{remote:'1',body:'<test>',at:1,author:'2',incoming:true}]};
  if(op==='stages')return [{STATUS_ID:'NEW',NAME:'Начало'}];
  return {portal:'https://example.invalid',rows:[{title:'Пример',id:1,stageId:'NEW'}],next:null}
 });
 const win=$('bitrixWindow'),kind=win.querySelector('select');
 await new Promise(resolve=>setTimeout(resolve,0));
 check(win.querySelector('.b24Rows input')&&!win.inert,'Bitrix preview');
 const buttons=win.querySelectorAll('button');
 for(const k of ['task','deal','company']){
  kind.value=k;await kind.onchange();
  const key='https://example.invalid/'+k+'/1';
  if(!win.querySelector('.b24Rows input').disabled){
   buttons[2].click();await buttons[3].onclick()
  }
  check(win.querySelector('.b24Rows input').disabled,'Bitrix duplicate '+k);
  if(k==='company')check(people.filter(p=>p.fields.some(f=>f.value===key)).length===1,'Bitrix company');
  else{
   const found=tasks.filter(t=>t.bitrixId===key);
   check(found.length===1&&found[0].deal===(k==='deal')&&(k!=='deal'||found[0].crmStage==='Начало'),'Bitrix import '+k)
  }
 }
 kind.value='chat';await kind.onchange();
 check(win.querySelector('article').textContent.includes('<test>')&&!win.querySelector('test'),'Bitrix chat');
 win.close();
 const type=$('detail').querySelector('[data-key=deal]');
 type.value='deal';type.dispatchEvent(new Event('change',{bubbles:true}));
 await flush();await openKanban();
 const lanes=$('kanban').querySelector('.lanes');
 lanes.ondragstart({target:lanes.querySelector('[data-id="'+id+'"]'),dataTransfer:new DataTransfer()});
 await lanes.ondrop({target:lanes.querySelector('[data-index="2"]'),preventDefault(){}});
 const saved=(await invoke('load')).tasks.find(t=>t.id===id);
 check(saved.deal&&saved.crmStage==='Переговоры'&&saved.state===0,'kanban move');
 await lanes.onclick({target:lanes.querySelector('[data-id="'+id+'"]')});
 check(!$('kanban').hidden&&$('left').hidden&&$('taskList').hidden&&selected.id===id&&
  $('detail').querySelector('[data-key=crmStage]').value==='Переговоры','open kanban card');
 await kanban.add();
 check(!$('newTask').open&&$('detail').querySelector('.draftFields'),'inline draft');
 $('detail').querySelector('[data-cancel]').click();
 await $('kanban').querySelector('[data-list]').onclick();
 check($('kanban').hidden&&!$('taskList').hidden&&selected.id===id,'return to list')
}
