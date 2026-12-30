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
  if(e.cancelled)return false;
  if(d<e.day||e.until&&d>e.until||e.skip.includes(d))return false;
  // День начала ограничивает серию снизу, но сам может не входить в выбранные дни.
  if(e.repeat==='week')return (e.weekdays?.length?e.weekdays:[new Date(e.day).getUTCDay()]).includes(new Date(d).getUTCDay());
  if(e.repeat==='month')return +d.slice(8)===+(e.monthDay||e.day.slice(8));
  if(e.repeat==='year')return d.slice(5)===(e.annual||e.day.slice(5));
  return d===e.day||e.repeat==='day';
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
 function rows(d,all=false){
  const out=[];
  if(!all&&showTasks)for(const t of tasks)if(!t.trash&&t.state<5&&t.due===d)out.push({id:t.id,title:t.name,task:true,time:'',day:d});
  if(all||showEvents)for(const e of events){
   if(e.cancelled)continue;
   if(e.allDay){if(occurs(e,d))out.push({...e,source:d,time:'',day:d});continue}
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
 function firstDate(e){
  let d=e.day;
  // Максимальный разрыв между 29 февраля при пропуске невисокового столетия.
  for(let i=0;i<2930&&(!e.until||d<=e.until);i++,d=shift(d,1))if(occurs(e,d))return d;
  return null
 }
 function details(r){
  const origin=events.find(o=>o.id===r.id)||r;
  const repeat=r.repeat==='week'?(r.weekdays||[new Date(origin.day).getUTCDay()]).map(i=>days[(i+6)%7]).join(', '):
   r.repeat==='month'?(r.monthDay||origin.day.slice(8))+' числа':r.repeat==='year'?(r.annual||origin.day.slice(5)).split('-').reverse().join('.'):'';
  const channel=(id,k)=>channelOptions(people.find(p=>p.id===id))[k||'']||'Канал недоступен';
  return [r.source||day,r.allDay?'Весь день':r.time+' · '+r.duration+' мин',repeats[r.repeat]+' '+repeat,
   r.repeat!=='none'?'С '+origin.day+(r.until?' по '+r.until+' включительно':''):'',
   alarms[r.alarm]||('За '+r.alarm+' мин'),...(r.alerts||[]).map(x=>'За '+x.alarm+' мин'), 'Мне · '+channel(people[0].id,r.personal||'local'),
   ...(r.participants||[]).map(id=>personName(id)+' · '+channel(id,r.methods?.[id])),r.location,r.url,r.taskId&&tasks.find(t=>t.id===r.taskId)?.name,r.text].filter(Boolean).map(t=>'<p class="letterText">'+esc(t)+'</p>').join('')
 }
 function edit(id,source,single=false,time='09:00',allDay=false){
  const e=events.find(o=>o.id===id);
  const start=(single?source:e?.day)||day;
  const form=ui.modal(e?single?'Изменить один повтор':'Изменить событие':'Новое событие',`
   <label>Место<input name="location" value="${esc(e?.location||'')}"></label><label>Ссылка<input name="url" value="${esc(e?.url||'')}"></label>
   <label>Название<input name="title" maxlength="160" required autofocus value="${esc(e?.title||'')}"></label>
   <label class="personCheck"><input name="allDay" type="checkbox" ${(e?.allDay??allDay)?'checked':''}> Весь день</label>
   <div class="row"><label>Дата<input type="date" name="day" required min="1900-01-01" max="9998-12-31" value="${start}"></label>
   <label>Начало<input type="time" name="time" required value="${e?.time||time}"></label></div>
   <div class="row"><label>Длительность, мин<input name="duration" type="number" min="1" max="1440" required value="${e?.duration||60}"></label>
   <label>Напомнить<select name="alarm">${options(alarms,e?.alarm??15)}</select></label></div>
   ${single?'':`<div class="row"><label>Повтор<select name="repeat">${options(repeats,e?.repeat||'none')}</select></label><label>По дату включительно<input type="date" name="until" value="${e?.until||''}"></label></div>`}
   <div id="repeatOptions"></div>
   <label>Оповещение для меня<select name="personal">${methodOptions(people[0],e?.personal||'local')}</select></label>
   <label>Категория<select name="cat">${catOptions(e?.cat)}</select></label>
   <details><summary>Участники</summary><div id="participants" class="notifyPanel"></div></details>
   <label>Место и описание<textarea name="text" rows="3">${esc(e?.text||'')}</textarea></label>`,
   async v=>{
    v.zone=e?.zone||zone;v.allDay=!!v.allDay;
    if(v.repeat==='week'){
     v.weekdays=new FormData(form).getAll('weekday').map(Number);delete v.weekday;
     if(!v.weekdays.length)throw Error('Выберите дни недели')
    }
    if(v.repeat==='year'){
     v.annual=v.annualMonth+'-'+v.annualDay;delete v.annualMonth;delete v.annualDay;
     if(iso(new Date('2000-'+v.annual))!=='2000-'+v.annual)throw Error('Проверьте день и месяц')
    }
    if(v.allDay){v.time='00:00';v.duration=1440;v.zone=zone}
    Object.assign(v,participants());
    if(!v.title.trim())throw Error('Введите название');
    if(!v.repeat||v.repeat==='none'){v.repeat='none';v.until=''}
    if(v.until&&v.until<v.day)throw Error('Проверьте конец серии');
    const first=firstDate({...v,skip:single?[]:e?.skip||[]});
    if(!first)throw Error('В выбранном диапазоне нет повторов');
    const ms=instant(first,v.time,v.zone);
    if(wall(ms,v.zone)!==first+'T'+v.time)throw Error('В это время часы переводятся. Выберите другое время.');
    const item={...e,...v,snooze:0,waiting:0,id:single||!e?crypto.randomUUID():e.id,skip:single?[]:e?.skip||[],created:Date.now(),seen:0};
    const next=events.filter(o=>o!==e);
    if(single)next.push({...e,skip:[...e.skip,source]});
    selectedId=item.id;day=wall(ms,zone).slice(0,10);localFilter='';showEvents=true;
    await update([...next,item]);
   });
  // Запоминаем размер только формы события. Диалог используется и в других разделах.
  rememberEventSize(form.closest('dialog'));
  const participants=recipientTable($('participants'),e?.participants,e?.methods,undefined,true);
  const controls=form.elements;
  controls.allDay.onchange=()=>{
   for(const name of ['time','duration']){
    controls[name].disabled=controls.allDay.checked;controls[name].closest('label').hidden=controls.allDay.checked
   }
  };
  controls.allDay.onchange();
  if(!single){
   const f=form.elements,box=$('repeatOptions');
   const numbers=(n,v)=>Array.from({length:n},(_,i)=>options({[String(i+1).padStart(2,'0')]:i+1},v)).join('');
   f.repeat.onchange=()=>{
    f.until.disabled=f.repeat.value==='none';
    const date=f.day.value||start,annual=e?.annual||date.slice(5);
    const chosen=e?.weekdays||[new Date(date).getUTCDay()];
    box.innerHTML=f.repeat.value==='week'?'<div class="buttons">'+days.map((name,i)=>`<label class="personCheck"><input type="checkbox" name="weekday" value="${(i+1)%7}" ${chosen.includes((i+1)%7)?'checked':''}>${name}</label>`).join('')+'</div>':
     f.repeat.value==='month'?`<label>День месяца<select name="monthDay">${numbers(31,e?.monthDay||date.slice(8))}</select></label>`:
     f.repeat.value==='year'?`<div class="row"><label>Число<select name="annualDay">${numbers(31,annual.slice(3))}</select></label><label>Месяц<select name="annualMonth">${numbers(12,annual.slice(0,2))}</select></label></div>`:'';
    if(f.repeat.value!=='none')box.insertAdjacentHTML('beforeend','<small>Время каждого повтора задаёт поле «Начало». Несуществующие даты пропускаются.</small>')
   };
   f.repeat.onchange()
  }
 }
 function tile(r){
  return `<button class="calTile ${r.task?'deadline':''} ${selectedId===r.id&&r.day===day?'chosen':''}" data-pick="${r.id}" data-source="${r.source||''}" data-date="${r.day}" title="${esc(r.title)}">${r.task?'☐':r.allDay?'Весь день':r.carry?'↳':r.time} ${esc(r.title)}</button>`;
 }

 // В неделе одна минута всегда занимает одну и ту же долю высоты.
 // Поэтому события не растягивают часовые строки в соседних колонках.
 const minutes=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
 const clock=n=>[Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');
 let weekScroll=null,selectedSource='';
 function weekRows(d){
  const today=rows(d);
  // Длинная встреча после полуночи остаётся тем же экземпляром серии.
  for(const r of rows(shift(d,-1))){
   if(r.task||r.allDay)continue;
   const rest=minutes(r.time)+Number(r.duration)-1440;
   if(rest>0)today.push({...r,day:d,carry:rest});
  }
  return today;
 }
 function blocks(items){
  const first=desk.prefs.first*60,last=desk.prefs.last*60;
  const meetings=items.filter(r=>!r.task&&!r.allDay).map(r=>{
   const start=r.carry?0:minutes(r.time);
   return {r,start:Math.max(first,start),end:Math.min(last,start+(r.carry||Number(r.duration)))};
  }).filter(x=>x.end>x.start).sort((a,b)=>a.start-b.start||b.end-a.end);
  // Только пересекающиеся отрезки делят ширину дня. При касании границ
  // следующая встреча может занять всю колонку.
  let ends=[],until=0;
  for(const item of meetings){
   if(item.start>=until){ends=[]}
   const free=ends.findIndex(n=>n<=item.start);
   item.lane=free<0?ends.length:free;
   ends[item.lane]=item.end;until=Math.max(until,item.end);
   item.lanes=ends;
  }
  return meetings.map(({r,start,end,lane,lanes})=>{
   const label=(r.carry?'↳ ':'')+(r.carry?'00:00':r.time)+'–'+clock(r.carry||minutes(r.time)+Number(r.duration));
   const chosen=day===r.day&&selectedId===r.id&&(!selectedSource||selectedSource===r.source);
   return `<button type="button" class="weekEvent ${chosen?'chosen':''}" data-date="${r.day}" data-pick="${r.id}" data-source="${r.source}"
    title="${label} · ${esc(r.title)}" aria-label="${label} · ${esc(r.title)}"
    data-start="${start}" data-length="${end-start}" data-lane="${lane}" data-count="${lanes.length}">
    <span>${esc(r.title)}</span><time>${r.carry?'↳ ':''}${r.carry?'00:00':r.time}</time><i class="weekGrip" title="Изменить длительность"></i></button>`
  }).join('')
 }
 function weekView(){
  const dates=Array.from({length:7},(_,i)=>shift(monday(day),i));
  const title=new Intl.DateTimeFormat('ru-RU',{year:'numeric',month:'short',day:'numeric'}).formatRange(new Date(dates[0]+'T12:00'),new Date(dates[6]+'T12:00'));
  const columns=dates.map(weekRows);
  const mark=(d,i)=>(i>4?' weekend':'')+(d===day?' picked':'')+(d===date()?' current':'');
  const hours=Array.from({length:desk.prefs.last-desk.prefs.first},(_,i)=>clock(60*(i+desk.prefs.first)));
  return `<h2 class="weekRange">${title}</h2><div id="weekScroll">
   <div class="weekHead">
    <div class="weekGrid weekDates"><i></i>${dates.map((d,i)=>`<button data-date="${d}" class="${mark(d,i)}" title="${full(d)}">${days[i]} <b>${+d.slice(8)}</b></button>`).join('')}</div>
    <div class="weekGrid weekAll"><small>Весь<br>день</small>${dates.map((d,i)=>`<div class="${mark(d,i)}" data-date="${d}" data-all="1" title="Событие на весь день">${columns[i].filter(r=>r.task||r.allDay).map(tile).join('')}</div>`).join('')}</div>
   </div>
   <div class="weekGrid weekTime"><div class="weekScale">${hours.map(h=>`<small>${h}</small>`).join('')}<i id="weekPointer"></i></div>
    ${dates.map((d,i)=>`<div class="weekDay ${mark(d,i)}" data-date="${d}">${hours.map(h=>`<div class="weekSlot" data-date="${d}" data-hour="${h}" title="${full(d)} · ${h}"></div>`).join('')}${blocks(columns[i])}${d===date()?'<i id="weekNow"></i>':''}</div>`).join('')}
   </div></div>`
 }
 function updateClock(){
  const line=$('weekNow');if(!line)return;
  const now=new Date(),{first,last}=desk.prefs;
  line.hidden=$('weekPointer').hidden=now.getHours()<first||now.getHours()>=last;
  const pos=100*((now.getHours()-first)*60+now.getMinutes())/((last-first)*60)+'%';
  line.style.top=pos;$('weekPointer').style.top=pos;
 }

 // У повторяющейся встречи переносим только выбранный экземпляр.
 // Исходную дату исключаем из серии в том же снимке JSON, что и новую встречу.
 async function reschedule(id,source,d,start,duration){
  const old=events.find(x=>x.id===id);
  if(!old||!occurs(old,source))throw Error('Событие уже изменено');
  const ms=instant(d,clock(start),zone);
  if(wall(ms,zone)!==d+'T'+clock(start))throw Error('В это время часы переводятся');
  const local=wall(ms,old.zone),series=old.repeat!=='none';
  const moved={...old,id:series?crypto.randomUUID():id,day:local.slice(0,10),time:local.slice(11),
   duration,repeat:'none',skip:[],until:'',seen:0,created:Date.now()};
  const next=events.filter(x=>x!==old);
  if(series)next.push({...old,skip:[...old.skip,source]});
  selectedId=moved.id;selectedSource=moved.day;day=d;
  await update([...next,moved])
 }
 function enableDrag(scroller){
  scroller.onpointerdown=e=>{
   const block=e.target.closest('.weekEvent');if(!block||e.button!==0)return;
   const resize=e.target.classList.contains('weekGrip'),column=block.closest('.weekDay');
   const {date:d,pick,source}=block.dataset;
   const row=weekRows(d).find(r=>r.id===pick&&r.source===source);
   if(!row)return;
   const duration=Number(row.duration),start=row.carry?row.carry-duration:minutes(row.time);
   const first=desk.prefs.first*60,last=desk.prefs.last*60;
   const ghost=document.createElement('div');ghost.className='weekGhost';
   const rect=column.getBoundingClientRect(),scale=rect.height/(last-first);
   const origin=e.clientY+scroller.scrollTop;
   let target=null,dragged=false;
   block.setPointerCapture(e.pointerId);
   block.onpointermove=p=>{
    if(!dragged&&Math.hypot(p.clientX-e.clientX,p.clientY-e.clientY)<4)return;
    dragged=true;target=null;ghost.remove();
    const col=document.elementFromPoint(p.clientX,p.clientY)?.closest('.weekDay');
    if(!col)return;
    const dest=resize?column:col,box=dest.getBoundingClientRect();
    const delta=5*Math.round((p.clientY+scroller.scrollTop-origin)/scale/5);
    const next=resize?start:Math.min(last-1,Math.max(first,start+delta));
    const length=resize?Math.min(1440,Math.max(1,Math.min(last-start,duration+delta))):duration;
    const startDay=next<0?shift(dest.dataset.date,-1):dest.dataset.date;
    target=[pick,source,startDay,(next+1440)%1440,length];
    ghost.textContent=clock(target[3])+' · '+length+' мин';
    Object.assign(ghost.style,{left:box.left+'px',width:box.width+'px',top:box.top+(Math.max(first,next)-first)*scale+'px',
     height:(Math.min(last,next+length)-Math.max(first,next))*scale+'px'});
    document.body.append(ghost)
   };
   function cleanup(){
    ghost.remove();block.onpointermove=block.onpointerup=block.onlostpointercapture=null;
   }
   block.onlostpointercapture=cleanup;
   block.onpointerup=()=>{
    cleanup();
    if(!dragged)return;
    // Щелчок, который браузер генерирует после перетаскивания, не должен открыть редактор.
    block.onclick=ev=>{ev.stopPropagation();block.onclick=null};
    setTimeout(()=>block.onclick=null,0);
    if(target&&(target[2]!== (start<0?shift(d,-1):d)||target[3]!==((start+1440)%1440)||target[4]!==duration))
     run(reschedule)(...target)
   }
  }
 }
 function render(id){
  const found=events.find(e=>e.id===id);
  if(found){day=wall(instant(firstDate(found)||found.day,found.time,found.zone),zone).slice(0,10);selectedId=id;showEvents=true}
  const month=fmt(day,{month:'long',year:'numeric'}),first=monday(day.slice(0,8)+'01');
  const grid=Array.from({length:42},(_,i)=>shift(first,i));
  const number=d=>`<button data-date="${d}" class="${day===d?'active':''} ${d===date()?'today':''} ${d.slice(0,7)!==day.slice(0,7)?'muted':''}">${+d.slice(8)}</button>`;
  left.innerHTML=`<div class="cap">Календарь</div><h2>${month}</h2><div class="miniCal">${days.map(x=>`<small>${x}</small>`).join('')}${grid.map(number).join('')}</div>
  <hr>
  <label><input id="eventCheck" type="checkbox" ${showEvents?'checked':''}> События</label><label><input id="taskCheck" type="checkbox" ${showTasks?'checked':''}> Сроки задач</label>
  `;
  top.innerHTML=`<button data-act="prev" title="Назад">‹</button><button data-act="today">Сегодня</button><button data-act="next" title="Вперёд">›</button><div class="switches">${Object.entries({day:'День',week:'Неделя',month:'Месяц'}).map(([k,v])=>`<button data-act="${k}" class="${mode===k?'active':''}">${v}</button>`).join('')}</div><button class="primary" data-act="new">＋ Событие</button>`;
  let html='';
  if(query()){
   html='<h2>Результаты поиска</h2>'+ (matches(query()).map(([k,t])=>`<button data-find="${k}">${esc(t)}</button>`).join('')||'Событий не найдено');
  }else if(mode==='month'){
   html=`<h2>${month}</h2><div class="calGrid">${days.map(n=>`<strong>${n}</strong>`).join('')}${grid.map(d=>`<div data-date="${d}" class="calCell ${day===d?'picked':''}">${number(d)}${rows(d).map(tile).join('')}</div>`).join('')}</div>`;
  }else if(mode==='week'){
   html=weekView()
  }else{
   const dates=[day];
   const columns=dates.map(rows),start=desk.prefs.first,end=desk.prefs.last;
   html=`<h2>${full(day)}</h2><div id="hours"><div class="hourGrid"><b></b>${dates.map(d=>`<button data-date="${d}" class="${day===d?'active':''}">${days[(new Date(d).getUTCDay()+6)%7]} ${+d.slice(8)}</button>`).join('')}
    ${['Весь день',...Array.from({length:end-start},(_,i)=>String(start+i).padStart(2,'0')+':00')].map((h,i)=>`<small>${h}</small>`+dates.map((d,j)=>`<div data-date="${d}" data-hour="${i?h:'09:00'}">${columns[j].filter(r=>r.task||r.allDay?!i:i&&r.time.slice(0,2)===h.slice(0,2)).map(tile).join('')}</div>`).join('')).join('')}</div></div>`;
  }
  const pos=$('hours')?.scrollTop;
  if($('weekScroll'))weekScroll=$('weekScroll').scrollTop;
  body.innerHTML=html;
  if($('hours'))$('hours').scrollTop=pos??0;
  if($('weekScroll')){
   const scroller=$('weekScroll');
   // В собранном WebView атрибут style может блокироваться политикой CSP.
   // Задаём координаты через свойства DOM, сохраняя ограничения приложения.
   for(const block of scroller.querySelectorAll('.weekEvent')){
    const {start,length,lane,count}=block.dataset;
    const span=(desk.prefs.last-desk.prefs.first)*60;
    block.style.top=100*(start-desk.prefs.first*60)/span+'%';
    block.style.height=100*length/span+'%';
    block.style.left=100*lane/count+'%';
    block.style.width=100/count+'%';
   }
   enableDrag(scroller);
   scroller.scrollTop=weekScroll??0;
   scroller.onscroll=()=>weekScroll=scroller.scrollTop;
   updateClock();
  }
  const list=(mode==='week'?weekRows(day):rows(day)).filter(x=>mode!=='day'||x.task||x.allDay||(+x.time.slice(0,2)>=desk.prefs.first&&+x.time.slice(0,2)<desk.prefs.last)),r=list.find(x=>x.id===selectedId&&(!selectedSource||selectedSource===x.source))||list.find(x=>x.id===selectedId)||list[0];
  const series=r&&!r.task&&r.repeat!=='none';
  right.innerHTML=`<div class="cap">${day===date()?'Сегодня':day.split('-').reverse().join('.')}</div><h2>${full(day)}</h2>
   ${list.map(tile).join('')||'<p class="sub">На этот день ничего не запланировано.</p>'}
   <button class="outline" data-act="new">＋ Событие на эту дату</button>`;
  if(r){
   right.innerHTML+=`<hr><div class="cap">${r.task?'Срок задачи':esc(catName(r.cat))}</div><h2>${esc(r.title)}</h2>`;
   if(r.task)right.innerHTML+=`<button data-task-link="${r.id}" class="primary">Открыть задачу</button>`;
   else right.innerHTML+=`${details(r)}
    ${series?'<button data-act="one">Изменить только этот повтор</button>':''}
    <button class="outline" data-act="edit">${series?'Изменить серию':'Изменить'}</button>
    ${series?'<button data-act="skip">Пропустить этот повтор</button>':''}
    <button class="late" data-act="delete">${series?'Удалить серию':'Удалить событие'}</button>`;
  }
  if(r)objects.panel(right,r.id);
  $('taskCheck').onchange=e=>{showTasks=e.target.checked;render()};
  $('eventCheck').onchange=e=>{showEvents=e.target.checked;render()};
  left.onclick=top.onclick=right.onclick=body.onclick=run(async e=>{
   const el=e.target.closest('button,[data-date]');if(!el)return;
   const {act,date:d,pick,hour,find,taskLink}=el.dataset;
   if(find){localFilter='';return render(find)}
   if(taskLink)return ui.task(taskLink);
   if(d){
    let start=hour;
    // Щелчок по свободному месту округляем вниз до четверти часа.
    if(hour&&el.classList.contains('weekSlot')){
     const rect=el.getBoundingClientRect();
     const quarter=Math.min(3,Math.max(0,Math.floor((e.clientY-rect.top)*4/rect.height)));
     start=clock(minutes(hour)+quarter*15)
    }
    day=d;selectedId=pick||'';selectedSource=el.dataset.source||'';render();
    if(pick)right.querySelector('hr')?.scrollIntoView({block:'start'});
    if(start||el.dataset.all)edit(null,null,false,start,!!el.dataset.all);
    return
   }
   if(act==='new')return edit();
   if(act==='one'||act==='edit')return edit(r.id,r.source,act==='one');
   if(act==='delete'||act==='skip')return ui.modal(act==='skip'?'Пропустить повтор?':'Удалить событие'+(series?' и все повторы':'')+'?',esc(r.title),()=>update(act==='skip'?events.map(o=>o.id===r.id?{...o,skip:[...o.skip,r.source]}:o):events.filter(o=>o.id!==r.id)),'Подтвердить');
   if(act==='today')day=date();
   if(['day','week','month'].includes(act))mode=act;
   if(act==='next'||act==='prev'){const n=act==='next'?1:-1;day=mode==='month'?moveMonth(day,n):shift(day,n*(mode==='day'?1:7))}
   localFilter='';render();
  });
 }
 // Проверяем последний наступивший повтор каждой серии. После сна не показываем сотни старых окон.
 function due(e,now){
  if(e.cancelled||+e.alarm<0)return false;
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
  // Дополнительные сигналы имеют собственное состояние и не дублируют рассылку.
  for(const item of events)for(const state of [item,...(item.alerts||[])]){
   const e=item===state?item:{...item,snooze:0,waiting:0,...state,personal:'local',localOnly:true};
   const when=due(e,now);if(!when)continue;
   const me=people[0].id;
   // Ключ привязан к началу повтора, поэтому отсрочка не создаёт второе сообщение.
   desk.enqueue([...new Set([...(e.localOnly?[]:e.participants||[]),me])],{...e.methods,[me]:e.personal||'local'},e.title+' · '+stamp(when/1000),'event:'+e.id+':'+when).catch(ui.report);
   if(e.personal==='off'||(e.personal&&!['local','sound'].includes(e.personal))){e.seen=when;e.snooze=0;commit().catch(ui.report);continue}
   alarm.innerHTML=`<div class="cap">Напоминание · ${stamp(when/1000)}</div><h2>${esc(e.title)}</h2><p class="letterText">${esc(e.text)}</p><div class="row"><button class="outline">Через 10 мин</button><button class="primary">Готово</button></div>`;
   alarm.oncancel=ev=>ev.preventDefault();
   alarm.onclick=run(async ev=>{
    const b=ev.target.closest('button');if(!b)return;
    if(b.classList.contains('primary')){e.seen=when;e.snooze=0}else{e.snooze=Date.now()+600000;e.waiting=when}
    if(state!==item)Object.assign(state,{seen:e.seen,snooze:e.snooze,waiting:e.waiting});
    await commit();alarm.close();checkAlarms();
   });
   alarm.showModal();invoke('alarm_attention',{sound:e.personal==='sound'}).catch(ui.report);return;
  }
 }
 // Сохранение из чата не переключает активный раздел и не закрывает карточку.
 async function addFromMail(a,cat,source){
  const duration=a.duration??(a.reminder?5:60);
  if(!/^\d{4}-\d\d-\d\d$/.test(a.day)||!/^\d\d:\d\d$/.test(a.time)||duration<1||duration>1440||
     wall(instant(a.day,a.time,zone),zone)!==a.day+'T'+a.time)throw Error('Проверьте дату и время события');
  const event={id:crypto.randomUUID(),title:a.title,day:a.day,time:a.time,duration,zone,cat,allDay:false,alarm:a.reminder?0:15,repeat:'none',until:'',skip:[],created:Date.now(),seen:0,participants:[],methods:{},personal:'local',text:[source.from,source.subject,a.text||''].join('\n'),mail:source.id};
  const next=[...events,event];await save('calendar',next);events=next;checkAlarms()
 }
 async function saveWork(next){await save("calendar",next);events=next;if($("calendarNav").classList.contains("active"))render();checkAlarms()}
 return {saveWork,zone,wall,instant,occurs,expand:d=>rows(d,true),addFromMail,entries:()=>events.filter(e=>!e.cancelled),raw:()=>events,currentId:()=>selectedId,replaceEvents:items=>{events=items},init(data){events=data||[];if(!ui.testing()){checkAlarms();setInterval(()=>{updateClock();checkAlarms();if(lastDay!==date()){lastDay=date();if($('calendarNav').classList.contains('active'))render()}},15000)}},
  matches,render,search:()=>render(),create:()=>edit(),commit,finish:()=>true,
  async test(){
   if(!body.querySelector('.calGrid'))throw Error('month');
   if(events.length&&events[0].title!=='Проверка')throw Error('calendar restart');
   const e={title:'Проверка',id:crypto.randomUUID(),day:'2024-02-29',time:'10:00',zone:'UTC',repeat:'year',skip:[],alarm:15,created:0,seen:0};
   if(!occurs(e,'2028-02-29')||occurs(e,'2025-02-28')||!due(e,Date.parse('2024-02-29T09:49Z'))||instant('2026-07-01','10:00','Europe/Berlin')!==Date.parse('2026-07-01T08:00Z'))throw Error('calendar zone');
   const multi={...e,repeat:'week',weekdays:[1,3],until:'2024-03-06'};
   if(occurs(multi,e.day)||firstDate(multi)!=='2024-03-04'||!occurs(multi,multi.until)||occurs(multi,'2024-03-11'))throw Error('weekdays');
   if(!occurs({...multi,repeat:'month',monthDay:'05'},'2024-03-05')||!occurs({...multi,repeat:'year',annual:'03-03'},'2024-03-03'))throw Error('month/year');
   e.skip.push('2028-02-29');if(occurs(e,'2028-02-29'))throw Error('skip');
   await update([e]);if((await invoke('agenda_load',{area:'calendar'}))[0].id!==e.id)throw Error('calendar disk');
   mode='week';render();
   const columns=body.querySelectorAll('.weekDay');
   if(columns.length!==7||body.querySelectorAll('.weekSlot').length!==7*(desk.prefs.last-desk.prefs.first)||$('weekScroll').scrollWidth>$('weekScroll').clientWidth+1)throw Error('week');
   if(!columns[6].classList.contains('weekend')||!$('weekNow'))throw Error('week markers');
   const demo={...e,zone,day,time:'12:05',duration:30,repeat:'none',skip:[]};
   events.push({...demo,id:crypto.randomUUID()},{...demo,id:crypto.randomUUID(),time:'12:15'},{...demo,id:crypto.randomUUID(),time:'23:55'},{...demo,id:crypto.randomUUID(),allDay:true,time:'00:00',duration:1440});
   render();
   if(!body.querySelector('.weekAll .current .calTile:not(.deadline)'))throw Error('all day');
   const slot=body.querySelector('.weekDay.current .weekSlot'),event=body.querySelector('.weekDay.current .weekEvent');
   if(Math.abs(event.offsetTop-slot.offsetHeight*(725/60-desk.prefs.first))>1||Math.abs(event.offsetHeight-slot.offsetHeight/2)>1||event.offsetWidth>slot.offsetWidth*.55)throw Error('minute layout '+[event.offsetTop,event.offsetHeight,event.offsetWidth,slot.offsetHeight,slot.offsetWidth,slot.parentNode.offsetHeight,event.style.cssText].join(' / '));
   if(!weekRows(shift(day,1)).some(r=>r.carry===25))throw Error('midnight');
   const originalDay=day;
   await reschedule(event.dataset.pick,day,shift(day,1),615,75);
   if(events.at(-1).time!=='10:15'||events.at(-1).duration!==75||day!==shift(originalDay,1))throw Error('move');
   day=originalDay;mode='day';await update([e]);
   if(body.querySelectorAll('.hourGrid>small').length!==desk.prefs.last-desk.prefs.first+1)throw Error('day hours');
   const person={id:crypto.randomUUID(),name:'Тестовый контакт',routes:{}};
   people.push(person);edit();const fresh=$('agendaDialog').querySelector('form');
   if(!fresh.closest('dialog').classList.contains('eventForm'))throw Error('event size');
   if(fresh.elements.zone||!fresh.elements.cat.value)throw Error('calendar form');
   $('participants').querySelector('select').value=person.id;
   $('participants').querySelector('[data-invite]').click();
   people.pop();
   fresh.elements.namedItem('title').value='Обсуждение проекта';
   if(!fresh.checkValidity())throw Error('calendar form validity');
   fresh.requestSubmit();
   for(let i=0;i<100&&$('agendaDialog').open;i++)await new Promise(resolve=>setTimeout(resolve,20));
   const stored=await invoke('agenda_load',{area:'calendar'});
   if(!stored.at(-1).participants?.includes(person.id))throw Error('participants');
   if($('agendaDialog').open||stored.at(-1)?.title!=='Обсуждение проекта')throw Error('calendar form save');
  }};
}
