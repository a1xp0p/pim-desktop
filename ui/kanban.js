'use strict';
// Этапы общие для задач и сделок. Пустое значение сохраняет смысл старых карточек.
function crmStages(){
 return [...new Set(['Новая','Переговоры','Предложение','Согласование','Успешно','Отказ',...tasks.filter(t=>!t.trash).map(t=>t.crmStage).filter(Boolean)])]
}
let kanban=null;
async function openKanban(){
 if(kanban||!ready||!await flush())return;
 const board=$('kanban');
 board.innerHTML=`<div class="row"><button data-list>← Список</button><h2>Канбан</h2>
 <button class="primary" data-add>＋ Создать</button></div><div class="row">
 <select aria-label="Тип карточки"><option value="">Задачи и сделки</option><option value="task">Задачи</option><option value="deal">Сделки</option></select>
 <input type="search" placeholder="Название, этап, исполнитель" aria-label="Поиск по доске">
 <label><input type="checkbox"> Только активные</label>
 </div>
 <p class="sub">Перетащите карточку на другой этап CRM или откройте её для редактирования. Статус задачи меняется отдельно.</p>
 <div class="lanes"></div>`;
 const [kind,search,active,lanes]=board.querySelectorAll('select,input,.lanes');
 const detail=$('detail');
 function available(){
  if(kanban?.draft)status('Создайте карточку или отмените ввод справа',true);
  return kanban&&!moving&&!kanban.draft
 }
 function close(){
  if(!available())return false;
  kanban=null;board.hidden=true;$('taskList').hidden=false;
  board.replaceChildren();tasksLayout();list();
  $('items').querySelector('.selected')?.scrollIntoView({block:'nearest'});
  return true
 }
 async function add(){
  if(!available()||!await flush()||!available())return;
  const draft=newFields('');
  draft.deal=kind.value==='deal';
  kanban.draft=true;
  function finish(created){
   kanban.draft=false;
   if(created){
    search.value='';
    if(kind.value)kind.value=selected.deal?'deal':'task';
    if(selected.state>=5)active.checked=false
   }
   list();lanes.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})
  }
  taskDraft(detail,draft,()=>finish(false),()=>finish(true));
  detail.querySelector('h2').textContent='Новая карточка';
  detail.querySelector('.draftFields').classList.add('editTask');
  detail.querySelector('[data-key=name]').focus();
  draw()
 }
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
  // При автосохранении оставляем каждую колонку на своей позиции.
  const offsets=Array.from(lanes.children,l=>l.scrollTop);
  lanes.innerHTML=[...groups].map(([stage,items],i)=>`<div class="lane" data-index="${i}"><strong>${esc(stage||'Без этапа')} <small>${items.length}</small></strong>
   ${items.map(t=>`<button aria-pressed="${!kanban.draft&&selected===t}" draggable="${!kanban.draft}" data-id="${t.id}"><small>${t.deal?'Сделка':'Задача'} № ${t.number} · ${esc(sharedTasks.phaseName(t))}</small>
   <b>${esc(t.name)}</b><span>${esc(personName(t.assignee))} <time class="${late(t)?'late':''}">${esc(t.due)}</time></span></button>`).join('')}</div>`).join('')
  Array.from(lanes.children).forEach((l,i)=>l.scrollTop=offsets[i]||0)
 }
 kind.onchange=active.onchange=search.oninput=draw;
 board.querySelector('[data-list]').onclick=async()=>{if(await flush())close()};
 board.querySelector('[data-add]').onclick=add;
 lanes.onclick=async e=>{
  const id=e.target.closest('button')?.dataset.id;
  if(!id||!available()||!await flush()||!available())return;
  selected=tasks.find(t=>t.id===id&&!t.trash);
  list()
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
  if(!available())return;
  moving=board.inert=detail.inert=true;
  try{
   // Сначала сохраняем правки справа, чтобы перенос использовал свежую ревизию.
   if(!await flush())return;
   Object.assign(t,await invoke('write_task',{id:t.id,revision:t.revision,fields:{...t,crmStage}}));
   list(t!==selected)
  }catch(err){board.querySelector('p').textContent=String(err)}
  finally{moving=board.inert=detail.inert=false}
 };
 kanban={draw,close,add,draft:false};
 $('taskList').hidden=true;board.hidden=false;
 tasksLayout();list();
 lanes.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})
}
document.getElementById('boardButton').onclick=openKanban;
