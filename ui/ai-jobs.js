'use strict';
// Ключ минуты/дня защищает от повторного запуска при очередном тике и после сна.
function jobSlot(job,now,arrivals){
 const day=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
 if(job.mode==='arrival')return arrivals.length?arrivals[0]:'';
 if(job.mode==='interval')return 'i'+Math.floor(now.getTime()/(job.minutes*60000));
 if(job.mode==='weekly'&&now.getDay()!==Number(job.weekday))return '';
 return now.toTimeString().slice(0,5)>=job.time?day:''
}
function mailJobs({state,save,readyToRun,modelOptions,runJob}){
 // В профиль пишем только определения и журнал. Активацию не импортируем с чужими данными.
 const enabled=new Map(),incoming=new Map(),queue=new Map();
 let host,running=false;
 const modes={daily:'Ежедневно',weekly:'Еженедельно',interval:'Через интервал',arrival:'При получении почты'};
 const fingerprint=(job,model)=>JSON.stringify([job.model,job.box,job.prompt,job.category,job.mode,job.minutes,job.time,job.weekday,model,state().allowed,state().rules]);
 function arrival(box,ids){
  for(const j of state()?.jobs||[])if(enabled.has(j.id)&&j.mode==='arrival'&&j.box===box)incoming.set(j.id,[...new Set([...(incoming.get(j.id)||[]),...ids])])
 }
 function paint(){
  if(!host?.querySelector('#jobRows'))return;
  const db=state(),area=host.querySelector('#jobRows');
  area.innerHTML=(db.jobs||[]).map((j,i)=>{
   const m=db.models.find(x=>x.id===j.model),on=enabled.has(j.id);
   return '<div class="jobCard"><b>'+esc(j.title)+'</b><p>'+esc([j.email,m?.name||'Модель удалена',m?.url,modes[j.mode],j.mode==='interval'?j.minutes+' мин':j.mode==='arrival'?'':j.time].filter(Boolean).join(' · '))+'</p><p>'+esc(j.prompt)+'</p><small>'+esc(j.status||'Ещё не запускалось')+'</small><div class="buttons"><button type="button" class="outline" data-toggle="'+i+'">'+(on?'Приостановить':'Включить до закрытия PIM')+'</button><button type="button" data-now="'+i+'">Запустить сейчас</button><button type="button" data-remove="'+i+'">Удалить задание</button></div></div>'
  }).join('')||'<p>Заданий пока нет.</p>';
  area.onclick=async e=>{
   const d=e.target.closest('button')?.dataset;if(!d||running)return;
   const j=db.jobs[Number(d.toggle??d.now??d.remove)],model=db.models.find(x=>x.id===j.model);
   if(d.remove!=null){enabled.delete(j.id);incoming.delete(j.id);db.jobs=db.jobs.filter(t=>t!==j);await save()}
   else if(!model)return status('Выберите существующую модель',true);
   else if(d.now!=null)await execute(j,model,[]);
   else if(enabled.has(j.id)){enabled.delete(j.id);incoming.delete(j.id)}
   else enabled.set(j.id,fingerprint(j,model));
   paint()
  }
 }
 function mount(root){
  host=root;const db=state();
  host.innerHTML=`<h2>Почтовые задания</h2><p>Запуск передаёт результаты разрешённых почтовых команд поставщику модели и может расходовать платные токены. Доступ к 1С и отправка отключены. Изменения ждут решения в диалогах ИИ.</p>
   <small>${esc(db.allowed.filter(n=>n.startsWith('mail_')&&n!=='mail_schedule_send').join(', ')||'Разрешите почтовые команды в Инструментах ИИ')}</small>
   <div id="jobRows"></div>
   <form id="jobEdit"><h3>Новое задание</h3>
   <label>Название<input name="title" required maxlength="100"></label>
   <label>Модель<select name="model" required>${modelOptions(db.last)}</select></label>
   <label>Ящик<select name="box" required>${agenda.mail.boxOptions()}</select></label>
   <label>Категория<select name="category" required>${catOptions()}</select></label>
   <label>Когда запускать<select name="mode">${Object.entries(modes).map(([v,n])=>'<option value="'+v+'">'+n+'</option>').join('')}</select></label>
   <label>День недели<select name="weekday">${['Воскресенье','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'].map((n,i)=>'<option value="'+i+'">'+n+'</option>').join('')}</select></label>
   <label>Местное время<input type="time" name="time" required value="09:00"></label>
   <label>Интервал в минутах<input name="minutes" type="number" min="5" max="1440" value="30" required></label>
   <label>Задание<textarea name="prompt" required rows="4" maxlength="4000" placeholder="Найди непрочитанные письма и подготовь сводку поручений"></textarea></label>
   <button class="primary">Сохранить задание</button></form>`;
  const f=host.querySelector('form'),fields=f.elements;
  fields.mode.onchange=()=>{
   fields.time.parentNode.hidden=!['daily','weekly'].includes(fields.mode.value);
   fields.minutes.parentNode.hidden=fields.mode.value!=='interval';
   fields.weekday.parentNode.hidden=fields.mode.value!=='weekly'
  };
  fields.mode.onchange();
  f.onsubmit=async e=>{
   e.preventDefault();const j=Object.fromEntries(new FormData(f));
   if(!j.title.trim()||!j.prompt.trim())return;
   (db.jobs??=[]).push({...j,id:crypto.randomUUID(),email:fields.box.selectedOptions[0].textContent});
   await save();f.reset();fields.mode.onchange();paint()
  };
  paint()
 }
 async function execute(job,model,ids){
  if(running)return;
  running=true;
  try{
   if(!cats.some(c=>c.id===job.category)||!agenda.mail.accountExists(job.box,job.email))throw Error('Проверьте ящик и категорию');
   if(queue.size>=30)throw Error('Разберите предложения в чате');
   const result=await runJob(job,model,ids);
   if(result.proposal)queue.set(result.id,result.proposal);
   job.status=stamp(Math.floor(Date.now()/1000))+' · '+(result.proposal?'Ждёт решения':'Ответ в диалогах');
   status(job.title+' · '+job.status)
  }catch(e){job.status=String(e);enabled.delete(job.id);status(job.status,true)}
  finally{running=false;paint();await save()}
 }
 async function tick(){
  if(!enabled.size||running||!readyToRun())return;
  const db=state();
  for(const j of db.jobs||[]){
   if(!enabled.has(j.id))continue;
   const model=db.models.find(x=>x.id===j.model);
   if(!model||enabled.get(j.id)!==fingerprint(j,model)){enabled.delete(j.id);j.status='Настройки изменились. Включите задание заново.';paint();continue}
   const arrivals=incoming.get(j.id)||[],slot=jobSlot(j,new Date(),arrivals);
   if(!slot||slot===j.slot)continue;
   j.slot=slot;incoming.set(j.id,arrivals.slice(100));
   await execute(j,model,arrivals.slice(0,100));break
  }
 }
 setInterval(()=>tick().catch(e=>status(String(e),true)),15000);
 return {mount,arrival,queue,busy:()=>running}
}
