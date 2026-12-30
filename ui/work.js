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
 const full=t=>({...summary(t),description:t.description,result:t.result,wait:t.wait,created:t.created,closed:t.closed,attachments:t.attachments,work:t.work,participants:t.notify?.map(personName)});
 const links=id=>{const ids=objects.related(id);return objects.catalog().filter(x=>ids.has(x.id))};
 const count=(arr,key)=>{const out=Object.create(null);for(const r of arr){const k=key(r);out[k]=(out[k]||0)+1}return out};
 function filterTasks(a){
  const filters=['assignee','requester','cat'].filter(k=>a[k]).map(k=>[k,resolve(k==='cat'?cats:people,a[k]).id]);
  return tasks.filter(t=>!!t.trash===!!a.trash&&filters.every(([k,v])=>t[k]===v)&&['state','priority','star'].every(k=>a[k]==null||a[k]===t[k])&&
   (!a.since||t.due>=a.since)&&(!a.until||t.due&&t.due<=a.until)&&(!a.query||clean([t.number,t.name,t.description,t.result,t.wait,personName(t.assignee),personName(t.requester),catName(t.cat),...(t.work?.checklist||[]).map(x=>x.text),...t.attachments.map(x=>x.name)].join(' ')).includes(clean(a.query))))
 }
 function readTasks(n,a){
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
 async function read(n,a,ctx){
  return readTasks(n,a)
 }
 const workFields=['name','description','due','priority','state','cat','assignee','requester','result','wait','star','notify','methods'];
 const fieldNames={name:'Название',title:'Заголовок',description:'Описание',due:'Срок',priority:'Приоритет',state:'Статус',cat:'Категория',assignee:'Исполнитель',requester:'Постановщик',result:'Результат',wait:'Ожидание',star:'Избранное',text:'Текст',day:'Дата',time:'Начало',duration:'Минут',source:'Повтор',minutes:'Минут',estimate:'План, мин',progress:'Готовность, %',remaining:'Осталось, мин',minimum:'Минимум, мин',parent:'Родитель',target:'Связь',start:'Начало',until:'До',location:'Место',url:'Ссылка',alarm:'Напомнить за, мин',repeat:'Повтор',zone:'Часовой пояс',participants:'Участники',share:'Передать через сервер',split:'Делить на части',days:'Дней',items:'Пункты',index:'Номер',done:'Готово',comment:'Комментарий',reason:'Причина',notify:'Оповещения'};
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
  if(x.shared)fail('Используйте команды совместной работы');
  const saved=await invoke('write_task',{id:t?.id||null,revision:t?.revision||0,fields:x});
  if(t)Object.assign(t,saved);else tasks.push(saved);
  if(remember&&!x.shared){undo.push({id:saved.id,revision:saved.revision,before,op});if(undo.length>30)undo.shift()}
  return saved
 }
 function taskStep(n,a,ctx){
  const t=a.id&&!a.id.startsWith('$')?task(a.id,n==='task_restore'):null;
  const extra=a.ids?.map(id=>task(id)).map(x=>({id:x.id,revision:x.revision,name:x.name}));
  return {tool:n,a,category:ctx.category,revision:t?.revision,label:t?.name||a.name||a.title||'',shared:!!t?.shared,extra}
 }
 function taskSteps(n,a,ctx){
  if(n==='task_create_many')return a.records.map(v=>{check(v.name&&Object.keys(v).every(k=>workFields.includes(k)));return taskStep('task_create',v,ctx)});
  if(n==='task_update_many'){const {ids,...fields}=a;return [...new Set(ids)].map(id=>taskStep('task_update',{...fields,id},ctx))}
  if(n==='task_split')return a.names.map(name=>taskStep(n,{id:a.id,name},ctx));
  return [taskStep(n,a,ctx)]
 }
 async function applyTask(s){
  const {tool:n,a,category}=s;
  let t=a.id?task(a.id,n==='task_restore'):null;
  let x=t?copy(t):{...newFields(''),cat:category};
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
 function working(d){return ![0,6].includes(new Date(d).getUTCDay())}
 function viewStep(s,i,title){
  const rows=Object.entries(s.a).filter(([k])=>!['id','ids'].includes(k)).map(([k,v])=>{
   const label=fieldNames[k]||k;
   const editable=['name','title','description','text','result','due','time','day','duration','location','minutes','comment'].includes(k)&&!s.fixed;
   return editable?'<label>'+label+'<textarea rows="'+(String(v).length>70?3:1)+'" data-param="'+esc(k)+'">'+esc(v)+'</textarea></label>':'<div>'+esc(label)+' · '+esc(readable(v))+'</div>'
  }).join('');
  return '<div class="aiStep"><label class="aiCheck"><input type="checkbox" checked value="'+i+'"><strong>'+(i+1)+'. '+esc(s.label||title)+'</strong></label><p>'+esc(title)+'</p>'+(s.shared?'<p class="late">Общая задача · общие поля попадут в очередь сервера.</p>':'')+(s.extra?'<p>'+esc(s.extra.map(v=>v.name).join(', '))+'</p>':'')+rows+'</div>'
 }
 async function execute(steps,selected,all,edits){
  const report=[],versions=new Map();
  for(const [i,s] of steps.entries()){
   if(!all&&!selected.has(i)){report.push((i+1)+' · пропущено');continue}
   try{
    const a=s.a;
    for(const [k,v] of Object.entries(edits[i]||{}))if(Object.hasOwn(a,k)&&!s.fixed)a[k]=typeof a[k]==='number'?Number(v):v;
    for(const v of [...(s.extra||[]),...(s.revision?[{id:a.id,revision:s.revision}]:[])])check(task(v.id,true).revision===(versions.get(v.id)??v.revision),'Задача изменилась');
    const saved=await applyTask(s);if(saved?.revision)versions.set(saved.id,saved.revision);
    report.push((i+1)+' · '+s.tool+' · выполнено'+(saved?.id?' · '+saved.id:''))
   }catch(e){report.push((i+1)+' · '+String(e))}
  }
  list();if(selectedTaskVisible())card();return report.join('\n')
 }
 function selectedTaskVisible(){return !!selected&&!$('tasksView').hidden}
 async function prepare(n,a,ctx){return {steps:taskSteps(n,a,ctx)}}
 window.__TAURI__.event.listen('pim-work',async({payload:p})=>{
  let result;
  try{result=await (p.reading?read:prepare)(p.name,p.args,p)}
  catch(e){result={error:String(e)}}
  await window.__TAURI__.core.invoke('ai_work_result',{id:p.id,result})
 });
 return {read,prepare,viewStep,execute}
})();
