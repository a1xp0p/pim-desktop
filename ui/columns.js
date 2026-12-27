'use strict';
// Обе таблицы используют одинаковые жесты, но независимые элементы и раскладки.
function setupColumns(refresh,warn,prefix=''){
 const el=id=>document.getElementById(prefix?({items:'noteList',taskTable:'dataTable'}[id]||prefix+id):id);
 if(prefix){
  const copy=document.getElementById('columnDialog').cloneNode(true);
  for(const node of [copy,...copy.querySelectorAll('[id]')])node.id=prefix+node.id;
  copy.setAttribute('aria-labelledby',prefix+'columnTitle');document.body.append(copy)
 }
 const header=el('columns'), table=el('taskTable'), dialog=el('columnDialog');
 let defaults=[
  ['number','№',52],['name','Задача',210],['state','Статус',120],
  ['due','Срок',99],['assignee','Исполнитель',128],['requester','Постановщик',128],['cat','Категория',123],
  ['priority','Приоритет',112],['created','Создана',150],['modified','Изменена',150]
 ].map(([key,title,width])=>({key,title,width,visible:true}));
 const copy=items=>items.map(item=>({...item}));
 const min=44,max=1600;
 const limit=n=>Math.max(min,Math.min(max,Math.round(n)));
 let config=copy(defaults),visible=[],draft=[],key='',drag=null,lastHeader='';
 let scope='',order={sort:'modified',direction:-1};
 function load(test,columns,kind='',title=''){
  if(columns){
   defaults=columns;scope=kind;
   key=test?'pim.testDataColumns.v1':'pim.dataColumns.v1';
   el('columnTitle').textContent='Колонки · '+title;
   order={sort:'modified',direction:-1}
  }else key=test?'pim.testColumns.v2':'pim.taskColumns.v1';
  config=copy(defaults);
  try{
   const layouts=JSON.parse(localStorage.getItem(key));
   const saved=scope?layouts?.[scope]:null;
   const stored=scope?saved?.columns:layouts;
   if(saved&&defaults.some(c=>c.key===saved.sort))order={sort:saved.sort,direction:saved.direction===1?1:-1};
   if(!Array.isArray(stored))return;
   const pending=new Map(defaults.map(c=>[c.key,c]));
   const result=[];
   for(const item of stored){
    const c=pending.get(item?.key);
    if(!c)continue;
    pending.delete(c.key);
    result.push({...c,width:Number.isFinite(item.width)?limit(item.width):c.width,visible:item.visible!==false});
   }
   for(const c of pending.values())result.push({...c});
   if(result.some(c=>c.visible))config=result;
  }catch{warn('Не удалось прочитать настройки колонок')}
 }
 function save(){
  try{
   const columns=config.map(({key,width,visible})=>({key,width,visible}));
   // Для пользовательских типов ключом служит UUID, сохраняющийся при переименовании.
   let layouts;
   if(scope){try{layouts=JSON.parse(localStorage.getItem(key))}catch{layouts={}}}
   const value=scope?{...layouts,[scope]:{columns,...order}}:columns;
   localStorage.setItem(key,JSON.stringify(value));
  }catch{warn('Не удалось сохранить настройки колонок на этом устройстве')}
 }
 function size(){
  // Ширины служат весами: не теряем выбранные пропорции при перемещении границ.
  const total=visible.reduce((sum,c)=>sum+c.width,0);
  table.style.width='100%';
  visible.forEach((c,i)=>{
   el('widths').children[i].style.width=(100*c.width/total)+'%';
   header.children[i].querySelector('.grip').setAttribute('aria-valuenow',c.width);
  });
 }
 function render(sort,direction){
  visible=config.filter(c=>c.visible);
  const signature=JSON.stringify([visible.map(c=>[c.key,c.title]),sort,direction]);
  if(signature!==lastHeader){
   lastHeader=signature;
   el('widths').innerHTML=visible.map(()=>'<col>').join('');
   header.innerHTML=visible.map(c=>{
    const sorted=c.key===sort;
    const label=c.title+(sorted?(direction===1?' ↑':' ↓'):'');
    return `<th scope="col" data-col="${esc(c.key)}" aria-sort="${sorted?(direction===1?'ascending':'descending'):'none'}">
     <button draggable="true" data-sort="${esc(c.key)}" title="${esc(c.title)} · Перетащите для перемещения">${esc(label)}</button>
     <span class="grip" role="separator" aria-orientation="vertical" aria-label="Ширина: ${esc(c.title)}" aria-valuemin="${min}" aria-valuemax="${max}" tabindex="0" title="Потяните границу · Двойной щелчок сбрасывает ширину"></span></th>`;
   }).join('');
  }
  size();
 }
 const column=handle=>visible[handle.closest('th').cellIndex];
 header.onpointerdown=e=>{
  if(!e.target.matches('.grip')||e.button!==0)return;
  e.preventDefault();
  const grip=e.target,c=column(grip),x=e.clientX,width=c.width;
  grip.setPointerCapture(e.pointerId);
  grip.classList.add('sizing');
  grip.onpointermove=event=>{
   c.width=limit(width+event.clientX-x);
   size();
  };
  grip.onlostpointercapture=()=>{
   grip.onpointermove=null;grip.classList.remove('sizing');save();
  };
 };
 header.ondblclick=e=>{
  if(!e.target.matches('.grip'))return;
  const c=column(e.target);
  c.width=defaults.find(item=>item.key===c.key).width;
  size();save();
 };
 header.onkeydown=e=>{
  if(!e.target.matches('.grip')||!['ArrowLeft','ArrowRight'].includes(e.key))return;
  e.preventDefault();
  const c=column(e.target);
  c.width=limit(c.width+(e.key==='ArrowRight'?8:-8));size();save();
 };
 function clearMarkers(){
  for(const th of header.children)th.classList.remove('before','after');
 }
 header.ondragstart=e=>{
  const button=e.target.closest('button');
  if(!button)return;
  drag=button.dataset.sort;
  e.dataTransfer.effectAllowed='move';
  e.dataTransfer.setData('text/plain',drag);
 };
 function target(e){
  const th=e.target.closest('th');
  if(!drag||!th||th.dataset.col===drag)return;
  const rect=th.getBoundingClientRect();
  return {th,after:e.clientX>rect.left+rect.width/2};
 }
 header.ondragover=e=>{
  clearMarkers();
  const hit=target(e);
  if(!hit)return;
  e.preventDefault();e.dataTransfer.dropEffect='move';
  hit.th.classList.add(hit.after?'after':'before');
 };
 header.ondragleave=e=>{if(!header.contains(e.relatedTarget))clearMarkers()};
 header.ondragend=()=>{drag=null;clearMarkers()};
 header.ondrop=e=>{
  const hit=target(e);
  if(!hit)return;
  e.preventDefault();
  const [moved]=config.splice(config.findIndex(c=>c.key===drag),1);
  const index=config.findIndex(c=>c.key===hit.th.dataset.col);
  config.splice(index+Number(hit.after),0,moved);
  drag=null;clearMarkers();save();refresh();
 };
 function fields(){
  el('fieldRows').innerHTML=draft.map((c,i)=>`<div class="fieldRow" data-i="${i}">
   <label><input type="checkbox" ${c.visible?'checked':''}>${esc(c.title)}</label>
   <input type="number" step="1" min="${min}" max="${max}" required value="${c.width}" aria-label="Ширина: ${esc(c.title)}">
   <div><button type="button" aria-label="${esc(c.title)} выше" data-step="-1" ${i===0?'disabled':''}>↑</button>
   <button type="button" aria-label="${esc(c.title)} ниже" data-step="1" ${i===draft.length-1?'disabled':''}>↓</button></div></div>`).join('');
  guard();
 }
 function guard(){
  const single=draft.filter(c=>c.visible).length===1;
  for(const checkbox of el('fieldRows').querySelectorAll('[type=checkbox]')){
   checkbox.disabled=single&&checkbox.checked;
  }
 }
 el('configure').onclick=()=>{
  if(!key)return;
  draft=copy(config);fields();dialog.showModal();
 };
 el('fieldRows').oninput=e=>{
  const c=draft[e.target.closest('.fieldRow').dataset.i];
  if(e.target.type==='checkbox'){c.visible=e.target.checked;guard()}
  else c.width=e.target.value;
 };
 el('fieldRows').onclick=e=>{
  const button=e.target.closest('button');
  if(!button)return;
  const i=Number(button.closest('.fieldRow').dataset.i),j=i+Number(button.dataset.step);
  [draft[i],draft[j]]=[draft[j],draft[i]];
  fields();
  el('fieldRows').children[j].querySelector('[data-step="'+button.dataset.step+'"]').focus();
 };
 el('cancelColumns').onclick=()=>dialog.close();
 el('defaultColumns').onclick=()=>{draft=copy(defaults);fields()};
 el('columnForm').onsubmit=e=>{
  e.preventDefault();
  if(!draft.some(c=>c.visible))return;
  config=draft.map(c=>({...c,width:limit(Number(c.width))}));
  dialog.close();save();refresh();el('items').scrollLeft=0;
 };
 function test(check){
  // Самопроверка сохраняет отдельную тестовую раскладку.
  if(localStorage.getItem(key)){
   check(visible[0].key==='name'&&visible[0].width===248&&!visible.some(c=>c.key==='modified'),'restored columns');
  }
  el('configure').click();el('defaultColumns').click();el('columnForm').requestSubmit();
  check(visible.length===defaults.length&&visible.some(c=>c.key==='requester')&&visible[0].key==='number'&&visible[1].width===210,'default layout');
  const transfer=new DataTransfer();
  const dragEvent=(type,target,x=0)=>target.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:x}));
  const destination=header.children[1];
  dragEvent('dragstart',header.querySelector('[data-sort=number]'));
  dragEvent('dragover',destination,destination.getBoundingClientRect().right-1);
  dragEvent('drop',destination,destination.getBoundingClientRect().right-1);
  check(visible[0].key==='name'&&visible[1].key==='number','drag header');
  el('configure').click();el('defaultColumns').click();
  el('fieldRows').querySelector('[data-step="1"]').click();
  const width=el('fieldRows').querySelector('[type=number]');
  width.value='248';width.dispatchEvent(new Event('input',{bubbles:true}));
  el('fieldRows').lastElementChild.querySelector('[type=checkbox]').click();
  el('columnForm').requestSubmit();
  check(header.children.length===defaults.length-1&&header.firstElementChild.dataset.col==='name','column order and visibility');
  const grip=header.querySelector('.grip');
  grip.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  check(visible[0].width===256&&Math.abs(table.offsetWidth-el('items').clientWidth)<3,'resize column');
  grip.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));
  check(el('rows').querySelector('td').dataset.col==='name','cells follow header');
 }
 function sortBy(sort){
  order={sort,direction:sort===order.sort?-order.direction:1};save()
 }
 return {load,render,test,sortBy,get order(){return order},get visible(){return visible}};
}
