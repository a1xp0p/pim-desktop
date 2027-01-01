'use strict';
// Общий локальный обработчик. Во время запроса разрешено лишь чтение и построение плана.
// Для записи требуются подтверждённые шаги от Rust и проверка актуальности карточек.
const work=(()=>{
 const uid=()=>crypto.randomUUID(),now=()=>Math.floor(Date.now()/1000);
 const fail=message=>{throw Error(message)},check=(ok,message='Проверьте параметры')=>{if(!ok)fail(message)};
 const copy=x=>structuredClone(x),clean=s=>String(s??'').toLocaleLowerCase('ru').replace(/ё/g,'е').trim();
 const validDay=s=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
 const shift=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
 const days=(a,b)=>{check(validDay(a)&&validDay(b)&&b>=a&&Date.parse(b)-Date.parse(a)<=366*86400000,'Период до 367 дней');const out=[];for(let d=a;d<=b;d=shift(d,1))out.push(d);return out};
 const resolve=(rows,id)=>{const exact=rows.find(x=>x.id===id);if(exact)return exact;const found=rows.filter(x=>clean(x.name)===clean(id));check(found.length===1,'Уточните имя или UUID · '+id);return found[0]};
 const task=(id,trash=false)=>tasks.find(t=>t.id===id&&(trash||!t.trash))||fail('Задача недоступна · '+id);
 const page=(rows,a,n=50)=>{const i=Math.max(0,a.offset||0);return {total:rows.length,items:rows.slice(i,i+n),next:rows.length>i+n?i+n:null}};
 const summary=t=>({id:t.id,number:t.number,name:t.name,due:t.due,state:t.state,status:sharedTasks.phaseName(t),priority:t.priority,assignee:personName(t.assignee),requester:personName(t.requester),cat:catName(t.cat),star:t.star,modified:t.modified,revision:t.revision});
 const full=t=>({...summary(t),deal:t.deal||undefined,stage:t.crmStage||undefined,description:t.description,result:t.result,wait:t.wait,created:t.created,closed:t.closed,attachments:t.attachments,work:t.work,participants:t.notify?.map(personName)});
 const links=id=>{const ids=objects.related(id);return objects.catalog().filter(x=>ids.has(x.id))};
 const count=(arr,key)=>{const out=Object.create(null);for(const r of arr){const k=key(r);out[k]=(out[k]||0)+1}return out};
 function filterTasks(a){
  const filters=['assignee','requester','cat'].filter(k=>a[k]).map(k=>[k,resolve(k==='cat'?cats:people,a[k]).id]);
  return tasks.filter(t=>!!t.trash===!!a.trash&&filters.every(([k,v])=>t[k]===v)&&['state','priority','star'].every(k=>a[k]==null||a[k]===t[k])&&
   (!a.since||t.due>=a.since)&&(!a.until||t.due&&t.due<=a.until)&&(!a.query||clean([t.number,t.name,t.description,t.result,t.wait,personName(t.assignee),personName(t.requester),catName(t.cat),...(t.work?.checklist||[]).map(x=>x.text),...t.attachments.map(x=>x.name)].join(' ')).includes(clean(a.query))))
 }
 function readTasks(n,a){
  if(n==='task_time_report'||n==='task_estimate_remaining')return timeReport(a);
  if(n==='task_get_recurrence')return {rule:task(a.id).work?.repeat||null,occurrences:live().filter(x=>x.work?.series===a.id).map(summary)};
  if(n==='task_list_attachments')return task(a.id).attachments;
  if(n==='task_read')return full(task(a.id));
  if(n==='task_read_many'){check(a.ids.length<=30);return a.ids.map(id=>full(task(id)))}
  if(n==='task_list_categories')return cats;
  if(n==='task_list_assignees')return people.map(({id,name})=>({id,name}));
  if(n==='task_get_history'){const t=task(a.id,true);return {changes:t.history,revision:t.revision,shared:t.shared?.history?.map(h=>({at:h.at,user:h.user,comment:h.comment,phase:h.phase})),log:t.work?.log}}
  if(n==='task_get_links')return links(task(a.id).id);
  if(n==='task_find_similar'){
   const words=s=>new Set(clean(s).match(/[\p{L}\d]{3,}/gu)||[]);
   const q=words(a.id?task(a.id).name+' '+task(a.id).description:a.query);check(q.size,'Укажите название или UUID');
   return page(tasks.filter(t=>!t.trash&&t.id!==a.id).map(t=>{const w=words(t.name+' '+t.description);return {...summary(t),score:2*[...q].filter(x=>w.has(x)).length/(q.size+w.size)}}).filter(x=>x.score).sort((a,b)=>b.score-a.score),a)
  }
  let rows=filterTasks(a);
  if(n==='task_find_duplicates'){
   const groups=new Map();
   for(const t of rows){const key=clean(t.name).replace(/[^\p{L}\d]/gu,'');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(summary(t))}
   return page([...groups.values()].filter(g=>g.length>1),a)
  }
  const late=t=>t.state<5&&t.due&&t.due<date();
  if(n==='task_statistics')return {total:rows.length,overdue:rows.filter(late).length,byState:count(rows,t=>states[t.state]),byPerson:count(rows,t=>personName(t.assignee)),byCategory:count(rows,t=>catName(t.cat))};
  const match={task_search:()=>true,task_find_overdue:late,task_find_stalled:t=>t.state<5&&now()-t.modified>=(a.days??14)*86400,task_find_without_deadline:t=>t.state<5&&!t.due,task_find_without_result:t=>t.state===5&&!t.result.trim()}[n];
  check(match,'Команда не найдена');return page(rows.filter(match).map(summary),a)
 }
 // Сводки формируются на устройстве. Строки списков не содержат тел писем, файлов или служебных адресов.
 const shortTask=t=>({id:t.id,name:t.name.slice(0,120),state:t.state,due:t.due||undefined});
 function grouped(rows,key){
  const groups=new Map();
  for(const x of rows){const k=key(x);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(x)}
  return [...groups]
 }
 function duplicates(rows,key,a){
  // Даже большая группа одинаковых заголовков не должна раздувать одну страницу.
  return page(grouped(rows,key).filter(([,v])=>v.length>1).flatMap(([,v])=>v.map(x=>({...x,group:v[0].id}))),a,10)
 }
 function boardRead(n,a){
  let rows=filterTasks(a);
  if(n.startsWith('deal_'))rows=rows.filter(t=>t.deal&&(!a.stage||clean(t.crmStage)===clean(a.stage)));
  if(n==='deal_pipeline'||n==='task_board'){
   const groups=grouped(rows,t=>n==='task_board'?t.state:t.crmStage||'Без этапа');
   return page(groups.map(([stage,list])=>({stage,total:list.length,open:list.filter(t=>t.state<5).length,urgent:list.filter(t=>t.priority===2&&t.state<5).length,overdue:list.filter(t=>t.state<5&&t.due&&t.due<date()).length})),a,20)
  }
  return page(rows.filter(t=>n==='task_inbox'?t.state===1:n==='task_favorites'?t.star:n==='task_active_timers'?t.work?.timer:n==='task_shared_status'?t.shared:true)
   .map(t=>({...shortTask(t),...(n==='deal_search'?{stage:t.crmStage,owner:personName(t.assignee)}:n==='task_active_timers'?{minutes:spent(t)}:n==='task_shared_status'?{phase:sharedTasks.phaseName(t),conflict:!!t.shared.conflict}:{})})),a,10)
 }
 // Исключаем серверные идентификаторы и архивные поля. Старые адреса остаются доступны через routes.
 const channelsOf=p=>[...new Set(['email','phone',...desk.prefs.channels.map(c=>c.id)])].filter(k=>addressesOf(p,k).length);
 const contactRow=p=>({id:p.id,name:p.name,cat:catName(p.cat),channels:channelsOf(p)});
 const personById=id=>people.find(p=>p.id===id)||fail('Контакт не найден');
 const normalized=(ch,v)=>ch==='phone'?v.replace(/\D/g,''):String(v).trim().toLowerCase();
 function contactRead(n,a){
  if(n==='contact_details'){
   const p=personById(a.id);
   return {...contactRow(p),description:p.description,fields:p.fields.filter(f=>!f.archived).map(f=>[f.label,f.value]),addresses:Object.fromEntries(channelsOf(p).map(k=>[k,addressesOf(p,k)]))}
  }
  const cat=a.cat&&resolve(cats,a.cat).id,rows=people.slice(1).filter(p=>!cat||p.cat===cat);
  if(n==='contact_statistics')return {total:rows.length,channels:count(rows.flatMap(channelsOf),k=>k),categories:count(rows,p=>catName(p.cat))};
  if(n==='contact_find_duplicates'){
   const pairs=rows.flatMap(p=>channelsOf(p).flatMap(ch=>[...new Set(addressesOf(p,ch).map(v=>normalized(ch,v)))].filter(Boolean).map(key=>({id:p.id,name:p.name,ch,key}))));
   return duplicates(pairs,x=>x.ch+':'+x.key,a)
  }
  return page(rows.filter(p=>{
   const channels=channelsOf(p),has=a.channel?channels.includes(a.channel):channels.length>0;
   if(n==='contact_find_incomplete')return !has;
   return (!a.channel||has)&&(!a.query||clean([p.name,p.description,...p.fields.filter(f=>!f.archived).map(f=>f.value),...channels.flatMap(k=>addressesOf(p,k))].join(' ')).includes(clean(a.query)))
  }).map(contactRow),a,10)
 }
 function contactChange(n,a){
  const old=n==='contact_create'?null:personById(a.id);
  check(old!==people[0],'Собственную карточку измените вручную');
  const name=(a.name??old?.name??'').trim();
  check(name&&name.length<=80&&!people.some(p=>p!==old&&clean(p.name)===clean(name)),'Проверьте имя и дубли контактов');
  const fields=copy(old?.fields||[]),routes={...old?.routes};
  function add(ch,value){
   const v=value.trim();
   check(ch==='email'?/^[^\s@]+@[^\s@]+$/.test(v):ch==='phone'&&/^\+?[\d ()-]+$/.test(v)&&normalized(ch,v).length>=5,'Проверьте адрес и канал email или phone');
   check(!people.some(p=>addressesOf(p,ch,true).some(x=>normalized(ch,x)===normalized(ch,v))),'Адрес уже есть в книге');
   fields.push({id:uid(),channel:ch,label:ch==='phone'?'Телефон':'E-Mail',kind:ch==='phone'?'tel':'email',value:v,archived:false});routes[ch]||=v
  }
  if(a.email)add('email',a.email);
  if(a.phone)add('phone',a.phone);
  if(n==='contact_add_address')add(a.channel,a.address);
  check(n!=='contact_update'||a.name||a.cat||a.description!=null,'Укажите изменения');
  return {id:old?.id||null,remove:false,name,fields,routes,description:a.description??old?.description??'',cat:a.cat?resolve(cats,a.cat).id:old?.cat||cats[0].id}
 }
 // Только перечисленные параметры. Нельзя передать модели объект preferences с подключениями.
 function preferences(n){
  const {first,last,period,lines}=desk.prefs;
  if(!n.endsWith('planning'))return {first,last,period,lines};
  const p=config();
  return Object.fromEntries('start end lunch resume week off on reserve prep buffer minimum limit morning'.split(' ').map(k=>[k,p[k]]))
 }
 function settingsChange(n,a){
  const old=preferences(n),values=a.values??a;
  check(Object.keys(values).length&&Object.keys(values).every(k=>Object.hasOwn(old,k)),'Проверьте список настроек');
  const x={...old,...values},int=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
  if(n==='settings_set_planning'){
   check([x.start,x.end,x.lunch,x.resume].every(t=>typeof t==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(t))&&x.start<=x.lunch&&x.lunch<=x.resume&&x.resume<=x.end&&x.start<x.end,'Проверьте время работы и обеда');
   check(Array.isArray(x.week)&&x.week.length&&x.week.every(i=>int(i,0,6))&&[x.on,x.off].every(v=>Array.isArray(v)&&v.every(d=>typeof d==='string'&&validDay(d)))&&!x.on.some(d=>x.off.includes(d)),'Проверьте рабочие дни');
   check(typeof x.morning==='boolean'&&int(x.reserve,0,100)&&int(x.minimum,1,1440)&&[x.buffer,x.limit,x.prep].every(v=>int(v,0,1440)),'Проверьте ограничения');
   return {planning:{...desk.prefs.planning,...values}}
  }
  check(int(x.first,0,23)&&int(x.last,x.first+1,24)&&int(x.period,0,1440)&&[2,3].includes(x.lines),'Проверьте часы, интервал и строки');
  return values
 }
 function profileStep(tool,a){
  const contact=tool.startsWith('contact_'),old=contact?a.id?personById(a.id):null:preferences(tool);
  if(contact)contactChange(tool,a);else settingsChange(tool,a);
  return {tool,a,profile:true,fixed:true,snapshot:stampOf(old),label:contact?old?.name||a.name:'Настройки · '+JSON.stringify(old)}
 }
 async function applyProfile(s){
  const {tool:n,a,snapshot}=s;
  if(n.startsWith('contact_')){
   check(snapshot===stampOf(a.id?personById(a.id):null),'Контакт изменился');
   const args=contactChange(n,a);
   people=await invoke('person',args);redrawFilters();
   return people.find(p=>p.name===args.name)
  }
  check(snapshot===stampOf(preferences(n)),'Настройки изменились');
  const next=settingsChange(n,a);
  await desk.saveOptions(next);
  if(n==='settings_mail')agenda.mail.schedule()
 }
 async function read(n,a,ctx){
  if(n.startsWith('contact_'))return contactRead(n,a);
  if(n.startsWith('settings_'))return preferences(n);
  if(n.startsWith('deal_')||['task_inbox','task_board','task_favorites','task_active_timers','task_shared_status'].includes(n))return boardRead(n,a);
  if(n.startsWith('message_')){
   check(aiMessageRows&&$('aiMessages').checked&&aiMessageSession===desk.messageSource(),'Доступ к переписке изменился');
   return aiReadMessages(aiMessageRows,a,n)
  }
  if(dataAI.owns(n))return dataAI.read(n,a,ctx);
  if(['task_list_subtasks','task_get_dependencies','task_find_blocked','task_find_critical_path','task_checklist_progress'].includes(n))return graph(n,a);
  if(n.startsWith('meeting_'))return meetingRead(n,a);
  if(n.startsWith('planner_'))return risks(n,a);
  if(n.startsWith('control_'))return control(n,a);
  if(/_(free_slots|busy_slots|conflicts|working_hours|workdays|availability|common_slot|workload)$/.test(n)&&n.startsWith('calendar_'))return availability(n,a);
  if(n.startsWith('calendar_')||n==='reminder_list')return calendarRead(n,a);
  return readTasks(n,a)
 }
 const workFields=['name','description','due','priority','state','cat','assignee','requester','result','wait','star','notify','methods'];
 const fieldNames={stage:'Этап',channel:'Канал',address:'Адрес',phone:'Телефон',first:'Начало дня',last:'Конец дня',period:'Интервал почты, мин',lines:'Строк',values:'Параметры',name:'Название',title:'Заголовок',description:'Описание',due:'Срок',priority:'Приоритет',state:'Статус',cat:'Категория',assignee:'Исполнитель',requester:'Постановщик',result:'Результат',wait:'Ожидание',star:'Избранное',text:'Текст',day:'Дата',time:'Начало',duration:'Минут',source:'Повтор',minutes:'Минут',estimate:'План, мин',progress:'Готовность, %',remaining:'Осталось, мин',minimum:'Минимум, мин',parent:'Родитель',target:'Связь',start:'Начало',until:'До',location:'Место',url:'Ссылка',alarm:'Напомнить за, мин',repeat:'Повтор',zone:'Часовой пояс',participants:'Участники',share:'Передать через сервер',split:'Делить на части',days:'Дней',items:'Пункты',index:'Номер',done:'Готово',comment:'Комментарий',reason:'Причина',notify:'Оповещения'};
 const undo=[],readable=v=>typeof v==='object'?JSON.stringify(v):String(v??'');
 function patch(a){
  const out={};
  for(const key of workFields)if(Object.hasOwn(a,key)){
   const v=a[key];
   if(key==='cat')out.cat=resolve(cats,v).id;
   else if(['assignee','requester'].includes(key))out[key]=resolve(people,v).id;
   else if(key==='notify')out.notify=v.map(id=>resolve(people,id).id);
   else out[key]=v
  }
  if(out.description!=null)out.rich='';
  return out
 }
 function addText(t,s){
  t.description+=(t.description?'\n':'')+s;
  if(t.rich)t.rich+='<p>'+esc(s).replaceAll('\n','<br>')+'</p>'
 }
 async function write(t,fields,op,remember=true){
  const before=t&&copy(t);
  const x=copy(fields);
  x.work??={};x.work.log=[...(x.work.log||[]),{at:now(),action:op}].slice(-150);
  if(x.shared){
   check(!x.shared.removed&&!x.shared.conflict,'Проверьте конфликт или права общей задачи');
   if(x.justShared)delete x.justShared;
   else if(t&&['name','description','rich','due','priority','state','assignee','requester','result','wait','attachments'].some(k=>JSON.stringify(t[k])!==JSON.stringify(x[k]))||op in stages){
    if(t.state!==x.state||op in stages)x.shared.phase=({task_request_review:'review',task_return:'returned'})[op]||sharedTasks.phaseFor(x.state);
    sharedTasks.enqueue(x,op==='task_return'?x.work?.lastComment||'Возвращено на доработку':'')
   }
  }
  const saved=await invoke('write_task',{id:t?.id||null,revision:t?.revision||0,fields:x});
  if(t)Object.assign(t,saved);else tasks.push(saved);
  if(remember&&!x.shared){undo.push({id:saved.id,revision:saved.revision,before,op});if(undo.length>30)undo.shift()}
  return saved
 }
 function taskStep(n,a,ctx){
  if(n==='task_undo'){const u=latestUndo();return {tool:n,a:{id:u.id},revision:u.revision,label:task(u.id,true).name+' · '+u.op}}
  const t=a.id&&!a.id.startsWith('$')?task(a.id,n==='task_restore'):null;
  if(n==='task_add_attachment'||n.startsWith('task_link_')||n==='task_unlink'){
   const id=a.target||a.fileId,obj=objects.catalog().find(x=>x.id===id);
   if(!id.startsWith('$')){
    check(obj&&id!==a.id,'Объект не найден');
    if(n==='task_unlink')check(objects.related(a.id).has(id),'Связь не найдена');
    else{
     check(obj.kind===(n==='task_add_attachment'?'file':n.slice(10)),'Неверный вид объекта');
     if(['file','note'].includes(obj.kind))check(ctx.scope.includes(id),'Добавьте объект в материалы');
     if(obj.kind==='mail')check(agenda.mail.entries().some(m=>m.id===id&&m.box===ctx.box),'Выберите ящик письма')
    }
    a={...a,objectTitle:obj.title}
   }
  }
  if(n==='task_save_attachment'){const part=t.attachments.find(f=>f.id===a.part);check(part,'Нет вложения');a={...a,name:a.name||part.name}}
  if(n==='control_prepare_reminder'){
   const to=people.find(p=>p.id===t.assignee)?.routes?.email;
   check(ctx.box&&to,'Выберите ящик и укажите email исполнителя');a={...a,to,box:ctx.box}
  }
  const extra=a.ids?.map(id=>task(id)).map(x=>({id:x.id,revision:x.revision,name:x.name}));
  return {tool:n,a,category:ctx.category,revision:t?.revision,label:t?.name||a.name||a.title||'',shared:!!t?.shared,extra}
 }
 function taskSteps(n,a,ctx){
  if(n==='task_generate_occurrences'){
   const t=task(a.id);return days(a.since,a.until).filter(d=>recurrence(t,d)&&!existing(t.id,d)).map(day=>({...taskStep(n,{id:t.id,day},ctx),fixed:true}))
  }
  if(n==='task_create_many')return a.records.map(v=>{check(v.name&&Object.keys(v).every(k=>workFields.includes(k)));return taskStep('task_create',v,ctx)});
  if(n==='task_update_many'){const {ids,...fields}=a;return [...new Set(ids)].map(id=>taskStep('task_update',{...fields,id},ctx))}
  if(n==='task_split')return a.names.map(name=>taskStep(n,{id:a.id,name},ctx));
  return [taskStep(n,a,ctx)]
 }
 async function applyTask(s){
  const {tool:n,a,category}=s;
  if(n==='task_undo'){
   const u=latestUndo(),target=task(a.id,true);check(target.id===u.id&&target.revision===u.revision,'Изменения уже устарели');
   const saved=await write(target,u.before||{...target,trash:true},n,false);undo.pop();return saved
  }
  let t=a.id?task(a.id,n==='task_restore'):null;
  if(n==='control_prepare_reminder')return agenda.mail.workDraft(a.box,a.to,'Напоминание · '+t.name,a.text);
  let x=t?copy(t):{...newFields(''),cat:category};
  if(n.startsWith('deal_')){
   check(!t||t.deal&&!t.shared,'Сделка недоступна');
   Object.assign(x,patch(a),{deal:true,crmStage:a.stage.trim()});
   return write(t,x,n)
  }
  if(n.startsWith('task_link_')||n==='task_unlink'){
   check(objects.catalog().some(o=>o.id===a.target)&&a.target!==t.id,'Объект недоступен');
   await objects.change(t.id,a.target,n==='task_unlink');return
  }
  if(n==='task_add_attachment'){
   x.attachments.push(await invoke('file_to_mail',{id:a.fileId}));return write(t,x,n)
  }
  if(n==='task_save_attachment'){
   check(t.attachments.some(f=>f.id===a.part),'Вложение больше не доступно');
   const bytes=new Uint8Array(await invoke('get_part',{id:a.part}));
   const token=await invoke('begin_upload',{cat:category,name:a.name,size:bytes.length});
   try{
    for(let i=0;i<bytes.length;i+=2097152)await invoke('append_chunk',bytes.subarray(i,i+2097152),{headers:{'x-upload':token}});
    await invoke('finish_upload',{token});await notes.refresh()
   }catch(e){await invoke('abort_upload',{token}).catch(()=>{});throw e}
   return
  }
  if(['task_set_estimate','task_log_time','task_start_timer','task_stop_timer','task_set_progress'].includes(n))return timeOp(t,x,n,a);
  if(['task_set_recurrence','task_generate_occurrences','task_skip_occurrence','task_stop_recurrence'].includes(n))return repeatOp(t,x,n,a);
  if(n.startsWith('task_checklist_')||['task_create_subtask','task_set_parent','task_add_dependency','task_remove_dependency'].includes(n))return structure(t,x,n,a);
  if(n in stages){
   review(x,n,a);if(n==='task_return')x.work.lastComment=a.comment;
   return write(t,x,n)
  }
  if(n==='task_trash'||n==='task_restore'){x.trash=n==='task_trash';return write(t,x,n)}
  if(n==='task_postpone'){x.due=a.due;if(a.reason)addText(x,a.reason);return write(t,x,n)}
  if(n==='task_merge'){
   const sources=s.extra.map(v=>task(v.id));check(sources.length>=2,'Выберите несколько задач');
   x.name=a.name;x.description=sources.map(o=>'№ '+o.number+' · '+o.name+'\n'+o.description+'\n'+o.result).join('\n\n');
   x.attachments=[...new Map(sources.flatMap(o=>o.attachments).map(f=>[f.id,f])).values()];
   const saved=await write(null,x,n);
   for(const o of sources)await objects.change(saved.id,o.id,false);return saved
  }
  if(['task_copy','task_split'].includes(n)){
   x={...newFields(a.name||t.name+' · копия'),description:t.description,rich:t.rich,attachments:t.attachments,cat:t.cat,priority:t.priority,due:a.due??t.due,assignee:t.assignee,requester:t.requester};t=null
  }else if(n==='task_shift_deadline'){
   check(Math.abs(a.days)<=3650&&validDay(t.due),'Проверьте срок и сдвиг');
   for(let left=Math.abs(a.days);left;){x.due=shift(x.due,Math.sign(a.days));if(!a.workdays||working(x.due))left--}
  }else if(n==='task_add_comment')addText(x,a.text);
  else Object.assign(x,patch(a));
  return write(t,x,n)
 }
 function working(d){const p=config();return p.on.includes(d)||(!p.off.includes(d)&&p.week.includes(new Date(d).getUTCDay()))}
 function viewStep(s,i,title){
  const rows=Object.entries(s.a).filter(([k])=>!['id','ids'].includes(k)||s.data&&k==='ids').map(([k,v])=>{
   const label=fieldNames[k]||k;
   const editable=['name','title','description','text','result','due','time','day','duration','location','minutes','comment'].includes(k)&&!s.fixed;
   return editable?'<label>'+label+'<textarea rows="'+(String(v).length>70?3:1)+'" data-param="'+esc(k)+'">'+esc(v)+'</textarea></label>':'<div>'+esc(label)+' · '+esc(readable(v))+'</div>'
  }).join('');
  return '<div class="aiStep"><label class="aiCheck"><input type="checkbox" checked value="'+i+'"><strong>'+(i+1)+'. '+esc(s.label||title)+'</strong></label><p>'+esc(title)+(s.ref?" · "+esc(s.ref):"")+(s.needs?.length?" · после "+esc(s.needs.join(", ")):"")+'</p>'+(s.data?dataAI.review(s):'')+(s.shared?'<p class="late">Общая задача · общие поля попадут в очередь сервера.</p>':'')+(s.extra?'<p>'+esc(s.extra.map(v=>v.name).join(', '))+'</p>':'')+rows+'</div>'
 }
 // Повторная сверка после сохранения намерения закрывает окно между проверкой и записью.
 async function applyMessageStep(s){
  const m=aiCheckMessage(s),a=s.a;
  const source='Источник · '+s.message.source+' · '+m.id;
  const body=text=>[text,source].filter(Boolean).join('\n\n');
  if(['message_task','message_create_tasks'].includes(s.tool)){
   const fields={name:a.name,description:body(a.description)};
   if(a.due)fields.due=a.due;if(a.priority!=null)fields.priority=a.priority;
   const saved=await applyTask(taskStep('task_create',fields,s));
   try{return await desk.linkMessage(m,saved)}
   catch{throw Error('Создана задача № '+saved.number+', связь не подтверждена. Проверьте обсуждение перед повтором.')}
  }
  if(s.tool==='message_link_task'){
   return desk.linkMessage(m,task(a.taskId))
  }
  if(s.tool==='message_note')return saveNote({category:s.category,a:{title:a.title,text:body(a.text)}});
  if(s.tool==='message_event'){
   const fields={title:a.title,day:a.day,text:body(a.text)};
   if(a.time)fields.time=a.time;if(a.duration!=null)fields.duration=a.duration;
   return applyEvent(eventStep('calendar_create',fields,s),new Map())
  }
  return desk.applyMessage(s.tool,m,a.text)
 }
 async function execute(steps,selected,all,edits,begin,progress){
  check(await flush(),'Сначала сохраните изменения карточки');
  const report=[],versions=new Map(),outputs=new Map();
  for(const [i,s] of steps.entries()){
   if(!all&&!selected.has(i)){report.push((i+1)+' · пропущено');continue}
   try{
    if(s.needs?.some(k=>!outputs.has(k))){report.push((i+1)+' · пропущено из-за зависимости');continue}
    const a=s.a;
    if(!s.mail)for(const k of ['id','target','parent','type','cat','owner'])if(a[k]?.startsWith?.('$'))a[k]=outputs.get(a[k].slice(1))||fail('Нет результата связанного шага');
    if(s.importRow)s.mapping=edits[i]?.mapping;
    for(const [k,v] of Object.entries(edits[i]||{}))if(Object.hasOwn(a,k)&&!s.fixed)a[k]=typeof a[k]==='number'?Number(v):v;
    for(const v of [...(s.extra||[]),...(s.revision?[{id:a.id,revision:s.revision}]:[])])check(task(v.id,true).revision===(versions.get(v.id)??v.revision),'Задача изменилась');
    if(s.meeting)check(stampOf(eventBy(s.meeting))===s.snapshot,'Встреча изменена');
    // Контрольная точка после проверки версий и правок, до первой записи шага.
    if(s.message)aiCheckMessage(s);
    const finish=await begin?.(s.tool,a);
    const saved=s.profile?await applyProfile(s):s.message?await applyMessageStep(s):s.data?await dataAI.apply(s,versions):s.mail?await agenda.mail.approvedMail({tool:s.tool,args:a,category:s.category},false):s.link?await objects.change(a.id,a.target,false):s.note?await saveNote(s):s.draft?await agenda.mail.workDraft(a.box,a.to,a.title,a.text):s.event?await applyEvent(s,versions):await applyTask(s);if(!s.data&&saved?.revision)versions.set(saved.id,saved.revision);
    await finish?.(s.tool+' · выполнено · '+(saved?.id||saved?.item?.id||a.id||''));
    if(s.ref)outputs.set(s.ref,saved?.id||saved?.item?.id);
    if(s.origin&&saved?.id)await objects.change(s.origin,saved.id,false);
    if(s.meeting&&saved?.id)await objects.change(s.meeting,saved.id,false);
    if(progress)progress.completed++;
    report.push((i+1)+' · '+s.tool+' · выполнено'+(saved?.id?' · '+saved.id:''))
   }catch(e){await dataAI.failed(s,e).catch(err=>status(String(err),true));report.push((i+1)+' · '+String(e))}
  }
  list();if(selectedTaskVisible())card();return report.join('\n')
 }
 function selectedTaskVisible(){return !!selected&&!$('tasksView').hidden}
 function control(n,a){
  const me=people[0].id;
  let rows=filterTasks(a).filter(t=>t.shared||t.assignee!==t.requester||[3,4].includes(t.state));
  const idle=t=>now()-t.modified>(a.days??14)*86400;
  const match={control_my_assignments:t=>t.requester===me,control_assigned_to_me:t=>t.assignee===me,control_pending_review:t=>t.shared?t.shared.phase==='review':t.state===4,control_overdue_by_person:t=>t.state<5&&t.due&&t.due<date(),control_no_updates:t=>t.state<5&&idle(t),control_get_rework:t=>t.shared?.phase==='returned'||t.work?.review==='returned',control_find_risks:t=>t.state<5&&(t.shared?.conflict||idle(t)||!t.due||t.due<=date(a.days??3))}[n];
  if(match)rows=rows.filter(match);
  const byPerson=people.map(p=>{
   const mine=rows.filter(t=>t.assignee===p.id),active=mine.filter(t=>t.state<5);
   return {id:p.id,name:p.name,total:mine.length,open:active.length,overdue:active.filter(t=>t.due&&t.due<date()).length,minutes:active.reduce((sum,t)=>sum+(t.work?.remaining??t.work?.estimate??0),0),withoutEstimate:active.filter(t=>!t.work?.estimate).length}
  }).filter(x=>x.total);
  return {byPerson,...page(rows.map(t=>({...summary(t),result:t.result,conflict:!!t.shared?.conflict})),a)}
 }
 const stages={task_start:2,task_complete:5,task_reopen:2,task_cancel:6,task_delegate:3,task_take_control:4,task_request_review:4,task_accept:5,task_return:2};
 function review(t,n,a){
  if(n==='task_accept'||n==='task_return')check(t.shared?t.shared.phase==='review':t.state===4,'Задача не на приёмке');
  t.work??={};
  if(n==='task_request_review')t.work.review='review';
  else if(n==='task_return')t.work.review='returned';
  else if(n in stages)delete t.work.review;
  t.state=stages[n]??t.state;
  if(a.result!=null)t.result=a.result;
  if(a.reason||a.comment)addText(t,a.reason||a.comment);
  if(n==='task_delegate'){
   t.assignee=resolve(people,a.assignee).id;
   if(a.share&&!t.shared){sharedTasks.begin(t);t.justShared=true}
  }
 }
 function latestUndo(){
  const item=undo.at(-1);check(item,'Нет изменений для отмены');return item
 }
 const live=()=>tasks.filter(t=>!t.trash),children=id=>live().filter(t=>t.work?.parent===id);
 const pendingDeps=t=>(t.work?.deps||[]).filter(id=>!tasks.some(x=>x.id===id&&!x.trash&&x.state===5));
 const effort=t=>t.work?.remaining??Math.max(0,t.work?.progress?Math.ceil((t.work?.estimate||60)*(100-t.work.progress)/100):(t.work?.estimate||60)-spent(t));
 function graph(n,a){
  const t=a.id?task(a.id):null;
  if(n==='task_checklist_progress'){
   const items=t.work?.checklist||[],done=items.filter(x=>x.done).length;
   return {items,done,total:items.length,percent:items.length?Math.round(done*100/items.length):0}
  }
  if(n==='task_find_blocked')return page(live().filter(t=>t.state<5&&pendingDeps(t).length).map(t=>({...summary(t),waiting:pendingDeps(t)})),a);
  if(n==='task_list_subtasks'||n==='task_get_dependencies'){
   const seen=new Set(),out=[];
   const visit=(x,depth)=>{if(seen.has(x.id))return;seen.add(x.id);out.push({...summary(x),depth});for(const y of n==='task_list_subtasks'?children(x.id):live().filter(y=>x.work?.deps?.includes(y.id)))visit(y,depth+1)};
   visit(t,0);return {tree:out,dependents:live().filter(x=>x.work?.deps?.includes(t.id)).map(summary)}
  }
  const memo=new Map();
  function longest(x,path){
   if(memo.has(x.id))return memo.get(x.id);
   check(!path.includes(x.id),'Цикл зависимостей');
   const prev=live().filter(y=>y.state<5&&x.work?.deps?.includes(y.id)).map(y=>longest(y,[...path,x.id])).sort((a,b)=>b.minutes-a.minutes)[0];
   const r={minutes:(prev?.minutes||0)+effort(x),chain:[...(prev?.chain||[]),summary(x)]};memo.set(x.id,r);return r
  }
  return (t?[t]:live()).filter(x=>x.state<5).map(x=>longest(x,[])).sort((a,b)=>b.minutes-a.minutes)[0]||{minutes:0,chain:[]}
 }
 async function structure(t,x,n,a){
  x.work??={};const w=x.work;
  if(n==='task_create_subtask'){
   const sub={...newFields(a.name),cat:t.cat,assignee:t.assignee,due:t.due,...patch(a),work:{parent:t.id}};
   return write(null,sub,n)
  }
  if(n==='task_set_parent')w.parent=a.parent||'';
  if(n==='task_add_dependency')w.deps=[...new Set([...(w.deps||[]),a.target])];
  if(n==='task_remove_dependency')w.deps=(w.deps||[]).filter(k=>k!==a.target);
  if(['task_set_estimate','task_log_time','task_start_timer','task_stop_timer','task_set_progress'].includes(n))return timeOp(t,x,n,a);
  if(['task_set_recurrence','task_generate_occurrences','task_skip_occurrence','task_stop_recurrence'].includes(n))return repeatOp(t,x,n,a);
  if(n.startsWith('task_checklist_')){
   const entries=w.checklist??=[],item=entries[a.index-1];
   if(n==='task_checklist_create'||n==='task_checklist_add'){
    check(!entries.length||n==='task_checklist_add','Чек-лист уже есть');
    for(const text of a.items){check(text.trim());entries.push({id:uid(),text:text.trim(),done:false})}
   }else{
    check(item,'Нет такого пункта');
    if(n==='task_checklist_complete')item.done=a.done??true;
    if(n==='task_checklist_update')item.text=a.text;
    if(n==='task_checklist_to_task'){
     check(!item.task,'Уже преобразовано');
     const sub=await structure(t,x,'task_create_subtask',{name:item.text});item.task=sub.id
    }
   }
  }
  return write(t,x,n)
 }
 // Ручная панель использует те же команды и сверку ревизии, что и помощник.
 function panel(root,t){
  const w=t.work||{},items=w.checklist||[],subs=children(t.id);
  const choices=live().filter(x=>x.id!==t.id).map(x=>'<option value="'+x.id+'">№ '+x.number+' · '+esc(x.name)+'</option>').join('');
  root.innerHTML='<div class="workPanel"><h3>Подзадачи · '+subs.length+'</h3>'+subs.map(x=>'<button data-jump="'+x.id+'">'+(x.state===5?'✓ ':'')+esc(x.name)+'</button>').join('')+
   '<button data-do="sub">＋ Подзадача</button><button data-do="relations">Родитель и зависимости</button>'+
   (w.parent?'<small>Родитель · '+esc(tasks.find(x=>x.id===w.parent)?.name||'В корзине')+'</small>':'')+
   (w.deps||[]).map(id=>'<small>После · '+esc(tasks.find(x=>x.id===id)?.name||'В корзине')+'</small>').join('')+
   '<h3>Чек-лист · '+items.filter(x=>x.done).length+' / '+items.length+'</h3>'+
   items.map((x,i)=>'<div class="workLine"><label><input type="checkbox" data-check="'+i+'" '+(x.done?'checked':'')+'> '+esc(x.text)+'</label><button data-item="'+i+'" title="Изменить">✎</button>'+(x.task?'<button data-jump="'+x.task+'">Открыть</button>':'<button data-sub="'+i+'">В задачу</button>')+'</div>').join('')+
   '<button data-do="add">＋ Пункты</button></div>';
  root.firstChild.insertAdjacentHTML('beforeend','<h3>Повторение</h3><button data-do="repeat">'+(w.repeat?esc(repeats[w.repeat.repeat])+' · '+w.repeat.interval:'Задать правило')+'</button>'+(w.repeat?'<button data-do="generate">Сформировать за период</button><button data-do="stopRepeat">Остановить повторы</button>':''));
  root.firstChild.insertAdjacentHTML('beforeend','<h3>Трудозатраты · '+(w.progress||0)+'%</h3><progress max="100" value="'+(w.progress||0)+'"></progress><small>План '+(w.estimate??'—')+' мин · Факт '+spent(t)+' мин · Осталось '+effort(t)+' мин</small><button data-do="estimate">План и готовность</button><button data-do="timer">'+(w.timer?'Остановить · с '+stamp(w.timer):'Запустить таймер')+'</button><button data-do="log">＋ Записать время</button>'+[...(w.time||[])].reverse().map(v=>'<small>'+esc(v.day)+' · '+v.minutes+' мин · '+esc(v.text)+'</small>').join(''));
  const call=async(n,a)=>{await applyTask({tool:n,a:{id:t.id,...a},category:t.cat});list(true);panel(root,t)};
  root.onclick=async e=>{
   const d=e.target.closest('button,input')?.dataset;if(!d)return;
   try{
    check(await flush()&&selected===t,'Обновите задачу');
    if(d.jump)return agenda.task(d.jump);
    if(d.check!=null)return await call('task_checklist_complete',{index:+d.check+1,done:e.target.checked});
    if(d.sub!=null)return await call('task_checklist_to_task',{index:+d.sub+1});
    if(d.item!=null)return agenda.modal('Изменить пункт','<label>Текст<input required name="text" value="'+esc(items[d.item].text)+'"></label>',v=>call('task_checklist_update',{index:+d.item+1,text:v.text}));
    if(d.do==='timer')return await call(w.timer?'task_stop_timer':'task_start_timer',{});
    if(d.do==='log')return agenda.modal('Запись времени','<label>Дата<input type="date" name="day" required value="'+date()+'"></label><label>Минут<input type="number" min="1" value="30" name="minutes" required></label><label>Что сделано<textarea name="text"></textarea></label>',v=>call('task_log_time',{...v,minutes:+v.minutes}));
    if(d.do==='estimate')return agenda.modal('План работы','<label>Начало<input type="date" name="start" value="'+(w.start||date())+'"></label>'+['estimate','remaining','minimum','progress'].map((k,i)=>'<label>'+fieldNames[k]+'<input type="number" min="0" name="'+k+'" value="'+(w[k]??[60,'',30,0][i])+'" '+(i===1?'':'required')+'></label>').join('')+'<label class="personCheck"><input name="split" type="checkbox" '+(w.split?'checked':'')+'>Разрешить деление</label>',v=>call('task_set_estimate',{...v,estimate:+v.estimate,remaining:v.remaining===''?undefined:+v.remaining,minimum:+v.minimum,progress:+v.progress,split:!!v.split}));
    if(d.do==='repeat'){
     const r=w.repeat||{};
     return agenda.modal('Повторение','<label>Период<select name="repeat">'+Object.entries(repeats).map(([v,n])=>'<option value="'+v+'" '+(v===r.repeat?'selected':'')+'>'+n+'</option>').join('')+'</select></label><label>Интервал<input name="interval" type="number" min="1" max="365" value="'+(r.interval||1)+'" required></label><label>Исходная дата<input type="date" name="start" value="'+(r.start||t.due||date())+'" required></label><label>По дату<input type="date" name="until" value="'+(r.until||'')+'"></label><p>Будущие экземпляры создаются при работе PIM в день повтора.</p>',v=>call('task_set_recurrence',{...v,interval:+v.interval}))
    }
    if(d.do==='stopRepeat')return await call('task_stop_recurrence',{});
    if(d.do==='generate')return agenda.modal('Сформировать повторы','<label>С<input type="date" name="since" required value="'+date()+'"></label><label>По<input type="date" name="until" required value="'+date(30)+'"></label>',async v=>{for(const s of taskSteps('task_generate_occurrences',{id:t.id,...v},{}))await call(s.tool,s.a)});
    if(d.do==='sub')return agenda.modal('Новая подзадача','<label>Название<input name="name" required maxlength="200"></label>',v=>call('task_create_subtask',v));
    if(d.do==='add')return agenda.modal('Пункты чек-листа','<label>Один пункт на строку<textarea name="text" required rows="6"></textarea></label>',v=>call('task_checklist_add',{items:v.text.split('\n').filter(x=>x.trim())}));
    if(d.do==='relations'){
     const f=agenda.modal('Связи задачи','<label>Родитель<select name="parent"><option value="">Нет</option>'+choices+'</select></label><label>После выполнения (Ctrl для выбора нескольких)<select name="deps" multiple size="7">'+choices+'</select></label>',async v=>{
      const data={...w,parent:v.parent,deps:[...f.elements.deps.selectedOptions].map(o=>o.value)};
      await write(t,{...t,work:data},'Связи задачи');list(true);panel(root,t)
     });
     f.elements.parent.value=w.parent||'';for(const opt of f.elements.deps.options)opt.selected=w.deps?.includes(opt.value)||false
    }
   }catch(e){status(String(e),true);panel(root,t)}
  }
 }
 const repeats={day:'Дни',workday:'Рабочие дни',week:'Недели',month:'Месяцы',lastWorkday:'Последний рабочий день месяца',quarter:'Кварталы',year:'Годы',after:'Дней после выполнения'};
 function recurrence(t,d){
  const r=t.work?.repeat;if(!r||d<=r.start||r.until&&d>r.until||r.skip?.includes(d))return false;
  const n=r.interval,delta=(Date.parse(d)-Date.parse(r.start))/86400000;
  const cur=new Date(d),base=new Date(r.start),month=(cur.getUTCFullYear()-base.getUTCFullYear())*12+cur.getUTCMonth()-base.getUTCMonth();
  const end=new Date(Date.UTC(cur.getUTCFullYear(),cur.getUTCMonth()+1,0)).getUTCDate();
  switch(r.repeat){
   case 'day':return delta%n===0;
   case 'workday':return working(d)&&daysBetween(r.start,d).filter(working).length%n===0;
   case 'week':return Math.floor((delta+(base.getUTCDay()+6)%7)/7)%n===0&&(r.weekdays?.length?r.weekdays:[base.getUTCDay()]).includes(cur.getUTCDay());
   case 'lastWorkday':return month%n===0&&working(d)&&!daysBetween(d,d.slice(0,8)+end).some(working);
   case 'after':return t.state===5&&!!t.closed&&shift(localDate(new Date(t.closed*1000)),n)===d;
   default:return month%(n*({quarter:3,year:12}[r.repeat]||1))===0&&cur.getUTCDate()===Math.min(end,base.getUTCDate())
  }
 }
 const localDate=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
 function daysBetween(a,b){const out=[];for(let d=shift(a,1);d<=b;d=shift(d,1))out.push(d);return out}
 const existing=(id,d)=>tasks.some(t=>t.work?.series===id&&t.work?.occurrence===d);
 async function repeatOp(t,x,n,a){
  x.work??={};const r=x.work.repeat;
  if(n==='task_set_recurrence'){
   const start=a.start||t.due||date(),interval=a.interval??1;
   check(Object.hasOwn(repeats,a.repeat)&&validDay(start)&&(!a.until||validDay(a.until)&&a.until>=start)&&interval>=1&&interval<=365&&(!a.weekdays||a.weekdays.every(k=>k>=0&&k<=6)),'Проверьте параметры повторения');
   x.work.repeat={start,interval,repeat:a.repeat,until:a.until||'',weekdays:a.weekdays||[],skip:[]}
  }else if(n==='task_stop_recurrence')delete x.work.repeat;
  else if(n==='task_skip_occurrence'){check(r&&validDay(a.day)&&!existing(t.id,a.day),'Повтор уже создан или нет правила');r.skip.push(a.day)}
  else{
   check(recurrence(t,a.day)&&!existing(t.id,a.day),'Повтор уже создан или пропущен');
   const fields={...newFields(t.name),priority:t.priority,assignee:t.assignee,requester:t.requester,cat:t.cat,description:t.description,rich:t.rich,attachments:t.attachments,due:a.day,work:{series:t.id,occurrence:a.day,estimate:x.work.estimate,checklist:(x.work.checklist||[]).map(c=>({id:uid(),text:c.text,done:false}))}};
   if(r.repeat==='after')fields.work.repeat={...r,start:a.day};
   return write(null,fields,n)
  }
  return write(t,x,n)
 }
 // Пользователь включает правило явно. Одинаковая пара «серия + дата» никогда
 // не создаётся повторно, даже если полученная задача в локальной корзине.
 let generating=false;
 async function recurringTick(){
  if(!ready||testingMode||profileBusy||generating||assistant.active()||dirty||writing||document.querySelector('dialog[open]'))return;
  generating=true;
  try{
   let changed=false;
   for(const t of live().filter(x=>x.work?.repeat&&x.state!==6)){
    const r=t.work.repeat;
    const d=r.repeat==='after'&&t.closed?shift(localDate(new Date(t.closed*1000)),r.interval):date();
    if(d<=date()&&recurrence(t,d)&&!existing(t.id,d)){await repeatOp(t,copy(t),'task_generate_occurrences',{day:d});changed=true}
   }
   if(changed)list(true)
  }finally{generating=false}
 }
 setInterval(()=>recurringTick().catch(e=>status(String(e),true)),60000);
 function spent(t){const w=t.work||{};return (w.spent||0)+(w.timer?Math.max(0,Math.floor((now()-w.timer)/60)):0)}
 function timeReport(a){
  const items=(a.id?[task(a.id)]:filterTasks({assignee:a.assignee})).map(t=>{
   const w=t.work||{},log=(w.time||[]).filter(r=>(!a.since||r.day>=a.since)&&(!a.until||r.day<=a.until));
   return {id:t.id,title:t.name,plan:w.estimate||0,actual:a.since||a.until?log.reduce((sum,r)=>sum+r.minutes,0):spent(t),progress:w.progress||0,remaining:effort(t),timer:w.timer,log:a.id?log:undefined}
  });
  const sum=k=>items.reduce((s,x)=>s+x[k],0);return {items,plan:sum('plan'),actual:sum('actual'),remaining:sum('remaining')}
 }
 async function timeOp(t,x,n,a){
  const w=x.work??={};
  if(n==='task_start_timer'){check(!w.timer,'Таймер уже идёт');w.timer=now()}
  if(n==='task_stop_timer'||n==='task_log_time'){
   const timed=n==='task_stop_timer';if(timed)check(w.timer,'Таймер не запущен');
   const minutes=timed?Math.max(1,Math.round((now()-w.timer)/60)):a.minutes;
   check(minutes>0&&Number.isInteger(minutes)&&validDay(a.day||date()),'Проверьте время');
   (w.time??=[]).push({minutes,day:a.day||date(),text:a.text||'',started:timed?w.timer:undefined});
   if(timed)delete w.timer;
   w.spent=(w.spent||0)+minutes;if(w.remaining!=null)w.remaining=Math.max(0,w.remaining-minutes)
  }
  if(Object.hasOwn(a,"remaining")&&a.remaining===undefined)delete w.remaining;
  for(const k of ['estimate','remaining','minimum','progress','split','start']){
   if(a[k]==null)continue;
   if(k==='start')check(!a.start||validDay(a.start));
   else if(k!=='split')check(Number.isInteger(a[k])&&a[k]>=0&&(k!=='progress'||a[k]<=100));
   w[k]=a[k]
  }
  return write(t,x,n)
 }
 // Источник повторов и преобразования часовых поясов общий с календарём PIM.
 const cal=()=>agenda.calendar,eventBy=(id,any=false)=>cal().raw().find(e=>e.id===id&&(any||!e.cancelled))||fail('Событие недоступно');
 const weekStart=d=>shift(d,-((new Date(d).getUTCDay()+6)%7));
 function bounds(n,a){
  const d=a.day||a.since||date();check(validDay(d),'Проверьте дату');
  let first=d,last=d;
  if(n.endsWith('_week')){first=weekStart(d);last=shift(first,6)}
  else if(n.endsWith('_month')){first=d.slice(0,8)+'01';last=new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),0)).toISOString().slice(0,10)}
  else if(!n.endsWith('_day')){first=a.since||(n==='calendar_get_missed'?date(-30):d);last=a.until||(n==='calendar_get_missed'?date():shift(first,29))}
  return days(first,last)
 }
 const eventSummary=e=>({id:e.id,title:e.title,day:e.day,time:e.time,duration:+e.duration,allDay:e.allDay,source:e.source,zone:e.zone,cat:catName(e.cat),repeat:e.repeat,location:e.location,alarm:e.alarm,additional:e.alerts?.map(x=>x.alarm),task:e.taskId});
 function calendarRead(n,a){
  if(n==='calendar_read_many'){check(a.ids.length<=30);return a.ids.map(id=>eventBy(id))}
  if(n==='calendar_get_participants')return (eventBy(a.id).participants||[]).map(id=>({id,name:personName(id)}));
  if(n==='calendar_get_recurring')return page(cal().entries().filter(e=>e.repeat!=='none'),a);
  const cat=a.cat&&resolve(cats,a.cat).id,who=a.participant&&resolve(people,a.participant).id;
  const match=e=>(!a.query||clean([e.title,e.text,e.location,e.url].join(' ')).includes(clean(a.query)))&&(!cat||cat===e.cat)&&(!who||e.participants?.includes(who));
  if(n==='calendar_search'&&(a.trash||!a.since&&!a.until))return page(cal().raw().filter(e=>!!e.cancelled===!!a.trash&&match(e)).map(eventSummary),a);
  const dates=bounds(n,a);
  let rows=dates.flatMap(d=>cal().expand(d)).filter(match);
  if(n==='calendar_find_duplicates')return duplicates(rows.map(eventSummary),x=>JSON.stringify([clean(x.title),x.day,x.time]),a);
  if(n==='calendar_without_alarm')return page(rows.filter(e=>!(e.alarm>=0)&&!e.alerts?.length).map(eventSummary),a,10);
  if(n==='calendar_agenda'){
   const due=live().filter(t=>t.state<5&&dates.includes(t.due)).map(t=>({kind:'task',day:t.due,...shortTask(t)}));
   return page([...due,...rows.map(e=>({kind:'event',id:e.id,title:e.title,day:e.day,time:e.time}))].sort((a,b)=>(a.day+(a.time||'')).localeCompare(b.day+(b.time||''))),a,10)
  }
  if(n==='calendar_statistics')return {count:rows.length,minutes:rows.reduce((s,e)=>s+Number(e.duration||0),0),byDay:count(rows,e=>e.day),byCategory:count(rows,e=>catName(e.cat))};
  if(n==='calendar_get_missed')rows=rows.filter(e=>{const ms=new Date(e.day+'T'+(e.time||'00:00')).getTime();return e.alarm>=0&&ms<Date.now()&&ms>e.seen});
  if(n==='calendar_get_reminders'||n==='reminder_list')rows=rows.filter(e=>e.alarm>=0);
  const result=page(rows.map(eventSummary),a);
  if(['calendar_get_day','calendar_get_week','calendar_get_month','calendar_get_range'].includes(n))result.deadlines=live().filter(t=>t.state<5&&dates.includes(t.due)).map(summary);
  return result
 }
 // Снимок хранится в предложении. Проверяем только затронутые записи, включая исключения серии.
 const eventUndo=[],stampOf=e=>JSON.stringify(e);
 const eventFields='title day time duration cat location url participants text allDay zone alarm repeat until weekdays taskId'.split(' ');
 function eventStep(tool,a,ctx){
  if(tool==='calendar_undo'){
   const u=eventUndo.at(-1);check(u,'Нет изменений');return {tool,a:{},event:true,label:u.label,key:u.key}
  }
  const deferred=a.id?.startsWith('$');
  const old=a.id&&!deferred?eventBy(a.id,tool==='calendar_restore'):null;
  if(tool==='calendar_set_participants')a.participants??=[];
  if(tool==='calendar_set_location')a.location??='';
  if(tool==='calendar_set_meeting_link')a.url??='';
  const s={tool,a,event:true,category:ctx.category,label:(old?.title||a.title||a.id)+(old?.repeat&&old.repeat!=='none'&&!a.source?' · вся серия':''),snapshot:stampOf(old)};
  if(!deferred)eventChange(s,old);return s
 }
 function eventChange(s,old){
  const {tool:n,a}=s;
  const e=copy(old||{id:uid(),time:'09:00',zone:cal().zone,allDay:false,duration:60,cat:s.category||cats[0]?.id,text:'',participants:[],methods:{},repeat:'none',skip:[],until:'',created:Date.now(),seen:0,alarm:15,personal:'local',localOnly:true});
  for(const k of eventFields)if(Object.hasOwn(a,k))e[k]=a[k];
  if(a.cat)e.cat=resolve(cats,a.cat).id;
  if(a.participants){e.participants=a.participants.map(v=>resolve(people,v).id);e.methods={};e.localOnly=true}
  if(n==='calendar_copy'){e.id=uid();e.created=Date.now();e.localOnly=true;e.skip=[]}
  if(n==='calendar_cancel'||n==='calendar_restore')e.cancelled=n==='calendar_cancel';
  if(a.day||a.time||a.zone||a.alarm!=null){e.seen=0;e.snooze=0;if(e.alerts)e.alerts=e.alerts.map(x=>({alarm:x.alarm,seen:0}))}
  check(e.title?.trim()&&validDay(e.day)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(e.time),'Укажите название, дату и время');
  check(cal().wall(cal().instant(e.day,e.time,e.zone),e.zone)===e.day+'T'+e.time,'Недоступное время');
  check(Number.isInteger(+e.duration)&&e.duration>0&&e.duration<=1440&&Number.isInteger(+e.alarm)&&e.alarm>=-1&&e.alarm<=525600);
  if(a.url)check(new URL(a.url).protocol==='https:','Нужна ссылка HTTPS');
  if(n==='reminder_create'){e.alarm=a.alarm??0;e.duration=5;e.reminder=true}
  if(n==='reminder_cancel'){e.alarm=-1;e.alerts=[];e.snooze=0}
  if(n==='reminder_set_multiple'){
   const values=[...new Set(a.minutesList)];check(values.length<=8&&values.every(x=>x>=0&&x<=525600));
   e.alarm=values.shift();e.seen=e.snooze=0;e.alerts=values.map(alarm=>({alarm,seen:0}))
  }
  if(['reminder_snooze','reminder_complete'].includes(n)){
   const d=a.source||(e.repeat==='none'?e.day:null);check(d&&cal().occurs(e,d)&&e.alarm>=0,'Уточните дату повтора');
   e.waiting=cal().instant(d,e.time,e.zone);e.snooze=0;
   if(n==='reminder_snooze'){check(a.minutes>0);e.snooze=Date.now()+60000*a.minutes}else e.seen=Math.max(e.seen,e.waiting)
  }
  check(['none','day','week','month','year'].includes(e.repeat)&&(!e.until||validDay(e.until)&&e.until>=e.day)&&(!e.weekdays||e.weekdays.every(x=>x>=0&&x<7)),'Проверьте правило повторения');
  if(n==='calendar_create_series')check(e.repeat!=='none');
  if(a.source&&n.startsWith('calendar_')){
   check(old.repeat!=='none'&&validDay(a.source)&&cal().occurs(old,a.source),'Нет такого повтора');
   const prior=copy(old);
   if(n==='calendar_skip_occurrence'){prior.skip.push(a.source);return [prior]}
   e.id=uid();e.day=a.day||a.source;e.seen=e.snooze=0;
   if(n==='calendar_update_occurrence'){prior.skip.push(a.source);e.repeat='none';e.until='';e.skip=[]}
   else{prior.until=shift(a.source,-1);e.skip=old.skip.filter(d=>d>=a.source);check(!e.until||e.until>=e.day)}
   return [prior,e]
  }
  return [e]
 }
 async function applyEvent(s,versions){
  const rows=cal().raw(),id=s.a.id;
  if(s.tool==='calendar_undo'){
   const u=eventUndo.at(-1);check(u?.key===s.key&&u.after.every(x=>stampOf(eventBy(x.id,true))===stampOf(x)),'Календарь изменился');
   await cal().saveWork(rows.filter(x=>!u.after.some(y=>x.id===y.id)).concat(u.before));eventUndo.pop();return
  }
  const old=id?eventBy(id,true):null;
  check(!id||stampOf(old)===(versions.get(id)??s.snapshot),'Событие изменилось');
  const after=eventChange(s,old);if(s.planned)checkSlot(after.at(-1),id);
  const before=rows.filter(x=>after.some(y=>x.id===y.id));
  await cal().saveWork(rows.filter(x=>!before.includes(x)).concat(after));
  eventUndo.push(copy({before,after,label:s.label,key:uid()}));if(eventUndo.length>50)eventUndo.shift();
  for(const e of after)versions.set(e.id,stampOf(e));return after.at(-1)
 }
 function stepsFor(n,a,ctx){
  if(n==='contact_move_many')return [...new Set(a.ids)].map(id=>profileStep(n,{id,cat:a.cat}));
  if(/^(settings|contact)_/.test(n))return [profileStep(n,a)];
  if(n==='task_shift_many')return [...new Set(a.ids)].map(id=>taskStep('task_shift_deadline',{id,days:a.days,workdays:!!a.workdays},ctx));
  if(n.startsWith('deal_')){
   check(a.stage.trim()&&a.stage.length<=120,'Проверьте этап');
   if(n==='deal_create')return [taskStep(n,a,ctx)];
   return [...new Set(a.ids||[a.id])].map(id=>{
    const t=task(id);check(t.deal&&!t.shared,'Выберите локальную сделку');
    return {...taskStep(n,{id,stage:a.stage},ctx),label:t.name+' · '+(t.crmStage||'Без этапа')}
   })
  }
  if(n.startsWith('message_')){
   const steps=aiMessageSteps(n,a,ctx);
   if(n==='message_link_task'){
    const t=task(a.taskId);
    steps[0].extra=[{id:t.id,revision:t.revision,name:t.name}];
    steps[0].label+=' → № '+t.number+' · '+t.name
   }
   return steps
  }
  if(dataAI.owns(n))return dataAI.steps(n,a,ctx);
  if(n==='pim_note')return [{tool:n,a,category:ctx.category,note:true,label:a.title}];
  if(n==='pim_link')return [{tool:n,a,link:true,label:[a.id,a.target].map(id=>id.startsWith('$')?id:objects.catalog().find(x=>x.id===id)?.title||fail('Проверьте связь')).join(' ↔ ')}];
  if(n.startsWith('meeting_'))return meetingSteps(n,a,ctx);
  if(n==='calendar_create_many')return a.records.map(v=>{check(Object.keys(v).every(k=>eventFields.slice(0,11).includes(k)));return eventStep('calendar_create',v,ctx)});
  if(n==='calendar_update_many'){const {ids,...patch}=a;return [...new Set(ids)].map(id=>eventStep('calendar_update',{...patch,id},ctx))}
  if(/^(calendar|reminder)_/.test(n))return [eventStep(n,a,ctx)];
  return taskSteps(n,a,ctx)
 }
 const config=()=>({start:'09:00',end:'18:00',lunch:'13:00',resume:'14:00',week:[1,2,3,4,5],off:[],on:[],reserve:15,prep:0,buffer:10,minimum:30,limit:6,morning:true,...desk.prefs.planning});
 const minutes=t=>{check(/^([01]\d|2[0-3]):[0-5]\d$/.test(t),'Ожидается ЧЧ:ММ');return +t.slice(0,2)*60 + +t.slice(3)};
 const clock=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
 // Все интервалы полуоткрытые. Вычитание из уже свободных окон исключает двойной учёт пересечений.
 const cut=(slots,l,r)=>slots.flatMap(([a,b])=>b<=l||r<=a?[[a,b]]:[[a,l],[r,b]].filter(([x,y])=>x<y));
 const size=slots=>slots.reduce((s,[x,y])=>s+y-x,0);
 function loadDay(day,extra=[],ignore=''){
  const p=config(),a=minutes(p.start),b=minutes(p.end);
  let slots=working(day)?cut([[a,b]],minutes(p.lunch),minutes(p.resume)):[];
  const capacity=size(slots),busy=[],conflicts=[];
  for(const delta of [-1,0,1]){
   const d=shift(day,delta);
   for(const e of [...cal().expand(d),...extra.filter(v=>v.day===d)]){
    if(e.id===ignore||e.reminder)continue;
    const l=1440*delta+(e.allDay?0:minutes(e.time)),r=l+(e.allDay?1440:+e.duration);
    slots=cut(slots,l-p.prep,r+p.buffer);
    if(l>=1440||r<=0)continue;
    for(const o of busy)if(o.l<r&&o.r>l)conflicts.push([o.id,e.id]);
    busy.push({id:e.id,title:e.title,l:Math.max(0,l),r:Math.min(1440,r),taskId:e.taskId,source:e.source})
   }
  }
  const free=size(slots),meetings=busy.filter(x=>!x.taskId).length;
  return {day,busy,conflicts,slots,capacity,meetings,used:capacity-free,budget:Math.max(0,free-Math.ceil(capacity*p.reserve/100))}
 }
 function availability(n,a){
  if(n==='calendar_get_working_hours')return {...config(),zone:cal().zone};
  const dates=bounds(n,a);
  if(n==='calendar_get_workdays')return page(dates.filter(working),a);
  const ids=(a.participants||[]).map(k=>resolve(people,k).id).filter(id=>id!==people[0].id);
  const given=(a.available||[]).map(v=>v.split(' ')),unknown=ids.filter(id=>!given.some(x=>x[0]===id));
  if(unknown.length)return {unknown,items:[]};
  const rows=dates.flatMap(day=>{
   const {busy,slots,conflicts,...info}=loadDay(day);
   if(n==='calendar_get_workload')return [info];
   if(n==='calendar_get_busy_slots')return busy.map(x=>({...x,day,start:clock(x.l),end:clock(x.r)}));
   if(n==='calendar_check_conflicts')return [{day,conflicts,overlap:a.time?busy.filter(x=>x.l<minutes(a.time)+(a.duration||60)&&x.r>minutes(a.time)):[]}];
   let windows=slots;
   for(const id of ids)windows=windows.flatMap(([l,r])=>given.filter(x=>x[0]===id&&x[1]===day).map(x=>[Math.max(l,minutes(x[2])),Math.min(r,minutes(x[3]))]).filter(([x,y])=>y>x));
   return windows.filter(([x,y])=>y-x>=(a.duration||1)).map(([x,y])=>({day,start:clock(x),end:clock(y),minutes:y-x}))
  });return page(rows,a)
 }
 // Сначала учитываем уже выделенное время. Заблокированные задачи остаются в отчёте.
 function plan(n,a,ctx){
  if(['planner_resolve_conflicts','planner_optimize_schedule'].includes(n))return rearrange(n,a,ctx);
  if(n==='planner_reschedule')a.ids=cal().entries().filter(e=>e.taskId&&(!a.ids||a.ids.includes(e.taskId))&&cal().instant(e.day,e.time,e.zone)<Date.now()).map(e=>e.taskId);
  const dates=bounds(n,a).filter(d=>d>=date()&&working(d)),p=config(),steps=[],warnings=[],reserved=[];
  const ids=a.ids||(a.id?[a.id]:null);
  const candidates=live().filter(t=>t.state<5&&(ids?ids.includes(t.id):t.assignee===people[0].id))
   .sort((x,y)=>(x.due||'9999').localeCompare(y.due||'9999')||y.priority-x.priority||effort(y)-effort(x));
  const today=new Date(),earliest=today.getHours()*60+today.getMinutes()+1;
  for(const t of candidates.slice(0,100)){
   if(pendingDeps(t).length){warnings.push(t.name+' · есть зависимости');continue}
   let left=effort(t)-cal().entries().filter(e=>e.taskId===t.id&&cal().instant(e.day,e.time,e.zone)>=Date.now()).reduce((s,e)=>s+(+e.duration),0);
   const min=t.work?.minimum||p.minimum;
   const choices=dates.filter(d=>(!t.due||d<=t.due)&&(!t.work?.start||d>=t.work.start));
   if(n==='planner_balance_workload'){const score=new Map(choices.map(d=>[d,loadDay(d,reserved).budget]));choices.sort((a,b)=>score.get(b)-score.get(a))}
   for(const day of choices){
    if(left<=0||steps.length>=100)break;
    const info=loadDay(day,reserved);
    let room=info.budget;
    const windows=info.slots.map(([l,r])=>[Math.max(l,day===date()?earliest:0),r]);
    if(p.morning&&t.priority===0)windows.sort(([l],[r])=>Number(l<720)-Number(r<720));
    for(const [l,r] of windows){
     if(left<=0||steps.length>=100)break;
     let duration=Math.min(left,r-l,room);
     if(duration<left&&left-duration<min)duration=left-min;
     if(duration<=0||duration<left&&(!t.work?.split||duration<min))continue;
     const v={taskId:t.id,title:t.name,day,time:clock(l),duration,cat:t.cat,alarm:0};
     steps.push({...eventStep(n,v,ctx),planned:true,extra:[{id:t.id,name:'Срок · '+(t.due||'нет'),revision:t.revision}]});
     reserved.push(v);left-=duration;room-=duration
    }
   }
   if(left>0)warnings.push(t.name+' · не размещено '+left+' мин')
  }
  if(candidates.length>100)warnings.push('Рассмотрены первые 100 задач');
  return {steps,warnings}
 }
 function checkSlot(e,ignore){
  const l=minutes(e.time),info=loadDay(e.day,[],ignore);
  check(cal().instant(e.day,e.time,e.zone)>Date.now()&&info.budget>=e.duration&&info.slots.some(([x,y])=>x<=l&&l+e.duration<=y),'Окно занято или исчерпан лимит');
  if(e.taskId){const t=task(e.taskId);check(t.state<5&&(!t.due||e.day<=t.due)&&(!t.work?.start||t.work.start<=e.day)&&!pendingDeps(t).length,'Проверьте сроки и зависимости')}
 }
 function preview(card,steps){
  if(!steps.some(s=>s.planned))return;
  const btn=document.createElement('button');btn.textContent='Показать в календаре';btn.type='button';
  card.querySelector('.aiButtons').prepend(btn);
  btn.onclick=()=>{
   const blocks=[...card.querySelectorAll('.aiStep')].flatMap((el,i)=>steps[i].planned&&el.querySelector('input').checked?[{...steps[i].a,...Object.fromEntries([...el.querySelectorAll('[data-param]')].map(t=>[t.dataset.param,t.value]))}]:[]);
   const dialog=document.createElement('dialog');
   dialog.innerHTML='<h2>Предпросмотр календаря</h2>'+[...new Set(blocks.map(x=>x.day))].filter(validDay).sort().map(d=>'<h3>'+d+'</h3>'+[...cal().expand(d),...blocks.filter(x=>x.day===d)].sort((a,b)=>a.time.localeCompare(b.time)).map(x=>'<p '+(blocks.includes(x)?'style="background:#549ddd38;padding:8px"':'')+'>'+esc(x.time||'Весь день')+' · '+esc(x.title||eventBy(x.id).title)+' · '+esc(x.duration)+' мин</p>').join('')).join('')+'<button>Изменить план</button>';
   document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.querySelector('button').onclick=()=>dialog.close();dialog.showModal()
  }
 }
 function risks(n,a){
  const dates=bounds(n,a),end=dates.at(-1),loads=dates.filter(d=>d>=date()).map(d=>loadDay(d));
  let required=0;
  return live().filter(t=>t.state<5&&(a.ids?a.ids.includes(t.id):t.assignee===people[0].id)&&(!t.due||t.due<=end)).sort((x,y)=>(x.due||'9999').localeCompare(y.due||'9999')).flatMap(t=>{
   const available=loads.filter(x=>!t.due||x.day<=t.due);
   const blocks=available.flatMap(x=>x.busy).filter(b=>b.taskId===t.id).reduce((s,b)=>s+b.r-b.l,0);
   required+=Math.max(0,effort(t)-blocks);
   const shortage=Math.max(0,required-available.reduce((s,x)=>s+x.budget,0)),blocked=pendingDeps(t);
   return n==='planner_check_deadlines'||blocked.length||shortage||!t.due||t.due<date()||!t.work?.estimate?[{...summary(t),blocked,shortage,estimated:!!t.work?.estimate,blocks}]:[]
  })
 }
 // Исходное окно сохраняется занятым до подтверждения, поэтому отказ от переноса безопасен для остальных шагов.
 function rearrange(n,a,ctx){
  const dates=bounds(n,a).filter(d=>d>=date()),seen=new Set(),steps=[],warnings=[],extra=[];
  const conflicts=n==='planner_resolve_conflicts';
  for(const d of dates){
   const info=loadDay(d);
   const ids=conflicts?info.conflicts.map(([i,j])=>eventBy(j).repeat==='none'?j:i):info.budget===0||info.meetings>config().limit?info.busy.filter(x=>x.taskId).map(x=>x.id):[];
   for(const id of ids){
    if(seen.has(id))continue;seen.add(id);
    const e=eventBy(id),t=live().find(x=>x.id===e.taskId);
    if(e.repeat!=='none'||e.allDay||e.zone!==cal().zone||e.taskId&&(!t||t.state>=5)){warnings.push(e.title+' · требуется ручной перенос');continue}
    const options=dates.filter(day=>day>=d&&(!t?.due||day<=t.due)).map(day=>loadDay(day,extra)).sort((x,y)=>y.budget-x.budget);
    const best=options.find(x=>x.budget>=e.duration&&(t||x.meetings<config().limit)&&x.slots.some(([l,r])=>r-l>=e.duration&&cal().instant(x.day,clock(l),e.zone)>Date.now()));
    if(!best){warnings.push(e.title+' · нет окна');continue}
    const l=best.slots.find(([l,r])=>r-l>=e.duration&&cal().instant(best.day,clock(l),e.zone)>Date.now())[0];
    const v={id,day:best.day,time:clock(l),duration:+e.duration};
    steps.push({...eventStep(n,v,ctx),planned:true});extra.push({...v,title:e.title,taskId:e.taskId})
   }
  }
  return {steps,warnings}
 }
 function meetingRead(n,a){
  const e=eventBy(a.id),who=e.participants||[];
  if(n==='meeting_extract_tasks')return (a.text||e.text).split(/\n+/).map(x=>x.trim()).filter(x=>/^[-*•\d]|сделать|поручи|подготов|срок|ответствен|надо|нужно/i.test(x)).slice(0,100);
  if(n==='meeting_get_previous')return days(shift(e.day,-365),shift(e.day,-1)).reverse().flatMap(d=>cal().expand(d)).filter(x=>clean(x.title)===clean(e.title)||x.participants?.some(id=>who.includes(id)&&id!==people[0].id)).slice(0,20).map(eventSummary);
  const related=links(e.id).map(x=>({kind:x.kind,id:x.id,title:x.title}));
  const candidates=live().filter(t=>t.work?.meeting===e.id||clean(t.name).includes(clean(e.title))).slice(0,30).map(summary);
  return {event:eventSummary(e),agenda:e.text,participants:who.map(personName),related,candidates}
 }
 function meetingSteps(n,a,ctx){
  const e=eventBy(a.id),origin={meeting:e.id,snapshot:stampOf(e)};
  if(n==='meeting_create_agenda')return [eventStep(n,{id:e.id,text:e.text+'\nПовестка\n'+a.text},ctx)];
  if(n==='meeting_schedule_followup')return [{...eventStep(n,{title:a.title||e.title,day:a.day,time:a.time,duration:a.duration||+e.duration,participants:e.participants||[],cat:e.cat,zone:e.zone},ctx),...origin}];
  if(n==='meeting_create_tasks')return a.records.map(v=>{
   check(v.name&&Object.keys(v).every(k=>['name','description','due','priority','assignee'].includes(k)));
   return {...taskStep('task_create',v,ctx),...origin}
  });
  const base={...origin,label:e.title,category:e.cat,tool:n};
  if(n==='meeting_create_minutes')return [{...base,note:true,a:{title:a.title||'Протокол · '+e.title,text:a.text}}];
  const to=(e.participants||[]).filter(id=>id!==people[0].id).map(id=>people.find(p=>p.id===id)?.routes?.email).filter(Boolean).join(', ');
  check(to&&ctx.box,'Выберите почтовый ящик и проверьте email участников');
  return [{...base,draft:true,a:{to,box:ctx.box,title:(n==='meeting_prepare_summary'?'Итоги · ':'Приглашение · ')+e.title,text:a.text}}]
 }
 async function saveNote(s){
  const item=await invoke('write_note',{edit:{id:null,revision:0,cat:s.category,title:s.a.title,body:s.a.text.split('\n').map(line=>({tag:'p',children:[line]})),trash:false}});
  notes.accept(item);return item
 }
 // Имена результатов действуют только внутри одного подтверждения. Ссылки назад исключают циклы.
 function composite(a,ctx){
  const steps=[],warnings=[],known=new Set();
  for(const item of a.actions){
   const {tool,args,ref}=item,depends=item.depends||[];
   check(Array.isArray(depends));
   const refs=['id','target','parent','type','cat','owner'].map(k=>args[k]).filter(x=>typeof x==='string'&&x.startsWith('$')).map(x=>x.slice(1));
   const needs=[...new Set([...depends,...refs])];check(needs.every(x=>known.has(x)),'Укажите предыдущий шаг');
   const group=item.mail?{steps:[{tool,a:args,category:ctx.category,mail:true,fixed:true,label:args.subject||args.account}]}:tool.startsWith('planner_')?plan(tool,args,ctx):{steps:stepsFor(tool,args,ctx)};
   if(ref){check(typeof ref==='string'&&/^[\p{L}\d_-]{1,48}$/u.test(ref)&&!known.has(ref)&&group.steps.length===1,'Нужен уникальный ref одиночного действия');known.add(ref)}
   warnings.push(...(group.warnings||[]));
   for(const s of group.steps)steps.push({...s,permission:tool,ref,needs});
   check(steps.length<=100,'Разделите план на части до 100 шагов')
  }
  return {steps,warnings}
 }
 function settings(body,save){
  const p=config(),labels={start:'Начало работы',end:'Конец работы',lunch:'Начало обеда',resume:'Конец обеда',reserve:'Резерв, %',prep:'Подготовка, мин',buffer:'Перерыв, мин',minimum:'Минимальный блок, мин',limit:'Встреч в день',off:'Выходные даты',on:'Рабочие даты'};
  body.innerHTML='<form><h2>Интеллектуальное планирование</h2><p>Местное время · '+esc(cal().zone)+'. Переносы требуют подтверждения.</p>'+
   ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'].map((v,i)=>'<label class="personCheck"><input name="week" type="checkbox" value="'+i+'" '+(p.week.includes(i)?'checked':'')+'>'+v+'</label>').join('')+
   Object.entries(labels).map(([k,label])=>'<label>'+label+'<input name="'+k+'" value="'+esc(p[k])+'" '+(Array.isArray(p[k])?'placeholder="ГГГГ-ММ-ДД через запятую"':typeof p[k]==='number'?'type="number" min="0" max="'+(k==='reserve'?100:1440)+'" required':'type="time" required')+'></label>').join('')+
   '<label class="personCheck"><input name="morning" type="checkbox" '+(p.morning?'checked':'')+'>Оставлять утро для приоритетных задач</label><button class="primary">Сохранить</button></form>';
  const form=body.querySelector('form');
  form.onsubmit=async ev=>{
   ev.preventDefault();
   try{
    const f=new FormData(form),next={week:f.getAll('week').map(Number),morning:f.has('morning')};
    for(const k in labels)next[k]=Array.isArray(p[k])?f.get(k).split(/[,\s]+/).filter(Boolean):typeof p[k]==='number'?Number(f.get(k)):f.get(k);
    check(next.week.length&&next.start<=next.lunch&&next.lunch<=next.resume&&next.resume<=next.end&&next.start<next.end&&next.minimum>0&&[...next.off,...next.on].every(validDay),'Проверьте даты, часы и рабочие дни');
    const before=desk.prefs.planning;desk.prefs.planning=next;
    try{await save()}catch(err){desk.prefs.planning=before;throw err}status('График сохранён')
   }catch(err){status(String(err),true)}
  }
 }
 // Только из --self-test. Проверяем те же пути подготовки и применения, что использует чат.
 async function test(){
  const t=live().find(x=>!x.shared&&x.description==='Проверка'),ctx={category:cats[0].id,scope:[]};
  check(t,'Нет тестовой задачи');
  // Проверяем тот же план и выборочное подтверждение, что в пользовательском диалоге.
  const key=uid(),name='Карточка '+key,email=key+'@example.invalid';
  const actions=[{tool:'contact_create',args:{name,email}},{tool:'deal_create',args:{name,stage:'Проверка',due:date()}},{tool:'settings_calendar',args:{first:3,last:14}}];
  const batch=await prepare('pim_plan',{actions},ctx),before=preferences('settings_view');
  check(!people.some(p=>p.name===name)&&!tasks.some(x=>x.name===name),'Запись без подтверждения');
  const log=await execute(batch.steps,new Set([0,1]),false,[]);
  const id=contactRead('contact_search',{query:email}).items[0]?.id,deal=boardRead('deal_search',{query:key}).items[0];
  check(id&&deal?.stage==='Проверка'&&stampOf(before)===stampOf(preferences('settings_view')),log);
  const stale=profileStep('contact_update',{id,name:name+'!'});
  const changes=[...stepsFor('contact_add_address',{id,channel:'phone',address:'+7'+Date.now()},ctx),...stepsFor('deal_move_many',{ids:[deal.id],stage:'Переговоры'},ctx)];
  const result=await execute(changes,new Set(),true,[]);
  check(personById(id).routes.email===email&&personById(id).routes.phone&&task(deal.id).crmStage==='Переговоры',result);
  check((await execute([stale],new Set(),true,[])).includes('Контакт изменился'),'Устаревший контакт');
  check(!('signature' in before)&&dataAI.read('library_inventory',{}).items.length<=15,'Границы данных');
  let denied=false;
  try{profileStep('settings_set_planning',{values:{channels:[]}})}catch{denied=true}
  check(denied,'Лишние параметры графика');
  await applyProfile(profileStep('settings_calendar',{first:3,last:14}));
  check(desk.prefs.first===3,'Сохранение часов');
  await applyProfile(profileStep('settings_calendar',{first:before.first,last:before.last}));
  const root=document.createElement('div');panel(root,t);check(root.querySelector('[data-do=sub]'),'Вкладка плана');
  settings(root,async()=>{});check(root.querySelectorAll('[name=week]').length===7,'График');
  const saved=cal().raw(),day=weekStart(date(14)),old=desk.prefs.planning;
  try{
   desk.prefs.planning=undefined;
   const s=eventStep('calendar_create_series',{title:'Серия',day,repeat:'week',time:'10:00'},ctx);
   const [e]=eventChange(s,null);cal().replaceEvents([e]);
   check((await read('calendar_agenda',{since:day,until:day},ctx)).items.some(x=>x.id===e.id),'Лента событий');
   const source=shift(day,7);
   const one=eventStep('calendar_update_occurrence',{id:e.id,source,time:'11:00'},ctx);
   cal().replaceEvents(eventChange(one,e));
   check(cal().expand(source).length===1&&cal().expand(source)[0].time==='11:00'&&cal().expand(day)[0].time==='10:00','Исключение серии');
   check(loadDay(day).used===70&&loadDay(day).slots.length===3,'Занятость');
   const args={id:t.id,day};
   const p=plan('planner_plan_day',{...args,day:date(1)},ctx);
   check(p.steps.length||p.warnings.length,'Результат плана');
   const group=composite({actions:[{tool:'task_create',args:{name:'Не создавать'},ref:'t'},{tool:'task_create_subtask',args:{id:'$t',name:'Не создавать'}},{tool:'calendar_create',args:{title:'Тест',day}}]},ctx);
   const count=tasks.length;cal().replaceEvents(saved);
   const result=await execute(group.steps,new Set([1,2]),false,[]);
   check(result.includes('зависимости')&&tasks.length===count&&cal().raw().length===saved.length+1,result);
   await applyEvent(eventStep('calendar_undo',{},ctx),new Map());
   check(cal().raw().length===saved.length,'Откат');
   const step=taskStep('task_checklist_add',{id:t.id,items:['Проверка пункта']},ctx);
   const r=await execute([step],new Set(),true,[]);
   check(t.work?.checklist?.length===1,r);
   await applyTask(taskStep('task_undo',{},ctx));check(!t.work?.checklist?.length,'Откат чек-листа')
  }finally{desk.prefs.planning=old;cal().replaceEvents(saved)}
 }
 async function prepare(n,a,ctx){if(n==="pim_plan"||n==="message_plan")return dataAI.imports(composite(a,ctx));if(n.startsWith('import_'))return dataAI.imports({steps:stepsFor(n,a,ctx)});if(n.startsWith("planner_"))return plan(n,a,ctx);return {steps:stepsFor(n,a,ctx)}}
 window.__TAURI__.event.listen('pim-work',async({payload:p})=>{
  let result;
  try{result=await (p.reading?read:prepare)(p.name,p.args,p)}
  catch(e){result={error:String(e)}}
  await window.__TAURI__.core.invoke('ai_work_result',{id:p.id,result})
 });
 return {stepsFor,read,prepare,viewStep,execute,panel,preview,settings,test}
})();
