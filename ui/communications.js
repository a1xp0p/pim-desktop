'use strict';
const paperclip='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M21 11 12 20a6 6 0 0 1-8.5-8.5L13 2a4 4 0 0 1 5.7 5.7l-9.5 9.5a2 2 0 0 1-2.8-2.8L15 6"/></svg>';
// Старые профили хранят по одному адресу. Читаем их без перезаписи,
// при первом сохранении создаём строки со стабильными идентификаторами.
function addressesOf(p,id,archive=false){
 const fields=(p?.fields||[]).filter(f=>f.channel===id&&(archive||!f.archived)).map(f=>f.value);
 return [...new Set([p?.routes?.[id],...fields].filter(Boolean))]
}
function contactEditor(p,prefs,binding){
 const templates=['Организация','Должность','Подразделение','Дата рождения','Время рождения','Место рождения','Сайт','Адрес','Заметка','Своё поле'];
 const kinds={text:'Текст',memo:'Заметка',date:'Дата',time:'Время',number:'Число',url:'Ссылка',email:'Почта',tel:'Телефон'};
 const rows=structuredClone(p.fields||[]);
 for(const c of prefs.channels){
  const v=p.routes?.[c.id];
  if(v&&!rows.some(f=>f.channel===c.id&&f.value===v))rows.push(make(c.name,c.id,v))
 }
 function make(label,channel='',value=''){
  const c=prefs.channels.find(c=>c.id===channel);
  return {id:crypto.randomUUID(),label,value,channel,kind:c?.method==='email'?'email':channel==='phone'?'tel':({'Время рождения':'time','Заметка':'memo','Сайт':'url'})[label]||'text'}
 }
 const html=`<div id="contactFields"></div><div class="buttons"><select id="extraChannel" aria-label="Вид связи">${prefs.channels.map((c,i)=>`<option value="${i}">${esc(c.name)}</option>`).join('')}</select><button type="button" id="addRoute">+ Канал</button></div>
 <div class="buttons"><select id="extraField" aria-label="Реквизит">${templates.map(t=>`<option>${t}</option>`).join('')}</select><button type="button" id="addField">+ Поле</button></div>
 <details ${p.routes?.pimLogin?'open':''}><summary>Внутренний чат PIM</summary>${binding}</details>
 <details ${p.description?'open':''}><summary>Описание</summary><textarea name="description" rows="3">${esc(p.description||'')}</textarea></details>`;
 function mount(form){
  const box=form.querySelector('#contactFields');
  function add(f){
   const el=document.createElement('div'),c=prefs.channels.find(c=>c.id===f.channel);
   el.className='contactField';el.field=f;
   const control=()=>f.kind==='memo'?'<textarea rows="2"></textarea>':`<input type="${Object.hasOwn(kinds,f.kind)?f.kind:'text'}" ${f.kind==='number'?'step="any"':''}>`;
   el.innerHTML=`<div class="buttons"><input aria-label="Название поля" required maxlength="100" value="${esc(f.label)}">${c?`<small>${esc(c.name)}</small>`:`<select aria-label="Тип">${Object.entries(kinds).map(([v,n])=>`<option value="${v}" ${f.kind===v?'selected':''}>${n}</option>`).join('')}</select>`}<button type="button" title="Выше">↑</button><button type="button" title="Ниже">↓</button><button type="button" title="Убрать">×</button></div><div class="fieldValue">${control()}</div>`;
   const label=el.querySelector('input'),holder=el.lastElementChild;
   const setup=()=>{const v=holder.firstChild;v.value=f.value;v.required=true;v.placeholder=f.label==='Дата рождения'?'ДД.ММ или ДД.ММ.ГГГГ':'Значение';v.setAttribute('aria-label',f.label||'Значение')};
   setup();
   const select=el.querySelector('select');
   if(select)select.onchange=()=>{
    const old=f.kind;f.value=holder.firstChild.value;f.kind=select.value;
    const tmp=document.createElement('div');tmp.innerHTML=control();tmp.firstChild.value=f.value;
    if(tmp.firstChild.value!==f.value){select.value=f.kind=old;return status('Сначала измените значение поля',true)}
    holder.innerHTML=control();setup()
   };
   const [up,down,remove]=el.querySelectorAll('button');
   up.onclick=()=>{if(el.previousElementSibling)box.insertBefore(el,el.previousElementSibling)};
   down.onclick=()=>{if(el.nextElementSibling)box.insertBefore(el.nextElementSibling,el)};
   remove.onclick=()=>{
    if(holder.firstChild.value&&remove.textContent==='×'){remove.textContent='Убрать?';return}
    el.remove()
   };
   box.append(el);return f.label?holder.firstChild:label
  }
  rows.filter(f=>!f.archived).forEach(add);
  form.querySelector('#addRoute').onclick=()=>{const c=prefs.channels[+$('extraChannel').value];add(make(c.name,c.id)).focus()};
  form.querySelector('#addField').onclick=()=>{const v=$('extraField').value;add(make(v==='Своё поле'?'':v)).focus()}
 }
 function read(){
  const fields=Array.from($('contactFields').children,el=>({...el.field,label:el.querySelector('input').value.trim(),value:el.lastElementChild.firstChild.value.trim()}));
  const routes={};
  for(const f of fields)if(f.channel){
   if(fields.some(other=>other!==f&&other.channel===f.channel&&other.value===f.value))throw Error('Повторяется адрес канала');
   routes[f.channel]??=f.value
  }
  // Прошлые сообщения остаются доступны только для просмотра.
  for(const old of rows)if(old.channel&&!fields.some(f=>f.channel===old.channel&&f.value===old.value))
   fields.push({...old,id:fields.some(f=>f.id===old.id)?crypto.randomUUID():old.id,archived:true});
  return {fields,routes}
 }
 return {html,mount,read}
}
