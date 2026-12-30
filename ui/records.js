'use strict';
// Схема и карточки пишутся одним снимком. Связь со значением идёт по UUID,
// поэтому смена названия и порядка полей не меняет уже заполненные карточки.
function recordWorkspace(){
 let db={types:[],items:[]};
 const kinds={...dataAI.refs,auto:'Автонумерация',table:'Табличная часть',formula:'Формула',datetime:'Дата и время',period:'Период',money:'Сумма и валюта',percent:'Процент',text:'Строка',memo:'Многострочный текст',number:'Число',date:'Дата',url:'Веб-ссылка',choice:'Список',flag:'Флажок'};
 const typeOf=id=>db.types.find(t=>t.id===id);
 const used=(t,f)=>db.items.some(n=>n.type===t.id&&n.values[f.id]!=null&&n.values[f.id]!=='');
 const modes=(value)=>Object.entries(kinds).map(([k,label])=>`<option value="${k}" ${k===value?'selected':''}>${label}</option>`).join('');
 const display=(n,f)=>f.kind==='flag'?(n.values[f.id]?'Да':'Нет'):dataAI.showValue(f,n.values[f.id]);
 function choices(f){return (f.choices||'').split(';').map(x=>x.trim()).filter(Boolean)}
 function menu(){
  // Обновляем обе строки по одному справочнику. Создание связано с UUID
  // конкретного типа и не зависит от того, какой фильтр сейчас выбран.
  $('noteCenter').querySelectorAll('[data-record-type]').forEach(b=>b.remove());
  for(const type of db.types){
   const add=document.createElement('button'),filter=document.createElement('button');
   add.dataset.recordType=filter.dataset.recordType=filter.dataset.kind=type.id;
   add.className='outline';add.textContent='＋ '+type.name;
   add.title='Создать · '+type.name;
   add.onclick=async()=>{if(await notes.finish())edit(type)};
   filter.textContent=type.name;filter.title='Показать · '+type.name;
   $('fileInput').before(add);
   $('indexDisk').before(filter)
  }
 }
 async function save(next){
  await invoke('agenda_save',{area:'records',data:next});
  db=next;menu();await notes.refresh();
  if($('typeManager'))manager($('typeManager'))
 }
 function design(type){
  const t=type?structuredClone(type):{id:crypto.randomUUID(),name:'',fields:[]};
  const form=agenda.modal(type?'Настроить тип':'Новый тип данных',`<label>Название типа<input name="typeName" required maxlength="80" value="${esc(t.name)}" placeholder="Например, Оборудование"></label>
   <p class="sub">Название и категория есть в каждой записи. Для паролей используйте защищённые поля ИТ-сервиса.</p>
   <div id="schemaRows"></div><button type="button" id="moreField">＋ Поле</button>`,async v=>{
   t.name=v.typeName.trim();
   if(!t.name||db.types.some(x=>x.id!==t.id&&x.name.toLowerCase()===t.name.toLowerCase()))throw Error('Укажите уникальное название типа');
   const labels=new Set(['название','категория']);
   for(const f of t.fields){
    f.label=f.label.trim();
    if(!f.label||labels.has(f.label.toLowerCase()))throw Error('Названия полей должны быть непустыми и разными');
    labels.add(f.label.toLowerCase());
    if(f.kind==='choice'){
     const options=choices(f);
     if(!options.length||new Set(options).size!==options.length)throw Error('Проверьте варианты списка');
     if(db.items.some(n=>n.type===t.id&&n.values[f.id]&&!options.includes(n.values[f.id])))throw Error('Вариант списка уже используется')
    }
   }
   dataAI.validateSchema(t);
   await save({...db,types:type?db.types.map(x=>x.id===t.id?t:x):[...db.types,t]});
   notes.filterKind(t.id)
  });
  const rows=form.querySelector('#schemaRows');
  function draw(){
   rows.innerHTML=t.fields.map((f,i)=>`<fieldset data-index="${i}"><div class="row"><input aria-label="Название поля" data-prop="label" required maxlength="80" placeholder="Название поля" value="${esc(f.label)}"><select aria-label="Вид поля" data-prop="kind" ${used(t,f)?'disabled':''}>${modes(f.kind)}</select></div>
    ${f.kind==='choice'?`<input data-prop="choices" required placeholder="Варианты через точку с запятой" value="${esc(f.choices||'')}">`:''}
    ${f.kind==='formula'?`<input data-prop="formula" value="${esc(f.formula||'')}" placeholder="[Цена] * [Количество]" required>`:''}
    <label class="personCheck"><input data-prop="unique" type="checkbox" ${f.unique?'checked':''}>Уникальное</label>
    <div class="buttons"><label class="personCheck"><input data-prop="required" type="checkbox" ${f.required?'checked':''}> Обязательно</label>
    <button type="button" data-shift="-1" ${!i?'disabled':''}>↑</button><button type="button" data-shift="1" ${i===t.fields.length-1?'disabled':''}>↓</button>
    <button type="button" data-remove ${used(t,f)?'disabled title="Поле заполнено в карточках"':''}>Убрать</button></div></fieldset>`).join('')
  }
  rows.oninput=e=>{
   const k=e.target.dataset.prop;if(!k)return;
   const f=t.fields[e.target.closest('fieldset').dataset.index];
   f[k]=['required','unique'].includes(k)?e.target.checked:e.target.value;
   if(k==='kind')draw()
  };
  rows.onclick=e=>{
   const b=e.target.closest('button');if(!b)return;
   const i=+b.closest('fieldset').dataset.index;
   const [f]=t.fields.splice(i,1);
   if(b.dataset.shift)t.fields.splice(i+Number(b.dataset.shift),0,f);
   draw()
  };
  $('moreField').onclick=()=>{t.fields.push({id:crypto.randomUUID(),label:'',kind:'text'});draw();rows.lastChild.querySelector('input').focus()};
  if(!type)$('moreField').click();else draw()
 }
 function manager(root){
  root.id='typeManager';
  root.innerHTML='<h3>Типы данных</h3><button class="outline" data-new>＋ Тип данных</button>'+db.types.map(t=>{
   const count=db.items.filter(x=>x.type===t.id).length;
   return `<div class="buttons typeLine"><button data-edit="${t.id}">${esc(t.name)} · ${count}</button><button data-delete="${t.id}" ${count?'disabled title="Есть записи, включая удалённые"':''}>Удалить</button></div>`
  }).join('');
  root.onclick=e=>{
   const b=e.target.closest('button');if(!b)return;
   const d=b.dataset;
   if(d.delete)return agenda.modal('Удалить тип?',esc(typeOf(d.delete).name),async()=>{
    await save({...db,types:db.types.filter(t=>t.id!==d.delete)});notes.filterKind('all')
   },'Удалить');
   design(typeOf(d.edit))
  }
 }
 function control(n,f){
  const val=n?.values[f.id]??'',attr=`name="${f.id}" ${f.required?'required':''}`;
  if(f.kind==='flag')return `<label class="personCheck"><input type="checkbox" ${attr} ${val?'checked':''}>${esc(f.label)}</label>`;
  const input=dataAI.controls(f,val,attr)||(f.kind==='memo'?`<textarea rows="4" ${attr}>${esc(val)}</textarea>`:f.kind==='choice'?`<select ${attr}><option value="">Выберите…</option>${choices(f).map(o=>`<option ${val===o?'selected':''}>${esc(o)}</option>`).join('')}</select>`:
   `<input ${attr} type="${f.kind}" step="any" value="${esc(val)}">`);
  return `<label>${esc(f.label)}${f.required?' *':''}${input}</label>`
 }
 function edit(t,n){
  const form=agenda.modal(esc(t.name),`<label>Название<input name="title" maxlength="200" required value="${esc(n?.title||'')}"></label><label>Категория<select name="cat">${catOptions(n?.cat||notes.folder())}</select></label>${t.fields.map(f=>control(n,f)).join('')}`,async v=>{
   if(!v.title.trim())throw Error('Введите название');
   const now=Math.floor(Date.now()/1000),item={id:n?.id||crypto.randomUUID(),type:t.id,cat:v.cat,title:v.title.trim(),values:{},created:n?.created||now,modified:now,trash:false};
   for(const f of t.fields){
    if(['auto','formula'].includes(f.kind))continue;
    if(f.kind==='multi'){item.values[f.id]=new FormData(form).getAll(f.id);continue}
    const val=v[f.id]?.trim()||'';
    if(f.required&&!val)throw Error('Заполните поле «'+f.label+'»');
    if(f.kind==='url'&&val&&!webAddress(val))throw Error('Укажите ссылку HTTP или HTTPS');
    item.values[f.id]=f.kind==='flag'?!!val:f.kind==='number'&&val?Number(val):val
   }
   dataAI.validateItem(t,item,db.items);
   await save({...db,items:[item,...db.items.filter(x=>x.id!==item.id)]});
   await notes.open(item.id)
  })
 }
 function card(n){
  const t=typeOf(n.type),r=$('reader');
  r.innerHTML=`<div class="cap">${esc(t.name)} · ${esc(catName(n.cat))}</div><h2>${esc(n.title)}</h2>
   <button id="recordEdit" class="primary">${n.trash?'Восстановить':'Изменить'}</button>
   ${t.fields.map(f=>{
    const v=display(n,f),raw=n.values[f.id];
    if(f.kind==='table'&&Array.isArray(raw)&&raw.length){
     const rows=documentsAI.matrix(raw);
     return '<small>'+esc(f.label)+'</small><div class="rich" style="overflow:auto"><table>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</table></div>'
    }
    if(Object.hasOwn(dataAI.refs,f.kind)&&raw)return '<small>'+esc(f.label)+'</small>'+[raw].flat().map(id=>'<button data-record-link="'+esc(id)+'">'+esc(dataAI.showValue(f,id))+'</button>').join('');
    return `<small>${esc(f.label)}</small><p class="letterText mailHTML">${f.kind==='url'&&webAddress(v)?`<a href="${esc(webAddress(v))}">${esc(v)}</a>`:esc(v===''?'—':v)}</p>`
   }).join('')}<button id="recordRemove">${n.trash?'Удалить навсегда':'В удалённые'}</button>`;
  for(const b of r.querySelectorAll('[data-record-link]'))b.onclick=()=>objects.jump(b.dataset.recordLink).catch(e=>status(String(e),true));
  const toggle=async()=>{try{await save({...db,items:db.items.map(x=>x.id===n.id?{...x,trash:!x.trash}:x)})}catch(err){status(String(err),true)}};
  $('recordEdit').onclick=()=>n.trash?toggle():edit(t,n);
  $('recordRemove').onclick=()=>n.trash?agenda.modal('Удалить без восстановления?',esc(n.title),()=>save({...db,items:db.items.filter(x=>x.id!==n.id)}),'Удалить'):toggle()
 }
 // Проверяем создание через формы, сохранение в JSON и защиту заполненного поля.
 async function test(){
  const before=db;
  const submit=async form=>{
   form.requestSubmit();
   for(let i=0;i<150&&$('agendaDialog').open;i++)await new Promise(ok=>setTimeout(ok,20));
   if($('agendaDialog').open)throw Error('record form '+$('agendaError').textContent)
  };
  await notes.switchTo(true);
  try{
   design();
   const form=$('agendaDialog').firstChild;
   form.elements.typeName.value='Тип '+crypto.randomUUID();
   const label=form.querySelector('[data-prop=label]');
   label.value='Код';label.dispatchEvent(new Event('input',{bubbles:true}));
   await submit(form);
   const type=db.types.at(-1),field=type.fields[0];
   const action=()=>$('noteCenter').querySelector('.head [data-record-type="'+type.id+'"]');
   if(action()?.textContent!=='＋ '+type.name)throw Error('record action');
   design(type);const rename=$('agendaDialog').firstChild;
   rename.elements.typeName.value='Подписка '+type.id;
   await submit(rename);
   if(action().textContent!=='＋ Подписка '+type.id||!$('kinds').querySelector('[data-kind="'+type.id+'"]'))throw Error('record rename');
   await action().onclick();const entry=$('agendaDialog').firstChild;
   entry.elements.namedItem('title').value='Пример записи';
   entry.elements.namedItem(field.id).value='Проверка-123';
   await submit(entry);
   const disk=await invoke('agenda_load',{area:'records'});
   if(disk.items[0].values[field.id]!=='Проверка-123'||!$('recordEdit'))throw Error('record persistence');
   // Реквизит добавляем через штатный диалог, затем проверяем независимость от общего вида.
   notes.filterKind(type.id);
   $('data-configure').click();
   const row=$('data-fieldRows').lastElementChild;
   row.querySelector('input[type=checkbox]').click();
   row.querySelector('[data-step="-1"]').click();
   $('data-columnForm').requestSubmit();
   const key='field-'+field.id;
   $('data-columns').querySelector('[data-sort="'+key+'"]').click();
   notes.filterKind('all');
   if($('data-columns').querySelector('[data-col="'+key+'"]'))throw Error('column leaked');
   notes.filterKind(type.id);
   if($('data-rows').querySelector('[data-col="'+key+'"]')?.textContent!=='Проверка-123'||
    $('data-columns').querySelector('[aria-sort=ascending]')?.dataset.col!==key)throw Error('custom columns');
   design(type);
   if(!$('schemaRows').querySelector('[data-remove]').disabled)throw Error('record field protected');
   $('agendaDialog').close();
   localFilter='Проверка-123';await notes.search();
   if(!$('noteList').innerText.includes('Пример записи'))throw Error('record search')
  }finally{localFilter='';notes.filterKind('all');await save(before);await notes.switchTo(false)}
 }
 const put=item=>save({...db,items:[item,...db.items.filter(x=>x.id!==item.id)]});
 const putType=t=>save({...db,types:[...db.types.filter(x=>x.id!==t.id),t]});
 return {kinds,putType,put,schemas:()=>db.types,manager,card,test,typeOf,display,init:async()=>{db=await invoke('agenda_load',{area:'records'})||db;menu()},
  list:()=>db.items.map(n=>{
   const t=typeOf(n.type);
   return {...n,custom:t.name,body:[t.name,...t.fields.map(f=>f.label+' '+display(n,f))]}
  })};
}
