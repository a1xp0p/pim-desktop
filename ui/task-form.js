'use strict';
// Общая форма для правой панели и отдельного окна создания. Черновик не меняет выбранную задачу.
function taskForm(root,t,write){
 const field=(k,label,values)=>`<label>${label}${values?
 `<select data-key="${k}">${options(values,t[k])}</select>`:
 `<textarea data-key="${k}" rows="2" ${k==='name'?'maxlength="200" required':''}>${esc(t[k])}</textarea>`}</label>`;
 root.innerHTML=`<div class="buttons taskTabs"><button class="active" data-page="task">Задача</button><button data-page="notify"></button><button data-page="result">Результат</button><button data-page="files">Файлы</button><button data-page="history">История</button></div>
 <div class="notifyPanel" data-tab="notify" hidden></div>
 <div data-tab="result" hidden>${field('result',t.state===6?'Причина отмены':'Результат')}</div>
 <div data-tab="files" hidden></div><div data-tab="history" hidden>${t.id?`<div id="events">${history(t)}</div>`:'История появится после создания задачи'}</div>
 <div class="taskFields" data-tab="task">
 <label>Название<input data-key="name" maxlength="200" value="${esc(t.name)}" required></label>
 <div class="row"><label>Постановщик<select data-key="requester">${personOptions(t.requester)}</select></label>
 <label>Исполнитель<select data-key="assignee">${personOptions(t.assignee)}</select></label></div>
 <div class="row"><label>Тип<select data-key="deal"><option value="task">Задача</option><option value="deal" ${t.deal?'selected':' '}>Сделка</option></select></label>
 <label>Этап CRM<input data-key="crmStage" maxlength="120" list="stages-${t.id||'new'}" placeholder="Без этапа" value="${esc(t.crmStage||'')}"></label></div>
 <datalist id="stages-${t.id||'new'}">${crmStages().map(s=>`<option value="${esc(s)}"></option>`).join('')}</datalist>
 <div class="sharedControls"></div>
 <div class="row"><label>Крайний срок<input type="date" min="0001-01-01" max="9999-12-31" data-key="due" value="${esc(t.due)}"></label>${field('priority','Приоритет',levels)}</div>
 <div class="sub">Описание</div><div class="buttons richBar">${richBar()}</div>
 <div data-key="description" class="mailHTML" role="textbox" aria-label="Описание" contenteditable="true"></div>
 <div class="waiting" ${t.state===4?'':'hidden'}>${field('wait','Чего ждём')}</div>
 <div class="row"><label>Категория<select data-key="cat">${catOptions(t.cat)}</select></label>${field('state','Статус',states)}</div>
 </div>`;
 const notify=root.querySelector('.notifyPanel');
 function sharing(){
  const box=root.querySelector('.sharedControls');
  if(t.id)box.innerHTML=sharedTasks.controls(t);
  else{
   t.sendToServer=false;
   box.innerHTML=sharedTasks.eligible(t)?'<label class="personCheck"><input type="checkbox">Передать исполнителю через PIM, включая файлы и снимки</label>':'';
   if(box.firstChild)box.querySelector('input').onchange=e=>t.sendToServer=e.target.checked
  }
 }
 if(t.id){
  root.querySelector('.taskTabs').insertAdjacentHTML('beforeend','<button type="button" data-page="work">План</button>');
  root.querySelector('.taskTabs').insertAdjacentHTML('beforeend','<button type="button" data-page="discussion">Обсуждение</button>');
  const discussion=document.createElement('div');discussion.dataset.tab='discussion';discussion.hidden=true;root.append(discussion);
  root.querySelector('[data-page=discussion]').onclick=()=>desk.discussion(discussion,t);
  const plan=document.createElement('div');plan.dataset.tab='work';plan.hidden=true;root.append(plan);
  root.querySelector('[data-page=work]').onclick=()=>work.panel(plan,t)
 }
 sharing();
 if(t.shared){
  const state=root.querySelector('[data-key=state]');
  state.options[3].textContent='Назначена';state.options[4].textContent='Ожидает приёмки';state.options[5].textContent='Принята и закрыта';
  for(const key of ['requester','assignee']){
   const select=root.querySelector('[data-key='+key+']');
   for(const option of select.options)option.disabled=!sharedTasks.account(t.shared,option.value);
  }
  if(t.shared.removed)root.querySelector('[data-tab=task]').inert=true
 }
 if(t.id)notify.id='taskNotify';
 const count=()=>root.querySelector('[data-page=notify]').textContent='Оповестить · '+t.notify.length;
 count();
 recipientTable(notify,t.notify,t.methods,(ids,methods)=>{
  write('notify',ids);write('methods',methods);count();if(t.id)flush()
 });
 taskFiles(root.querySelector('[data-tab=files]'),t,write);
 root.onclick=e=>{
  const page=e.target.closest('[data-page]')?.dataset.page;if(!page)return;
  root.querySelectorAll('[data-tab]').forEach(p=>p.hidden=p.dataset.tab!==page);
  root.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page))
 };
 root.oninput=e=>{
  if(e.target.tagName==='TEXTAREA'||['name','crmStage'].includes(e.target.dataset.key))write(e.target.dataset.key,e.target.value)
 };
 root.onchange=async e=>{
  const el=e.target,k=el.dataset.key;
  if(!k||['name','crmStage'].includes(k)||el.tagName==='TEXTAREA')return;
  if(!el.validity.valid){el.reportValidity();return}
  write(k,k==='deal'?el.value==='deal':['priority','state'].includes(k)?Number(el.value):el.value);
  if(k==='assignee'||k==='requester')sharing();
  root.querySelector('.waiting').hidden=t.state!==4;
  // Chromium присылает change после каждой цифры года. Не пересоздаём поле в фокусе.
  if(t.id&&k!=='due'&&await flush())list(k!=='state')
 };
 taskEditor(root,t,write)
}
function newFields(name){
 return {name,deal:false,crmStage:'',assignee:people[0].id,requester:people[0].id,cat:$('categoryFilter').value||cats[0].id,
 state:0,priority:1,due:date(5),methods:{},attachments:[],description:'',rich:'',result:'',wait:'',star:false,trash:false,notify:[]}
}
async function createTask(fields){
 if(fields.sendToServer)sharedTasks.begin(fields);
 const saved=await invoke('write_task',{id:null,revision:0,fields});
 // Создание с доски не сбрасывает отборы и незаконченный ввод в списке.
 tasks.push(saved);selected=saved;
 if(kanban){
  list();status((saved.deal?'Создана сделка № ':'Создана задача № ')+saved.number);
  return
 }
 $('sharedFilter').value='';
 if($('requesterFilter').value!==saved.requester)$('requesterFilter').value='';
 if($('assigneeFilter').value!==saved.assignee)$('assigneeFilter').value='';
 if(!inside(saved.cat,$('categoryFilter').value))$('categoryFilter').value='';
 if(view==='trash')view=null;
 if(view)view.add(saved.state);
 localFilter='';$('titleInput').value='';
 list();$('items').querySelector('.selected')?.scrollIntoView({block:'nearest'});
 status('Создана задача № '+saved.number)
}
// Одна проверка полей и одна запись для окна списка и панели канбана.
function taskDraft(dialog,draft,close,created){
 dialog.innerHTML='<h2>Новая задача</h2><div class="draftFields"></div><p class="late"></p><div class="row"><button class="primary">Создать</button><button data-cancel>Отмена</button></div>';
 taskForm(dialog.querySelector('.draftFields'),draft,(k,v)=>draft[k]=v);
 dialog.querySelector('[data-cancel]').onclick=close;
 dialog.querySelector(':scope > .row .primary').onclick=async()=>{
  if(!draft.name.trim())return dialog.querySelector('.late').textContent='Введите название задачи';
  const dateField=dialog.querySelector('[data-key=due]');
  if(!dateField.validity.valid)return dialog.querySelector('.late').textContent='Проверьте срок';
  dialog.inert=true;
  try{await createTask(draft);created()}catch(err){dialog.querySelector('.late').textContent=String(err)}
  finally{dialog.inert=false}
 };
}
async function newTaskWindow(){
 if(!ready||!await flush())return;
 const dialog=$('newTask'),close=()=>dialog.close();
 taskDraft(dialog,newFields($('titleInput').value.trim()),close,close);
 dialog.onclose=()=>dialog.replaceChildren();
 // Размер задаётся самому окну, независимо от высоты открытой вкладки.
 const key=testingMode?'pim.testTaskSize':'pim.taskSize';
 try{
  const [w,h]=JSON.parse(localStorage.getItem(key));
  if(w>0&&h>0){dialog.style.width=w+'px';dialog.style.height=h+'px'}
 }catch{}
 const resize=new ResizeObserver(()=>{
  if(dialog.open&&dialog.offsetWidth)try{localStorage.setItem(key,JSON.stringify([dialog.offsetWidth,dialog.offsetHeight]))}catch{}
 });
 dialog.addEventListener('close',()=>resize.disconnect(),{once:true});resize.observe(dialog);
 dialog.showModal();dialog.querySelector('[data-key=name]').focus()
}
