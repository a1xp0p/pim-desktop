'use strict';
function calendarWorkspace(ui){
 const {left,body,right,top,save,run,query}=ui;
 let events=[],day=date(),mode='month',showTasks=true,showEvents=true,selectedId='',lastDay=date();
 const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 const repeats={none:'Не повторять',day:'Ежедневно',week:'Еженедельно',month:'Ежемесячно',year:'Ежегодно'};
 const alarms={'-1':'Без напоминания',0:'В момент начала',5:'За 5 минут',15:'За 15 минут',30:'За 30 минут',60:'За час',1440:'За сутки'};
 const days=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
 const fmt=(d,options)=>new Date(d+'T12:00').toLocaleDateString('ru-RU',options);
 const full=d=>fmt(d,{weekday:'long',day:'numeric',month:'long'});
 const iso=d=>d.toISOString().slice(0,10);
 // Сдвигаем календарные числа в UTC, чтобы сутки перехода на летнее время не сдвинули сетку.
 function shift(d,n){const dt=new Date(d);dt.setUTCDate(dt.getUTCDate()+n);return iso(dt)}
 const monday=d=>shift(d,-((new Date(d).getUTCDay()+6)%7));
 function moveMonth(d,n){
  const first=new Date(d.slice(0,8)+'01');first.setUTCMonth(first.getUTCMonth()+n);
  const end=new Date(first);end.setUTCMonth(end.getUTCMonth()+1,0);
  return shift(iso(first),Math.min(+d.slice(8),end.getUTCDate())-1);
 }
 function occurs(e,d){
  if(d<e.day||e.until&&d>e.until||e.skip.includes(d))return false;
  return d===e.day||e.repeat==='day'||e.repeat==='week'&&new Date(e.day).getUTCDay()===new Date(d).getUTCDay()||
   e.repeat==='month'&&d.slice(8)===e.day.slice(8)||e.repeat==='year'&&d.slice(5)===e.day.slice(5);
 }
 const formats=new Map();
 function wall(ms,tz){
  if(!formats.has(tz))formats.set(tz,new Intl.DateTimeFormat('sv-SE',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}));
  const parts=Object.fromEntries(formats.get(tz).formatToParts(ms).map(p=>[p.type,p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
 }
 // Повтор фиксируется по местным часам выбранного пояса. Смещение может отличаться для каждой даты.
 function instant(d,time,tz){
  const target=Date.parse(d+'T'+time+'Z');let ms=target;
  for(let i=0;i<3;i++){const delta=target-Date.parse(wall(ms,tz)+'Z');if(!delta)break;ms+=delta}
  return ms;
 }
 function rows(d){
  const out=[];
  if(showTasks)for(const t of tasks)if(!t.trash&&t.state<5&&t.due===d)out.push({id:t.id,title:t.name,task:true,time:'',day:d});
  if(showEvents)for(const e of events){
   for(const source of e.zone===zone?[d]:[shift(d,-2),shift(d,-1),d,shift(d,1),shift(d,2)]){
    if(!occurs(e,source))continue;
    const local=wall(instant(source,e.time,e.zone),zone);
    if(local.startsWith(d))out.push({...e,source,time:local.slice(11),day:d});
   }
  }
  return out.sort((a,b)=>a.time.localeCompare(b.time));
 }
 function matches(q){return events.filter(e=>(e.title+' '+e.text).toLowerCase().includes(q)).map(e=>[e.id,e.title])}
 const options=(obj,val)=>Object.entries(obj).map(([v,n])=>`<option value="${esc(v)}" ${v===String(val)?'selected':''}>${esc(n)}</option>`).join('');
 const commit=()=>save('calendar',events);
 async function update(next){await save('calendar',next);events=next;render();checkAlarms()}
 function edit(id,source,single=false,time='09:00'){
  const e=events.find(o=>o.id===id);
  const start=(single?source:e?.day)||day;
  const form=ui.modal(e?single?'Изменить один повтор':'Изменить событие':'Новое событие',`
   <label>Название<input name="title" maxlength="160" required autofocus value="${esc(e?.title||'')}"></label>
   <div class="row"><label>Дата<input type="date" name="day" required min="1900-01-01" max="9998-12-31" value="${start}"></label>
   <label>Начало<input type="time" name="time" required value="${e?.time||time}"></label></div>
   <div class="row"><label>Длительность, мин<input name="duration" type="number" min="1" max="1440" required value="${e?.duration||60}"></label>
   <label>Напомнить<select name="alarm">${options(alarms,e?.alarm??15)}</select></label></div>
   ${single?'':`<div class="row"><label>Повтор<select name="repeat">${options(repeats,e?.repeat||'none')}</select></label><label>По дату включительно<input type="date" name="until" value="${e?.until||''}"></label></div>`}
   <label>Часовой пояс<select name="zone">${options(Object.fromEntries([...new Set([zone,e?.zone||zone,'UTC',...Intl.supportedValuesOf('timeZone')])].map(z=>[z,z])),e?.zone||zone)}</select></label>
   <label>Категория<select name="cat">${catOptions(e?.cat)}</select></label>
   <details><summary>Участники</summary>${desk.checkList('participants',e?.participants)}</details>
   <label>Место и описание<textarea name="text" rows="3">${esc(e?.text||'')}</textarea></label>`,
   async v=>{
    v.participants=new FormData(form).getAll('participants');
    if(!v.title.trim())throw Error('Введите название');
    if(!v.repeat||v.repeat==='none'){v.repeat='none';v.until=''}
    if(v.until&&v.until<v.day)throw Error('Проверьте конец серии');
    const ms=instant(v.day,v.time,v.zone);
    if(wall(ms,v.zone)!==v.day+'T'+v.time)throw Error('В это время часы переводятся. Выберите другое время.');
    const item={...v,id:single||!e?crypto.randomUUID():e.id,skip:single?[]:e?.skip||[],created:Date.now(),seen:0};
    const next=events.filter(o=>o!==e);
    if(single)next.push({...e,skip:[...e.skip,source]});
    selectedId=item.id;day=wall(ms,zone).slice(0,10);$('query').value='';showEvents=true;
    await update([...next,item]);
   });
  if(!single){const f=form.elements;f.repeat.onchange=()=>f.until.disabled=f.repeat.value==='none';f.repeat.onchange()}
 }
 function tile(r){
  return `<button class="calTile ${r.task?'deadline':''} ${selectedId===r.id&&r.day===day?'chosen':''}" data-pick="${r.id}" data-date="${r.day}" title="${esc(r.title)}">${r.task?'☐':r.time} ${esc(r.title)}</button>`;
 }
 function render(id){
  const found=events.find(e=>e.id===id);
  if(found){day=wall(instant(found.day,found.time,found.zone),zone).slice(0,10);selectedId=id;showEvents=true}
  const month=fmt(day,{month:'long',year:'numeric'}),first=monday(day.slice(0,8)+'01');
  const grid=Array.from({length:42},(_,i)=>shift(first,i));
  const number=d=>`<button data-date="${d}" class="${day===d?'active':''} ${d===date()?'today':''} ${d.slice(0,7)!==day.slice(0,7)?'muted':''}">${+d.slice(8)}</button>`;
  left.innerHTML=`<div class="cap">Календарь</div><h2>${month}</h2><div class="miniCal">${days.map(x=>`<small>${x}</small>`).join('')}${grid.map(number).join('')}</div>
  <hr>
  <label><input id="eventCheck" type="checkbox" ${showEvents?'checked':''}> События</label><label><input id="taskCheck" type="checkbox" ${showTasks?'checked':''}> Сроки задач</label>
  <hr><div class="cap">Часовой пояс</div><p class="sub">${zone}</p>`;
  top.innerHTML=`<button data-act="prev" title="Назад">‹</button><button data-act="today">Сегодня</button><button data-act="next" title="Вперёд">›</button><div class="switches">${Object.entries({day:'День',week:'Неделя',month:'Месяц'}).map(([k,v])=>`<button data-act="${k}" class="${mode===k?'active':''}">${v}</button>`).join('')}</div><button class="primary" data-act="new">＋ Событие</button>`;
  let html='';
  if(query()){
   html='<h2>Результаты поиска</h2>'+ (matches(query()).map(([k,t])=>`<button data-find="${k}">${esc(t)}</button>`).join('')||'Событий не найдено');
  }else if(mode==='month'){
   html=`<h2>${month}</h2><div class="calGrid">${days.map(n=>`<strong>${n}</strong>`).join('')}${grid.map(d=>`<div data-date="${d}" class="calCell ${day===d?'picked':''}">${number(d)}${rows(d).map(tile).join('')}</div>`).join('')}</div>`;
  }else{
   const dates=mode==='week'?Array.from({length:7},(_,i)=>shift(monday(day),i)):[day];
   const columns=dates.map(rows),start=mode==='week'?0:desk.prefs.first,end=mode==='week'?24:desk.prefs.last;
   html=`<h2>${mode==='week'?month:full(day)}</h2><div id="hours"><div class="hourGrid" style="--days:${dates.length}"><b></b>${dates.map(d=>`<button data-date="${d}" class="${day===d?'active':''}">${days[(new Date(d).getUTCDay()+6)%7]} ${+d.slice(8)}</button>`).join('')}
    ${['Срок',...Array.from({length:end-start},(_,i)=>String(start+i).padStart(2,'0')+':00')].map((h,i)=>`<small>${h}</small>`+dates.map((d,j)=>`<div data-date="${d}" data-hour="${i?h:'09:00'}">${columns[j].filter(r=>r.task?!i:i&&r.time.slice(0,2)===h.slice(0,2)).map(tile).join('')}</div>`).join('')).join('')}</div></div>`;
  }
  const pos=$('hours')?.scrollTop;
  body.innerHTML=html;if($('hours'))$('hours').scrollTop=pos??(mode==='day'?0:rows(day).find(r=>r.time)?.time<'08:00'?0:350);
  const list=rows(day).filter(x=>mode!=='day'||x.task||(+x.time.slice(0,2)>=desk.prefs.first&&+x.time.slice(0,2)<desk.prefs.last)),r=list.find(x=>x.id===selectedId)||list[0];
  const series=r&&!r.task&&r.repeat!=='none';
  right.innerHTML=`<div class="cap">${day===date()?'Сегодня':day.split('-').reverse().join('.')}</div><h2>${full(day)}</h2>
   ${list.map(tile).join('')||'<p class="sub">На этот день ничего не запланировано.</p>'}
   <button class="outline" data-act="new">＋ Событие на эту дату</button>`;
  if(r){
   right.innerHTML+=`<hr><div class="cap">${r.task?'Срок задачи':esc(catName(r.cat))}</div><h2>${esc(r.title)}</h2>`;
   if(r.task)right.innerHTML+=`<button data-task-link="${r.id}" class="primary">Открыть задачу</button>`;
   else right.innerHTML+=`<b>${r.time} · ${r.duration} мин</b><p class="sub">${alarms[r.alarm]}${series?' · '+repeats[r.repeat]:''}${r.zone!==zone?' · '+esc(r.zone):''}</p>${r.participants?.length?'<p>Участники · '+esc(r.participants.map(personName).join(', '))+'</p>':''}<p class="letterText">${esc(r.text)}</p>
    ${series?'<button data-act="one">Изменить только этот повтор</button>':''}
    <button class="outline" data-act="edit">${series?'Изменить серию':'Изменить'}</button>
    ${series?'<button data-act="skip">Пропустить этот повтор</button>':''}
    <button class="late" data-act="delete">${series?'Удалить серию':'Удалить событие'}</button>`;
  }
  $('taskCheck').onchange=e=>{showTasks=e.target.checked;render()};
  $('eventCheck').onchange=e=>{showEvents=e.target.checked;render()};
  left.onclick=top.onclick=right.onclick=body.onclick=run(async e=>{
   const el=e.target.closest('button,[data-date]');if(!el)return;
   const {act,date:d,pick,hour,find,taskLink}=el.dataset;
   if(find){$('query').value='';return render(find)}
   if(taskLink)return ui.task(taskLink);
   if(d){day=d;selectedId=pick||'';render();if(hour)edit(null,null,false,hour);return}
   if(act==='new')return edit();
   if(act==='one'||act==='edit')return edit(r.id,r.source,act==='one');
   if(act==='delete'||act==='skip')return ui.modal(act==='skip'?'Пропустить повтор?':'Удалить событие'+(series?' и все повторы':'')+'?',esc(r.title),()=>update(act==='skip'?events.map(o=>o.id===r.id?{...o,skip:[...o.skip,r.source]}:o):events.filter(o=>o.id!==r.id)),'Подтвердить');
   if(act==='today')day=date();
   if(['day','week','month'].includes(act))mode=act;
   if(act==='next'||act==='prev'){const n=act==='next'?1:-1;day=mode==='month'?moveMonth(day,n):shift(day,n*(mode==='day'?1:7))}
   $('query').value='';render();
  });
 }
 // Проверяем последний наступивший повтор каждой серии. После сна не показываем сотни старых окон.
 function due(e,now){
  if(+e.alarm<0)return false;
  if(e.snooze)return e.snooze<=now?e.waiting:false;
  let d=wall(now+e.alarm*60000,e.zone).slice(0,10);
  if(e.repeat==='none'){if(e.skip.includes(e.day))return false;d=e.day}
  else if(e.until&&d>e.until)d=e.until;
  for(;d>=e.day;d=shift(d,-1)){
   if(!occurs(e,d))continue;
   const when=instant(d,e.time,e.zone);
   if(when<e.created-60000||when<=e.seen)return false;
   if(when-e.alarm*60000<=now)return when;
   if(e.repeat==='none')break;
  }
  return false;
 }
 function checkAlarms(){
  if(ui.testing()||document.querySelector('dialog[open]'))return;
  const alarm=$('alarm'),now=Date.now();
  for(const e of events){
   const when=due(e,now);if(!when)continue;
   alarm.innerHTML=`<div class="cap">Напоминание · ${stamp(when/1000)}</div><h2>${esc(e.title)}</h2><p class="letterText">${esc(e.text)}</p><div class="row"><button class="outline">Через 10 мин</button><button class="primary">Готово</button></div>`;
   alarm.oncancel=ev=>ev.preventDefault();
   alarm.onclick=run(async ev=>{
    const b=ev.target.closest('button');if(!b)return;
    if(b.classList.contains('primary')){e.seen=when;e.snooze=0}else{e.snooze=Date.now()+600000;e.waiting=when}
    await commit();alarm.close();checkAlarms();
   });
   alarm.showModal();invoke('alarm_attention').catch(ui.report);return;
  }
 }
 return {init(data){events=data||[];if(!ui.testing()){checkAlarms();setInterval(()=>{checkAlarms();if(lastDay!==date()){lastDay=date();if($('calendarNav').classList.contains('active'))render()}},15000)}},
  matches,render,search:()=>render(),create:()=>edit(),commit,finish:()=>true,
  async test(){
   if(!body.querySelector('.calGrid'))throw Error('month');
   if(events.length&&events[0].title!=='Проверка')throw Error('calendar restart');
   const e={title:'Проверка',id:crypto.randomUUID(),day:'2024-02-29',time:'10:00',zone:'UTC',repeat:'year',skip:[],alarm:15,created:0,seen:0};
   if(!occurs(e,'2028-02-29')||occurs(e,'2025-02-28')||!due(e,Date.parse('2024-02-29T09:49Z'))||instant('2026-07-01','10:00','Europe/Berlin')!==Date.parse('2026-07-01T08:00Z'))throw Error('calendar zone');
   e.skip.push('2028-02-29');if(occurs(e,'2028-02-29'))throw Error('skip');
   await update([e]);if((await invoke('agenda_load',{area:'calendar'}))[0].id!==e.id)throw Error('calendar disk');
   mode='week';render();if(body.querySelectorAll('.hourGrid>button').length!==7||$('hours').scrollWidth>$('hours').clientWidth+1)throw Error('week');mode='day';render();
   if(body.querySelectorAll('.hourGrid>small').length!==desk.prefs.last-desk.prefs.first+1)throw Error('day hours');
   edit();const form=$('agendaDialog').querySelector('form');
   if(!form.elements.zone.value||!form.elements.cat.value)throw Error('calendar form');
   form.querySelector('[name=participants]').checked=true;
   form.elements.namedItem('title').value='Обсуждение проекта';
   if(!form.checkValidity())throw Error('calendar form validity');
   form.requestSubmit();
   for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(resolve=>setTimeout(resolve,20));
   const stored=await invoke('agenda_load',{area:'calendar'});
   if(!stored.at(-1).participants?.includes(people[0].id))throw Error('participants');
   if($('agendaDialog').open||stored.at(-1)?.title!=='Обсуждение проекта')throw Error('calendar form save');
  }};
}
