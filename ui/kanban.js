'use strict';
// Этапы общие для задач и сделок. Пустое значение сохраняет смысл старых карточек.
function crmStages(){
 return [...new Set(['Новая','Переговоры','Предложение','Согласование','Успешно','Отказ',...tasks.filter(t=>!t.trash).map(t=>t.crmStage).filter(Boolean)])]
}
async function openKanban(){
 if(!ready||!await flush())return;
 const dlg=$('kanban');
 dlg.innerHTML=`<div class="row"><h2>Канбан</h2>
 <select aria-label="Тип карточки"><option value="">Задачи и сделки</option><option value="task">Задачи</option><option value="deal">Сделки</option></select>
 <input type="search" placeholder="Название, этап, исполнитель" aria-label="Поиск по доске">
 <label><input type="checkbox"> Только активные</label>
 <button class="primary">Закрыть</button></div>
 <p class="sub">Перетащите карточку на другой этап CRM или откройте её для редактирования. Статус задачи меняется отдельно.</p>
 <div class="lanes"></div>`;
 const [kind,search,active,close,lanes]=dlg.querySelectorAll('select,input,button,.lanes');
 let moving=false,drag='',stages=['',...crmStages()];
 function draw(){
  const q=search.value.trim().toLowerCase();
  const groups=new Map(stages.map(s=>[s,[]]));
  for(const t of tasks){
   if(t.trash||active.checked&&t.state>=5||kind.value&&kind.value!==(t.deal?'deal':'task'))continue;
   if(q&&![t.name,t.number,t.crmStage,personName(t.assignee)].join(' ').toLowerCase().includes(q))continue;
   const key=t.crmStage||'';
   if(!groups.has(key)){groups.set(key,[]);stages.push(key)}
   groups.get(key).push(t)
  }
  lanes.innerHTML=[...groups].map(([stage,items],i)=>`<div class="lane" data-index="${i}"><strong>${esc(stage||'Без этапа')} <small>${items.length}</small></strong>
   ${items.map(t=>`<button draggable="true" data-id="${t.id}"><small>${t.deal?'Сделка':'Задача'} № ${t.number} · ${esc(sharedTasks.phaseName(t))}</small>
   <b>${esc(t.name)}</b><span>${esc(personName(t.assignee))} <time class="${late(t)?'late':''}">${esc(t.due)}</time></span></button>`).join('')}</div>`).join('')
 }
 kind.onchange=active.onchange=search.oninput=draw;
 close.onclick=()=>dlg.close();
 lanes.onclick=e=>{
  const t=tasks.find(t=>t.id===e.target.closest('button')?.dataset.id);
  if(!t||moving)return;
  dlg.close();selected=t;view=null;localFilter='';
  for(const id of ['sharedFilter','categoryFilter','assigneeFilter','requesterFilter'])$(id).value='';
  list();$('items').querySelector('.selected')?.scrollIntoView({block:'nearest'})
 };
 lanes.ondragstart=e=>{
  drag=e.target.closest('button')?.dataset.id||'';
  if(drag)e.dataTransfer.setData('text/plain',drag)
 };
 function clear(){lanes.querySelector('.target')?.classList.remove('target')}
 lanes.ondragend=()=>{clear();drag=''};
 lanes.ondragover=e=>{
  const lane=e.target.closest('.lane');clear();
  if(drag&&lane){e.preventDefault();lane.classList.add('target')}
 };
 // Записываем с текущей ревизией. При конфликте карточка остаётся в прежней колонке.
 lanes.ondrop=async e=>{
  e.preventDefault();clear();
  const t=tasks.find(t=>t.id===drag),crmStage=stages[e.target.closest('.lane')?.dataset.index];
  drag='';
  if(!t||moving||crmStage===undefined||crmStage===t.crmStage)return;
  moving=dlg.inert=true;
  try{
   Object.assign(t,await invoke('write_task',{id:t.id,revision:t.revision,fields:{...t,crmStage}}));
   draw();list()
  }catch(err){dlg.querySelector('p').textContent=String(err)}
  finally{moving=dlg.inert=false}
 };
 dlg.oncancel=e=>{if(moving)e.preventDefault()};
 draw();dlg.showModal()
}
document.getElementById('boardButton').onclick=openKanban;
