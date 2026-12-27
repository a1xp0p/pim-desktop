'use strict';
// Общая форма для правой панели и отдельного окна создания. Черновик не меняет выбранную задачу.
function taskForm(root,t,write){
 const field=(k,label,values)=>`<label>${label}${values?
 `<select data-key="${k}">${options(values,t[k])}</select>`:
 `<textarea data-key="${k}" rows="2" ${k==='name'?'maxlength="200" required':''}>${esc(t[k])}</textarea>`}</label>`;
 root.innerHTML=`<div class="buttons taskTabs"><button class="active" data-page="task">Задача</button><button data-page="notify"></button></div>
 <div class="notifyPanel" hidden></div><div class="taskFields">
 ${field('name','Название')}
 <div class="row"><label>Постановщик<select data-key="requester">${personOptions(t.requester)}</select></label>
 <label>Исполнитель<select data-key="assignee">${personOptions(t.assignee)}</select></label></div>
 <div class="row"><label>Крайний срок<input type="date" min="0001-01-01" max="9999-12-31" data-key="due" value="${esc(t.due)}"></label>${field('priority','Приоритет',levels)}</div>
 <div class="sub">Описание</div><div class="buttons richBar">${richBar()}</div>
 <div data-key="description" class="mailHTML" role="textbox" aria-label="Описание" contenteditable="true"></div>
 <div class="waiting" ${t.state===4?'':'hidden'}>${field('wait','Чего ждём')}</div>
 ${field('result',t.state===6?'Причина отмены':'Результат')}
 <div class="row"><label>Категория<select data-key="cat">${catOptions(t.cat)}</select></label>${field('state','Статус',states)}</div>
 </div>`;
 const notify=root.querySelector('.notifyPanel'),fields=root.querySelector('.taskFields');
 if(t.id)notify.id='taskNotify';
 function recipients(){
  const available=people.filter(p=>!t.notify.includes(p.id));
  root.querySelector('[data-page=notify]').textContent='Оповестить · '+t.notify.length;
  notify.innerHTML=`<div class="row"><select aria-label="Контакт">${available.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button data-invite ${available.length?'':'disabled'}>＋ Добавить</button></div>
   <table><thead><tr><th>Контакт</th><th>Действие</th></tr></thead><tbody>${t.notify.map(id=>`<tr><td>${esc(personName(id))}</td><td><button data-exclude="${id}">Убрать</button></td></tr>`).join('')}</tbody></table>`
 }
 recipients();
 root.onclick=e=>{
  const d=e.target.closest('button')?.dataset;if(!d)return;
  if(d.page){
   fields.hidden=d.page==='notify';notify.hidden=!fields.hidden;
   root.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===d.page))
  }
  if(d.invite!==undefined||d.exclude){
   const id=notify.querySelector('select').value;
   write('notify',d.exclude?t.notify.filter(k=>k!==d.exclude):[...new Set([...t.notify,id])]);
   recipients();if(t.id)flush()
  }
 };
 root.oninput=e=>{
  if(e.target.tagName==='TEXTAREA')write(e.target.dataset.key,e.target.value)
 };
 root.onchange=async e=>{
  const el=e.target,k=el.dataset.key;
  if(!k||el.tagName==='TEXTAREA')return;
  if(!el.validity.valid){el.reportValidity();return}
  write(k,['priority','state'].includes(k)?Number(el.value):el.value);
  root.querySelector('.waiting').hidden=t.state!==4;
  if(t.id&&await flush())list()
 };
 taskEditor(root,t,write)
}
function newFields(name){
 return {name,assignee:people[0].id,requester:people[0].id,cat:$('categoryFilter').value||cats[0].id,
 state:0,priority:1,due:'',description:'',rich:'',result:'',wait:'',star:false,trash:false,notify:[]}
}
async function createTask(fields){
 const saved=await invoke('write_task',{id:null,revision:0,fields});
 if($('assigneeFilter').value!==saved.assignee)$('assigneeFilter').value='';
 if(!inside(saved.cat,$('categoryFilter').value))$('categoryFilter').value=$('rootFilter').value='';
 tasks.push(saved);selected=saved;
 if(view==='trash')view=null;
 if(view)view.add(saved.state);
 $('query').value='';$('titleInput').value='';
 list();$('items').querySelector('.selected')?.scrollIntoView({block:'nearest'});
 status('Создана задача № '+saved.number)
}
async function newTaskWindow(){
 if(!ready||!await flush())return;
 const dialog=$('newTask'),draft=newFields($('titleInput').value.trim());
 dialog.innerHTML='<h2>Новая задача</h2><div class="draftFields"></div><p class="late"></p><div class="row"><button class="primary">Создать</button><button data-cancel>Отмена</button></div>';
 taskForm(dialog.querySelector('.draftFields'),draft,(k,v)=>draft[k]=v);
 dialog.onclose=()=>dialog.replaceChildren();
 dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();
 dialog.querySelector('.primary').onclick=async()=>{
  if(!draft.name.trim())return dialog.querySelector('.late').textContent='Введите название задачи';
  const dateField=dialog.querySelector('[data-key=due]');
  if(!dateField.validity.valid)return dialog.querySelector('.late').textContent='Проверьте срок';
  dialog.inert=true;
  try{await createTask(draft);dialog.close()}catch(err){dialog.querySelector('.late').textContent=String(err)}
  finally{dialog.inert=false}
 };
 dialog.showModal();dialog.querySelector('[data-key=name]').focus()
}
