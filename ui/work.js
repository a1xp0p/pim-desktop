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
 async function prepare(n,a,ctx){fail('Неизвестная операция')}
 window.__TAURI__.event.listen('pim-work',async({payload:p})=>{
  let result;
  try{result=await (p.reading?read:prepare)(p.name,p.args,p)}
  catch(e){result={error:String(e)}}
  await window.__TAURI__.core.invoke('ai_work_result',{id:p.id,result})
 });
 return {read,prepare}
})();
