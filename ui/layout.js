function panelLayout(workspace,left,toggle,data=false){
 let size={};
 // На небольшом экране оставляем место переписке. Сворачивание не удаляет форму ИИ.
 const chat=workspace.id==='hubView',aiFold=chat?document.createElement('button'):null;
 let aiChoice=null;
 if(chat){
  aiFold.textContent='ИИ';aiFold.hidden=true;toggle.parentElement.append(aiFold);
  aiFold.onclick=()=>{aiChoice=!$('hubRight').hidden;layout()}
 }
 // Область календаря и почты общая, но размеры сохраняются по имени раздела.
 let key=workspace.id==='aiWorkspace'?'pim.aiPanels':workspace.id==='agenda'?'pim.agendaPanels':data?'pim.dataPanels':'pim.taskPanels';
 try{size=JSON.parse(localStorage.getItem(key))||{}}catch{}
 const save=()=>{try{localStorage.setItem(key,JSON.stringify(size))}catch{}};
 const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
 const bars=['left','right'].map((side,i)=>{
  const el=document.createElement('div');
  el.className='split';el.tabIndex=0;
  el.setAttribute('role','separator');
  el.setAttribute('aria-orientation','vertical');
  el.setAttribute('aria-label',i?'Правая панель':'Левая панель');
  el.title='Перетащите границу · Двойной щелчок сбрасывает ширину';
  let origin;
  function adjust(n){
   size[side]=clamp(n,el.minimum,el.maximum);
   layout();
  }
  el.onpointerdown=e=>{
   if(e.button!==0)return;
   el.setPointerCapture(e.pointerId);
   origin={x:e.clientX,width:el.width};
   workspace.classList.add('dragging');el.classList.add('moving');
  };
  el.onpointermove=e=>{if(origin)adjust(origin.width+(e.clientX-origin.x)*(i?-1:1))};
  el.onlostpointercapture=()=>{origin=null;workspace.classList.remove('dragging');el.classList.remove('moving');save()};
  el.ondblclick=()=>{delete size[side];layout();save()};
  el.onkeydown=e=>{
   if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
   e.preventDefault();adjust(el.width+(e.key==='ArrowRight'?10:-10)*(i?-1:1));save();
  };
  workspace.append(el);return el;
 });
 function layout(){
  if(workspace.hidden||!workspace.clientWidth)return;
  const width=workspace.clientWidth,available=width-344;
  const talk=chat&&workspace.dataset.section==='talk';
  const compact=talk&&(aiChoice??width<980);
  if(chat){
   aiFold.hidden=!talk;aiFold.title=compact?'Показать помощника':'Скрыть помощника';
   aiFold.setAttribute('aria-expanded',String(!compact));
   $('hubRight').hidden=bars[1].hidden=compact;
  }
  // Четыре команды контактов должны помещаться без переноса.
  const minLeft=talk?322:188;
  // Доска объединяет колонки без изменения настроек списка.
  const board=workspace.id==='tasksView'&&!document.getElementById('kanban').hidden;
  const l=board||size.closed||talk&&width<800&&!compact?0:clamp(size.left??width*(data?.20:.18),minLeft,available-(compact?0:284));
  const r=compact?0:clamp(size.right??width*(data?.34:.30),284,available-l);
  left.hidden=bars[0].hidden=!l;
  toggle.setAttribute('aria-expanded',String(!!l));
  toggle.title=size.closed?'Развернуть панель категорий':'Свернуть панель статусов';
  if(['agenda','aiWorkspace','hubView'].includes(workspace.id))toggle.title=toggle.title.replace('категорий','навигации');
  else if(data)toggle.title=toggle.title.replace('категорий','категорий');
  toggle.setAttribute('aria-label',toggle.title);
  toggle.textContent=size.closed?'»':'«';
  workspace.style.gridTemplateColumns=(l?l+'px ':'')+'minmax(0,1fr) '+r+'px';
  bars.forEach((bar,i)=>{
   bar.style.left=(i?width-r:l)+'px';
   bar.width=i?r:l;bar.minimum=i?284:minLeft;bar.maximum=available-(i?l:r);
   for(const [k,v] of Object.entries({now:bar.width,min:bar.minimum,max:bar.maximum}))bar.setAttribute('aria-value'+k,Math.round(v));
  });
 }
 toggle.onclick=()=>{
  if(chat&&workspace.dataset.section==='talk'&&workspace.clientWidth<800&&!$('hubRight').hidden){aiChoice=true;size.closed=false}
  else size.closed=!size.closed;
  layout();save()
 };
 window.addEventListener('resize',layout);
 layout();
 layout.use=name=>{
  key='pim.panels.'+name;aiChoice=null;
  try{size=JSON.parse(localStorage.getItem(key))||{}}catch{size={}}
  layout();
 };
 return layout;
}
const tasksLayout=panelLayout(document.getElementById('tasksView'),document.getElementById('left'),document.getElementById('collapse'));
const notesLayout=panelLayout(document.getElementById('dataView'),document.getElementById('noteLeft'),document.getElementById('noteCollapse'),true);
