'use strict';
// Каталог использует штатные хранилища PIM. В библиотеке лежат только дополнительные
// сведения. Подготовка шага не меняет профиль, запись выполняется после решения в чате.
const dataAI=(()=>{
 const owns=n=>/^(data|note|file|service|record|category|tag|link|import|export|report|knowledge|quality|journal)_/.test(n);
 const uid=()=>crypto.randomUUID(),now=()=>Math.floor(Date.now()/1000),clone=structuredClone;
 const check=(v,m='Проверьте параметры')=>{if(!v)throw Error(m);return v};
 const norm=x=>String(x??'').trim().toLowerCase().replaceAll('ё','е'),json=JSON.stringify;
 const plain=p=>(p||[]).map(x=>typeof x==='string'?x:x.image?'':plain(x.children)+(['br','li','p','div','tr','h2','h3'].includes(x.tag)?'\n':'')).join('');
 const kind=x=>x.custom?'record':x.service?'service':x.file?'file':'note';
 const all=()=>notes.entries(),find=id=>check(all().find(x=>x.id===id),'Нет объекта '+id);
 const cat=id=>check(cats.find(c=>c.id===id)||cats.find(c=>norm(c.name)===norm(id)),'Не найдена категория').id;
 const page=(rows,a)=>{const i=Math.max(0,a.offset||0);return {total:rows.length,items:rows.slice(i,i+40),next:rows.length>i+40?i+40:null}};
 const group=(rows,f)=>{const out=Object.create(null);for(const r of rows)(out[f(r)]??=[]).push(r);return out};
 const counts=(rows,f)=>Object.fromEntries(Object.entries(group(rows,f)).map(([k,v])=>[k,v.length]));
 const title=x=>({id:x.id,title:x.title,kind:kind(x),cat:x.cat,modified:x.modified,tags:db.tags[x.id]||[]});
 const related=id=>objects.catalog().filter(o=>objects.related(id).has(o.id));
 const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));
 // У сервиса нет доступа к accounts даже в снимках, журнале или поисковом индексе.
 const safe=x=>({...title(x),...pick(x,['created','trash','revision']),...(x.service?pick(x,[...Object.keys(services.fields),'owner','links']):x.file?pick(x,['hash','size','filename','missing','changed']):x.custom?{type:x.type,values:Object.fromEntries(records.typeOf(x.type).fields.map(f=>[f.label,x.values[f.id]]))}:{text:plain(x.body)})});
 const body=x=>[x.title,plain(x.body),x.service?Object.values(pick(x,Object.keys(services.fields))).join(' '):'',x.filename,...(db.tags[x.id]||[])].join(' ');
 const dayOf=t=>{const d=new Date(t*1000);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')};
 const words=s=>new Set(norm(s).match(/[\p{L}\d]{2,}/gu)||[]);
 const similarity=(a,b)=>2*[...a].filter(v=>b.has(v)).length/(a.size+b.size||1);
 const score=(rows,q)=>rows.map(x=>({...title(x),score:similarity(words(q),words(body(x)))})).filter(x=>x.score).sort((a,b)=>b.score-a.score);
 let db;
 async function init(){db={log:[],tags:{},labels:[],templates:[],reports:[],operations:[],...(await invoke('agenda_load',{area:'library'}))}}
 async function store(patch){const next={...db,...patch};await invoke('agenda_save',{area:'library',data:next});db=next}
 const missing=x=>x.file?x.missing:x.custom?records.typeOf(x.type).fields.some(f=>x.values[f.id]==null||x.values[f.id]===''):x.service?!x.owner||!x.purpose:!x.body.length;
 const duplicates=rows=>Object.values(group(rows,x=>x.file&&x.hash?'hash:'+x.hash:kind(x)+(x.type||'')+norm(x.title))).filter(g=>g.length>1).map(g=>g.map(title));
 function select(a,k=a.kind){
  const c=a.cat&&cat(a.cat);
  return all().filter(x=>!!x.trash===!!a.trash&&(!k||kind(x)===k)&&(!c||x.cat===c)&&(!a.ids||a.ids.includes(x.id))&&(!a.query||norm(body(x)).includes(norm(a.query)))&&
   (!a.since||dayOf(x.modified)>=a.since)&&(!a.until||dayOf(x.modified)<=a.until)&&(!a.tags||a.tags.every(t=>db.tags[x.id]?.includes(t)))&&Object.entries(a.filter||{}).every(([f,v])=>{const o=safe(x);return json(o.values?.[f]??o[f])===json(v)}))
 }
 const handlers={},writers={},expanders={};
 function read(n,a,ctx){
  if(handlers[n])return handlers[n](a,ctx,n);
  const rows=select(a);
  switch(n){
   case 'data_list_categories':return cats;
   case 'data_list_types':return ['note','file','service',...records.schemas()];
   case 'data_read':return safe(find(a.id));
   case 'data_read_many':check(a.ids.length<=30);return a.ids.map(id=>safe(find(id)));
   case 'data_get_related':return related(a.id);
   case 'data_get_history':return db.log.filter(x=>x.id===a.id);
   case 'data_get_recent':return page(rows.sort((x,y)=>y.modified-x.modified).map(title),a);
   case 'data_find_duplicates':return page(duplicates(rows),a);
   case 'data_find_incomplete':return page(rows.filter(missing).map(title),a);
   case 'data_find_similar':return page(score(rows.filter(x=>x.id!==a.id),body(find(a.id))),a);
   case 'data_get_statistics':return {total:rows.length,types:counts(rows,kind),categories:counts(rows,x=>catName(x.cat))};
   case 'data_search':case 'data_search_advanced':return page(rows.map(title),a);
   default:throw Error('Неизвестный запрос '+n)
  }
 }
 const snapshot=x=>json(safe(x));
 const lookup=id=>all().find(x=>x.id===id);
 function steps(n,a,ctx){
  if(expanders[n])return expanders[n](a,ctx,n);
  const x=a.id&&lookup(a.id);
  return [{tool:n,a,data:true,category:ctx.category,label:x?.title||a.title||a.name||n,before:x?snapshot(x):null}]
 }
 function review(s){return s.before?'<details><summary>До изменения</summary><pre class="letterText">'+esc(s.before.slice(0,4000))+'</pre></details>':''}
 async function apply(s,versions){
  check(await notes.finish(),'Сохраните открытую карточку');
  const {a,tool:n}=s,x=lookup(a.id);
  if(s.before)check(x&&snapshot(x)===(versions.get('data:'+x.id)??s.before),'Объект изменился');
  if(n==='data_open'){await objects.jump(a.id);return}
  check(writers[n],'Неизвестное изменение '+n);
  const saved=await writers[n](a,x,s.category,n);
  const id=saved?.id||a.id;
  if(id&&lookup(id))versions.set('data:'+id,snapshot(lookup(id)));
  try{await store({log:[{tool:n,at:now(),id,title:s.label},...db.log].slice(0,1000)})}catch(err){throw Error('Шаг выполнен, не записан журнал · '+err)}
  return saved
 }
 // Расширения каталога
 return {owns,init,steps,review,read,apply}
})();
