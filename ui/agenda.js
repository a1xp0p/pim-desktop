'use strict';
// Календарь и почта используют одну трёхпанельную область и общий порядок сохранения.
function agendaWorkspace(){
 const left=$('agendaLeft'),top=$('agendaTop'),body=$('agendaBody'),right=$('agendaRight'),dialog=$('agendaDialog');
 const layout=panelLayout($('agenda'),left,$('agendaFold'));
 let current=null,testing=false,queue=Promise.resolve(),pending=0;
 const errors=new Map();
 function report(e){status(String(e),true);if($('agendaError'))$('agendaError').textContent=String(e)}
 const run=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(report);
 function save(area,data){
  // Снимки отправляются последовательно. Старый запрос не затрёт свежую правку.
  const snapshot=structuredClone(data);
  pending++;
  const op=queue.then(()=>invoke('agenda_save',{area,data:snapshot}));
  queue=op.then(()=>errors.delete(area),e=>{errors.set(area,snapshot);report(e)}).finally(()=>pending--);
  return op;
 }
 async function finish(){
  if(mail.busy()){status('Дождитесь завершения операции с почтой');return false}
  try{if(current&&!await current.finish())return false}catch(e){report(e);return false}
  await queue;
  try{for(const [area,data] of [...errors])await save(area,data)}catch(e){report(e);return false}
  return !pending||await queue.then(()=>!pending);
 }
 async function leave(){
  if(!await finish())return false;
  current=null;$('agenda').hidden=true;$('bin').hidden=false;
  for(const id of ['mailNav','calendarNav'])$(id).classList.remove('active');
  return true;
 }
 async function open(area,id){
  if(!ready||!await flush()||!await notes.finish()||!await finish())return;
  if(!await desk.leave())return;
  current=area==='calendar'?calendar:mail;
  localFilter='';$('tasksView').hidden=$('dataView').hidden=$('bin').hidden=true;
  $('agenda').hidden=false;
  document.querySelectorAll('nav button').forEach(el=>el.classList.toggle('active',el.id===area+'Nav'));
  layout.use(area);status('Локальный профиль');current.render(id);
 }
 async function task(id){
  if(!await notes.switchTo(false))return;
  view=null;$('requesterFilter').value=$('assigneeFilter').value=$('categoryFilter').value='';
  selected=tasks.find(t=>t.id===id);list();$('items').querySelector('.selected')?.scrollIntoView({block:'nearest'});
 }
 function modal(title,html,submit,label='Сохранить'){
  dialog.innerHTML=`<form><h2>${esc(title)}</h2>${html}<p id="agendaError" class="late"></p><div class="row"><button type="button" class="outline">Отмена</button><button class="primary">${label}</button></div></form>`;
  const form=dialog.firstChild;
  dialog.oncancel=e=>{if(form.inert)e.preventDefault()};
  form.querySelector('button.outline').onclick=()=>dialog.close();

  form.onsubmit=e=>{e.preventDefault();const values=Object.fromEntries(new FormData(form));form.inert=true;
   Promise.resolve().then(()=>submit(values)).then(()=>dialog.close()).catch(report).finally(()=>form.inert=false)};
  dialog.onclose=()=>{if(!dialog.open)dialog.replaceChildren()};dialog.showModal();return form;
 }
 const ui={left,body,right,top,save,open,task,modal,run,report,testing:()=>testing,query:()=>localFilter.trim().toLowerCase()};
 const calendar=calendarWorkspace(ui),mail=mailWorkspace(ui);
 $('calendarNav').onclick=run(()=>open('calendar'));
 $('mailNav').onclick=run(()=>open('mail'));
 function links(q){
  for(const [area,page] of [['calendar',calendar],['mail',mail]]){
   for(const [id,title] of page.matches(q).slice(0,6)){
    const b=document.createElement('button');b.dataset.jump=area;b.dataset.id=id;b.textContent=(area==='mail'?'Почта':'Календарь')+' · '+title;$('matches').append(b);
   }
  }
 }
 return {save,task,mail,modal,calendar,mailActive:()=>current===mail,open,leave,links,finish,active:()=>!!current,search:()=>current.search(),
  key(e){
   if(current===mail)mail.key(e);
   if(e.ctrlKey&&['KeyN','KeyF','KeyS'].includes(e.code)){e.preventDefault();if(e.code==='KeyF')$('query').focus();else if(e.code==='KeyN')run(current.create)();else run(current.commit)()}},
  async init(test){testing=test;for(const [area,page] of [['calendar',calendar],['mail',mail]])page.init(await invoke('agenda_load',{area}))},
  async test(){
   // Временные размеры не должны заменить раскладку рабочего профиля.
   const keys=['calendar','mail'].map(k=>'pim.panels.'+k),before=keys.map(k=>localStorage.getItem(k));
   try{
    localStorage.setItem(keys[0],JSON.stringify({left:208,right:310}));
    localStorage.setItem(keys[1],JSON.stringify({left:238,right:326}));
    await open('calendar');await calendar.test();
    if(left.offsetWidth!==208||right.offsetWidth!==310)throw Error('calendar widths');
    await open('mail');await mail.test();
    if(left.offsetWidth!==238||right.offsetWidth!==326)throw Error('mail widths');
    await open('calendar');if(left.offsetWidth!==208||right.offsetWidth!==310)throw Error('separate widths');
    await notes.switchTo(false)
   }finally{keys.forEach((k,i)=>before[i]===null?localStorage.removeItem(k):localStorage.setItem(k,before[i]))}
  }
 };
}
