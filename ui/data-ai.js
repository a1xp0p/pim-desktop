'use strict';
// Каталог использует штатные хранилища PIM. В библиотеке лежат только дополнительные
// сведения. Подготовка шага не меняет профиль, запись выполняется после решения в чате.
const dataAI=(()=>{
 const owns=n=>/^(data|library|note|file|service|record|category|tag|link|import|export|report|knowledge|quality|journal)_/.test(n);
 const uid=()=>crypto.randomUUID(),now=()=>Math.floor(Date.now()/1000),clone=structuredClone;
 const check=(v,m='Проверьте параметры')=>{if(!v)throw Error(m);return v};
 const norm=x=>String(x??'').trim().toLowerCase().replaceAll('ё','е'),json=JSON.stringify;
 const plain=p=>(p||[]).map(x=>typeof x==='string'?x:x.image?'':plain(x.children)+(['br','li','p','div','tr','h2','h3'].includes(x.tag)?'\n':'')).join('');
 const kind=x=>x.custom?'record':x.service?'service':x.file?'file':'note';
 const all=()=>notes.entries(),find=id=>check(all().find(x=>x.id===id),'Нет объекта '+id);
 const cat=id=>check(cats.find(c=>c.id===id)||cats.find(c=>norm(c.name)===norm(id)),'Не найдена категория').id;
 const page=(rows,a,size=40)=>{const i=Math.max(0,a.offset||0);return {total:rows.length,items:rows.slice(i,i+size),next:rows.length>i+size?i+size:null}};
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
 async function init(){$('libraryJournal').onclick=journalUI;$('libraryQuality').onclick=qualityUI;$('librarySearch').onclick=searchUI;$('libraryReports').onclick=reportUI;db={log:[],tags:{},labels:[],templates:[],reports:[],operations:[],...(await invoke('agenda_load',{area:'library'}))}}
 async function store(patch){const next={...db,...patch};await invoke('agenda_save',{area:'library',data:next});db=next}
 const missing=x=>x.file?x.missing:x.custom?records.typeOf(x.type).fields.some(f=>x.values[f.id]==null||x.values[f.id]===''):x.service?!x.owner||!x.purpose:!x.body.length;
 const duplicates=rows=>Object.values(group(rows,x=>x.file&&x.hash?'hash:'+x.hash:kind(x)+(x.type||'')+norm(x.title))).filter(g=>g.length>1).map(g=>g.map(title));
 function select(a,k=a.kind){
  const c=a.cat&&cat(a.cat);
  return all().filter(x=>!!x.trash===!!a.trash&&(!k||kind(x)===k)&&(!c||x.cat===c)&&(!a.ids||a.ids.includes(x.id))&&(!a.query||norm(body(x)).includes(norm(a.query)))&&
   (!a.since||dayOf(x.modified)>=a.since)&&(!a.until||dayOf(x.modified)<=a.until)&&(!a.tags||a.tags.every(t=>db.tags[x.id]?.includes(t)))&&Object.entries(a.filter||{}).every(([f,v])=>{const o=safe(x);return json(o.values?.[f]??o[f])===json(v)}))
 }
 const handlers={},writers={},expanders={};
 // Обзор не включает содержимое карточек, пути к файлам и учётные записи сервисов.
 register(handlers,'library_search library_inventory library_unlinked library_duplicate_titles',(a,ctx,n)=>{
  const category=a.cat&&cat(a.cat);
  const rows=all().filter(x=>!x.trash&&(!category||x.cat===category)&&(!a.kind||kind(x)===a.kind))
   .map(x=>({id:x.id,title:x.title||x.filename||'',kind:kind(x),cat:catName(x.cat)}))
   .filter(x=>!a.query||norm(x.title).includes(norm(a.query)));
  if(n==='library_inventory')return page(Object.entries(group(rows,x=>x.cat)).map(([cat,v])=>({cat,types:counts(v,x=>x.kind)})),a,15);
  if(n==='library_duplicate_titles'){
   const same=Object.values(group(rows,x=>x.kind+':'+norm(x.title))).filter(v=>v.length>1);
   return page(same.flatMap(v=>v.map(x=>({...x,group:v[0].id}))),a,10)
  }
  if(n==='library_unlinked'){
   const linked=new Set(objects.edges().filter(e=>!e.removed).flatMap(e=>[e.a,e.b]));
   return page(rows.filter(x=>!linked.has(x.id)),a,10)
  }
  return page(rows,a,10)
 });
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
  if(n.startsWith('link_'))return [{tool:n,a,data:true,category:ctx.category,label:[a.id,a.target].filter(Boolean).map(id=>id.startsWith('$')?id:obj(id).title).join(' → ')}];
  const affected=a.ids?.map(lookup).filter(Boolean).map(v=>({id:v.id,title:v.title,before:snapshot(v)}));
  const structure=a.type&&!a.type.startsWith('$')?json(schema(a.type)):null;
  return [{tool:n,a,data:true,affected,structure,category:ctx.category,label:x?.title||a.title||a.name||n,before:x?snapshot(x):null}]
 }
 function review(s){
  if(s.before&&s.tool.startsWith('note_')&&['note_update','note_append','note_replace','note_insert'].includes(s.tool)){
   const old=JSON.parse(s.before);
   try{
    const next=noteEdit(s.a,note(s.a.id),s.category,s.tool),delta=diff(old.text,plain(next.body));
    return '<details open><summary>Предлагаемые изменения</summary><del class="letterText">'+esc(delta.removed.join('\n'))+'</del><ins class="letterText">'+esc(delta.added.join('\n'))+'</ins></details>'
   }catch(e){return '<p>'+esc(String(e))+'</p>'}
  }
  if(s.affected?.length)return '<p>'+esc(s.affected.map(v=>v.title).join(', '))+'</p>';
  if(s.importRow)return mappingView(s);if(s.tool.startsWith('category_')&&s.a.id)return '<p>Общая категория · '+esc(catName(s.a.id))+' · '+esc(json(stats(s.a.id)))+' · меняется и папка на диске</p>';return s.before?'<details><summary>До изменения</summary><pre class="letterText">'+esc(s.before.slice(0,4000))+'</pre></details>':''}
 async function apply(s,versions){
  check(await notes.finish(),'Сохраните открытую карточку');
  const {a,tool:n}=s,x=lookup(a.id);
  if(s.structure)check(json(schema(a.type))===(versions.get('schema:'+schema(a.type).id)??s.structure),'Изменилась схема записи');
  for(const prev of s.affected||[])check(snapshot(find(prev.id))===(versions.get('data:'+prev.id)??prev.before),'Изменился исходный объект '+prev.title);
  if(s.before)check(x&&snapshot(x)===(versions.get('data:'+x.id)??s.before),'Объект изменился');
  if(s.importRow&&s.mapping&&json(s.mapping)!==json(s.importRow.mapping))Object.assign(a,mapped(schema(a.type),s.importRow.row,s.mapping));
  if(n==='data_open'){await objects.jump(a.id);return}
  check(writers[n],'Неизвестное изменение '+n);
  const before=x&&!x.service?clone(x):x?pick(x,['id','cat']):null;
  const saved=await writers[n](a,x,s.category,n);
  const id=saved?.id||a.id;
  if(id&&records.typeOf(id))versions.set('schema:'+id,json(records.typeOf(id)));
  if(id&&lookup(id))versions.set('data:'+id,snapshot(lookup(id)));
  const key=uid();keepUndo(key,n,id,before);
  try{await store({log:[{key,tool:n,at:now(),id,title:s.label},...db.log].slice(0,1000)})}catch(err){throw Error('Шаг выполнен, не записан журнал · '+err)}
  return saved
 }
 const block=(tag,...children)=>({tag,children}),paragraphs=text=>String(text??'').split('\n').map(l=>block('p',l));
 const requireKind=(x,k)=>{check(x&&kind(x)===k,'Ожидается '+k);return x};
 const note=id=>requireKind(find(id),'note');
 const diff=(a,b)=>{const left=a.split('\n'),right=b.split('\n');return {removed:left.filter((v,i)=>right[i]!==v),added:right.filter((v,i)=>left[i]!==v)}};
 const imageIds=p=>p.flatMap(x=>x.image?[x.image]:x.children?imageIds(x.children):[]);
 function register(map,names,f){for(const name of names.split(' '))map[name]=f}
 register(handlers,'note_read note_translate note_compare note_extract_tasks note_extract_facts note_summarize', (a,ctx,n)=>{
  const x=note(a.id),text=plain(x.body);
  if(n==='note_compare')return diff(text,plain(note(a.target).body));
  if(n==='note_read')return {...safe(x),blocks:x.body};
  if(n.includes('extract'))return text.split('\n').filter(l=>(n.endsWith('tasks')?/задач|нужно|подготов|поруч|сделать|срок|☐/i:/[:\d@]/).test(l));
  return {title:x.title,text,language:a.language}
 });
 const writeNote=async x=>{const saved=await invoke('write_note',{edit:x});notes.accept(saved);return saved};
 const fresh=(title,cat,text)=>({title,cat,revision:0,body:paragraphs(text),trash:false});
 function noteEdit(a,x,c,n){
  if(n==='note_create')return fresh(a.title,cat(a.cat||c),a.text);
  if(n==='note_merge')return {...fresh(a.title,cat(a.cat||c),''),body:a.ids.flatMap(id=>[block('h2',note(id).title),...note(id).body])};
  const item=clone(requireKind(x,'note')),p=item.body,i=a.index-1;
  if(a.cat)item.cat=cat(a.cat);
  if(a.title&&n!=='note_split')item.title=a.title;
  if(n==='note_copy'){delete item.id;item.revision=0;item.trash=false}
  if(n==='note_update')item.body=[...paragraphs(a.text),...imageIds(p).map(image=>({image}))];
  if(n==='note_append')p.push(...paragraphs(a.text));
  if(a.index!=null)check(i>=0&&i<p.length+(n==='note_insert'?1:0),'Проверьте номер блока');
  if(n==='note_insert')p.splice(i,0,...paragraphs(a.text));
  if(n==='note_replace'){
   const replace=parts=>parts.map(v=>typeof v==='string'?v.replaceAll(a.query,()=>a.text||''):v.children?{...v,children:replace(v.children)}:v);
   item.body=replace(p);check(json(item.body)!==json(p),'Фрагмент не найден')
  }
  if(n==='note_format'){
   check(['h2','h3','p','pre','blockquote','ul','ol'].includes(a.format));
   const parts=p[i].children||[p[i]];p[i]=['ul','ol'].includes(a.format)?block(a.format,block('li',...parts)):block(a.format,...parts)
  }
  if(['note_trash','note_restore'].includes(n))item.trash=n==='note_trash';
  return item
 }
 expanders.note_create_many=(a,c)=>a.records.flatMap(v=>{check(typeof v.title==='string'&&typeof v.text==='string');return steps('note_create',pick(v,['title','text','cat']),c)});
 register(writers,'note_create note_update note_append note_insert note_replace note_rename note_format note_move note_copy note_merge note_split note_add_image note_trash note_restore',async(a,x,c,n)=>{
  const item=noteEdit(a,x,c,n);
  if(n==='note_split'){
   check(a.index>1);const body=item.body.splice(a.index-1);
   const child=await writeNote({...fresh(a.title,x.cat,''),body});
   try{await writeNote(item)}catch(e){throw Error('Копия сохранена · '+child.id+' · '+e)}return child
  }
  if(n==='note_add_image'){
   const bytes=await invoke('preview_file',{id:requireKind(find(a.target),'file').id});
   const img=await createImageBitmap(new Blob([bytes])),canvas=document.createElement('canvas');
   canvas.width=img.width;canvas.height=img.height;canvas.getContext('2d').drawImage(img,0,0);img.close();
   const png=await new Promise(ok=>canvas.toBlob(ok));item.body.push({image:await invoke('store_image',new Uint8Array(await png.arrayBuffer()))})
  }
  return writeNote(item)
 });
 const versions=id=>invoke('note_versions',{id});
 const revision=async a=>check((await versions(a.id)).find(v=>v.revision===a.index),'Нет редакции');
 handlers.note_versions=async a=>(await versions(a.id)).map(x=>({...title(x),index:x.revision}));
 handlers.note_compare_versions=async a=>diff(plain((await revision(a)).body),plain(note(a.id).body));
 writers.note_restore_version=async a=>{const x=note(a.id),v=await revision(a);return writeNote({...x,title:v.title,body:v.body})};
 async function history(id){
  const list=(await versions(id)).reverse(),x=note(id);
  if(!list.length)return status('Нет предыдущих версий');
  const f=agenda.modal('История заметки','<select name="version">'+list.map(v=>'<option value="'+v.revision+'">№ '+v.revision+' · '+stamp(v.modified)+' · '+esc(v.title)+'</option>').join('')+'</select><div class="letterText"></div>',v=>{check(note(id).revision===x.revision,'Обновите карточку');return writers.note_restore_version({id,index:+v.version})},'Восстановить');
  const field=f.elements.version;field.onchange=()=>{
   const v=list.find(v=>v.revision===+field.value),d=diff(plain(v.body),plain(x.body));
   f.querySelector('.letterText').innerHTML='<h3>Выбранная редакция</h3>'+esc(plain(v.body))+'<hr><del>'+esc(d.removed.join('\n'))+'</del><br><ins>'+esc(d.added.join('\n'))+'</ins>'
  };field.onchange()
 }
 const fill=(text,v)=>text.replace(/\{\{([^{}]+)\}\}/g,(m,k)=>Object.hasOwn(v,k)?String(v[k]):m);
 const fillParts=(p,v)=>p.map(x=>typeof x==='string'?fill(x,v):x.children?{...x,children:fillParts(x.children,v)}:x);
 handlers.note_list_templates=()=>db.templates.map(t=>t.name);
 handlers.note_outline=a=>({headings:note(a.id).body.filter(x=>['h2','h3'].includes(x.tag)).map(x=>plain(x.children)),links:related(a.id)});
 writers.note_save_template=async a=>{check(!db.templates.some(t=>t.name===a.name),'Уже существует');await store({templates:[...db.templates,{name:a.name,body:note(a.id).body}]})};
 writers.note_from_template=(a,x,c)=>writeNote({...fresh(a.title,cat(a.cat||c),''),body:fillParts(check(db.templates.find(t=>t.name===a.name),'Нет шаблона').body,a.values||{})});
 writers.note_pin=async a=>{note(a.id);await store({pins:{...db.pins,[a.id]:a.enabled}});notes.render()};
 writers.note_link=a=>objects.change(note(a.id).id,note(a.target).id,false);
 writers.note_add_table=a=>{
  const x=note(a.id),keys=Object.keys(a.records[0]);
  const row=(v,tag)=>block('tr',...keys.map(k=>block(tag,String(v?v[k]??'':k))));
  return writeNote({...x,body:[...x.body,block('table',block('tbody',row(null,'th'),...a.records.map(r=>row(r,'td'))))]})
 };
 writers.note_add_checklist=a=>{const x=note(a.id);return writeNote({...x,body:[...x.body,...a.items.map(v=>block('p','☐ '+v))]})};
 const pinned=id=>!!db?.pins?.[id];
 function decorate(n,el){
  const put=(label,fn)=>{const b=document.createElement('button');b.textContent=label;b.type='button';b.onclick=()=>Promise.resolve().then(fn).catch(e=>status(String(e),true));return b};
  const bar=document.createElement('div');el.before(bar);
  bar.append(put(pinned(n.id)?'Открепить':'Закрепить',()=>writers.note_pin({id:n.id,enabled:!pinned(n.id)})));
  for(const h of el.querySelectorAll('h2,h3'))bar.append(put(h.textContent,()=>h.scrollIntoView()));
  for(const x of related(n.id))bar.append(put('↔ '+x.title,()=>objects.jump(x.id)));
  for(const [i,p] of n.body.entries())if(p.tag==='p'&&/^[☐☑] /.test(p.children[0])){
   const line=[...el.childNodes][i];if(!line)continue;
   line.replaceChildren(put(plain(p.children),()=>{
    const x=clone(n),old=x.body[i].children[0];x.body[i].children[0]=(old[0]==='☐'?'☑':'☐')+old.slice(1);return writeNote(x)
   }))
  }
 }
 const file=id=>requireKind(find(id),'file');
 const disk=(id,mode)=>invoke('library_read',{id:file(id).id,mode});
 const decode64=v=>Uint8Array.from(atob(v),c=>c.charCodeAt(0));
 async function upload(name,c,data){
  const bytes=typeof data==='string'?new TextEncoder().encode(data):data;
  const token=await invoke('begin_upload',{name,cat:cat(c),size:bytes.length});
  try{
   for(let i=0;i<bytes.length;i+=2097152)await invoke('append_chunk',bytes.subarray(i,i+2097152),{headers:{'x-upload':token}});
   const id=await invoke('finish_upload',{token});await notes.refresh();return file(id)
  }catch(e){await invoke('abort_upload',{token}).catch(()=>{});throw e}
 }
 handlers.file_search=a=>page(select(a,'file').map(safe),a);
 handlers.file_get_info=a=>safe(file(a.id));
 handlers.file_find_missing=a=>page(select(a,'file').filter(x=>x.missing).map(title),a);
 handlers.file_find_duplicates=a=>page(duplicates(select(a,'file').filter(x=>x.hash)),a);
 handlers.file_find_versions=a=>{
  const base=x=>norm(x.filename).replace(/\.[^.]+$/,'').replace(/(?:[\s_.()-]*(?:v|версия|копия)?\s*\d+[\s_.()-]*)+$/,'');
  return select({},'file').filter(x=>base(x)===base(file(a.id))).map(safe)
 };
 handlers.file_check_integrity=async a=>{const hash=await disk(a.id,'hash');return {hash,match:hash===file(a.id).hash}};
 register(writers,'file_rename file_move file_trash file_restore',async(a,x,c,n)=>{
  const f=file(a.id);await invoke('change_file',{id:f.id,name:a.name||f.filename,cat:cat(a.cat||f.cat),trash:n==='file_trash'||n!=='file_restore'&&!!f.trash,label:f.label||''});
  await notes.refresh();return file(a.id)
 });
 writers.file_copy=writers.file_export=async(a,x)=>upload(a.name,a.cat||x.cat,decode64(await disk(a.id,'copy')));
 const many=(n,one)=>expanders[n]=(a,c)=>{const {ids,...patch}=a;return [...new Set(ids)].flatMap(id=>steps(one,{...patch,id},c))};
 many('file_move_many','file_move');
 expanders.file_rename_many=(a,c)=>a.records.flatMap(v=>{check(v.id&&v.name);return steps('file_rename',pick(v,['id','name']),c)});
 const fragment=(id,text,a,size=12000)=>{const i=Math.max(0,a.offset||0);return {id,text:text.slice(i,i+size),next:i+size<text.length?i+size:null}};
 const textOf=id=>disk(id,'text');
 register(handlers,'file_read file_preview file_extract_text file_summarize file_extract_details file_find_mentions file_classify file_compare file_compare_versions file_extract_tables',async(a,c,n)=>{
  if(n==='file_read')return {id:a.id,...await disk(a.id,'read:'+JSON.stringify(a))};
  const t=await textOf(a.id),lines=t.split(/\r?\n/);
  if(n.startsWith('file_compare'))return diff(t,await textOf(a.target));
  if(n==='file_extract_tables')return page(lines.filter(x=>/[\t;,]/.test(x)).map(x=>x.split(x.includes('\t')?'\t':x.includes(';')?';':',')),a);
  if(n==='file_extract_details')return page(lines.filter(l=>/№|итого|инн|кпп|рубл|дата|договор|\d{2}[./-]\d{2}/i.test(l)),a);
  if(n==='file_find_mentions')return page(lines.filter(l=>norm(l).includes(norm(a.query))),a);
  if(n==='file_classify')return {suggestion:['Договор','Счёт','Накладная','Акт','Инструкция','Протокол'].find(x=>norm(t.slice(0,800)).includes(norm(x)))||'Прочее',preview:t.slice(0,1800)};
  return fragment(a.id,t,a,n==='file_preview'?1800:12000)
 });
 // Один испорченный документ не отменяет всю выборку. OCR запускаем последовательно.
 handlers.file_read_many=async a=>{
  check(a.ids.length<=10);
  const items=[];
  for(const id of a.ids){
   try{
    const v=await disk(id,'read:'+JSON.stringify({offset:a.offset}));
    if(v.text?.length>1400){v.text=Array.from(v.text).slice(0,1400).join('');v.next=(a.offset||0)+Array.from(v.text).length}
    items.push({id,...v})
   }catch(e){items.push({id,error:String(e)})}
  }
  return items
 };
 handlers.file_extract_images=a=>disk(a.id,'media:');
 async function picture(bytes){
  const img=await createImageBitmap(new Blob([bytes])),scale=Math.min(1,1600/Math.max(img.width,img.height)),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.floor(img.width*scale));canvas.height=Math.max(1,Math.floor(img.height*scale));
  const g=canvas.getContext('2d');g.fillStyle='white';g.fillRect(0,0,canvas.width,canvas.height);g.drawImage(img,0,0,canvas.width,canvas.height);img.close();
  return {image:canvas.toDataURL('image/jpeg',.88)}
 }
 handlers.file_ocr=async a=>fragment(a.id,await disk(a.id,'ocr:'+(a.index||1)),a);
 handlers.file_analyze_image=async a=>picture(a.index?decode64(await disk(a.id,'media:'+(a.index-1))):await invoke('preview_file',{id:file(a.id).id}));
 handlers.note_ocr=async a=>{
  const id=check(imageIds(note(a.id).body)[(a.index||1)-1],'Нет снимка');
  return invoke('read_image',new Uint8Array(await invoke('load_image',{id})),{headers:{'x-offset':String(a.offset||0)}})
 };
 handlers.note_analyze_images=async a=>picture(await invoke('load_image',{id:check(imageIds(note(a.id).body)[(a.index||1)-1],'Нет снимка')}));
 async function output(a,c,ext,text,rows){
  check(['txt','md','csv','docx','xlsx','pdf','json'].includes(ext));
  const name=a.name.toLowerCase().endsWith('.'+ext)?a.name:a.name+'.'+ext;
  return upload(name,a.cat||c,documentsAI.render(ext,text,rows))
 }
 register(writers,'file_create_text file_create_markdown file_create_csv file_create_docx file_create_xlsx file_create_pdf file_fill_template',async(a,x,c,n)=>{
  if(n==='file_fill_template'){check(['txt','md','docx','pdf'].includes(a.format));return output(a,c,a.format,fill(x.file?await textOf(a.id):plain(note(a.id).body),a.values))}
  const ext=n.slice(12);return output(a,c,({text:'txt',markdown:'md'})[ext]||ext,a.text,a.records)
 });
 const service=id=>requireKind(find(id),'service');
 const validDate=v=>/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
 handlers.service_search=a=>page(select(a,'service').map(title),a);
 handlers.service_read=a=>({fields:services.fields,item:safe(service(a.id))});
 handlers.service_get_dependencies=a=>({depends:service(a.id).links,usedBy:select({},'service').filter(x=>x.links?.includes(a.id)).map(title)});
 many('service_update_many','service_update');
 register(writers,'service_create service_update service_set_owner service_set_status service_set_criticality service_add_dependency',async(a,x,c,n)=>{
  if(a.id)service(a.id);
  const p={...a.values};
  check(Object.entries(p).every(([k,v])=>Object.hasOwn(services.fields,k)&&typeof v==='string'),'Допустимы только обычные реквизиты ИТ-сервиса');
  if(a.title)p.title=a.title;
  if(a.cat||!x)p.cat=cat(a.cat||c);
  if(a.owner||!x){p.owner=a.owner||people[0].id;check(people.some(v=>v.id===p.owner),'Нет сотрудника')}
  if(n==='service_set_status')p.state=a.value;
  if(n==='service_set_criticality')p.critical=a.value;
  if(p.renew)check(validDate(p.renew));
  if(n==='service_add_dependency'){
   const queue=[service(a.target)],seen=new Set();
   while(queue.length){const v=queue.pop();check(v.id!==x.id,'Цикл зависимостей');if(!seen.has(v.id)){seen.add(v.id);queue.push(...(v.links||[]).map(service))}}
   p.links=[...new Set([...(x.links||[]),a.target])]
  }
  return services.updatePublic(a.id,p)
 });
 const ops=id=>db.operations.filter(o=>o.service===id);
 const types={incident:'Инцидент',maintenance:'Обслуживание',backup:'Копирование',restore:'Восстановление',license:'Лицензия',payment:'Платёж',check:'Проверка'};
 const lastOp=(x,k)=>ops(x.id).filter(o=>o.kind===k&&o.day<=date()).sort((a,b)=>b.day.localeCompare(a.day))[0];
 function risks(x){
  const issues=[];
  if(!x.backup)issues.push('Не описано резервирование');
  if(!x.restored&&!lastOp(x,'restore'))issues.push('Нет контрольного восстановления');
  if(!x.owner)issues.push('Нет ответственного');
  if(x.renew&&x.renew<=date(30))issues.push('Проверьте продление');
  return issues
 }
 register(handlers,'service_find_expiring service_find_unchecked service_get_backup_status service_find_backup_risks service_get_costs service_get_payment_schedule service_get_risks service_prepare_report service_get_history', (a,c,n)=>{
  const rows=a.id?[service(a.id)]:select({},'service'),end=a.until||date(a.days??30);
  if(n==='service_get_history')return ops(a.id);
  if(n==='service_find_unchecked')return rows.filter(x=>(lastOp(x,'check')?.day||x.checked?.slice(0,10)||'')<date(-(a.days||30))).map(title);
  if(n==='service_get_costs')return serviceCosts(rows);
  if(n==='service_get_payment_schedule'||n==='service_find_expiring')return rows.flatMap(x=>[{service:x.id,title:x.title,day:x.renew,cost:x.cost},...ops(x.id).filter(o=>['license','payment'].includes(o.kind))]).filter(v=>v.day&&v.day<=end&&(!a.since||v.day>=a.since)).sort((x,y)=>x.day.localeCompare(y.day));
  const result=rows.map(x=>({...safe(x),lastBackup:lastOp(x,'backup'),lastTest:lastOp(x,'restore'),issues:risks(x)}));
  return n==='service_find_backup_risks'?result.filter(x=>x.issues.some(v=>/резерв|восстанов/.test(v))):n==='service_get_risks'?result.filter(x=>x.issues.length):result
 });
 writers.service_log=async a=>{
  service(a.id);check(Object.hasOwn(types,a.kind)&&validDate(a.day));
  await store({operations:[{id:uid(),service:a.id,...pick(a,['kind','day','text','cost'])},...db.operations]});notes.render()
 };
 function servicePanel(el,x){
  const b=document.createElement('button');b.textContent='Добавить в журнал';el.append(b);
  b.onclick=()=>agenda.modal(x.title,'<label>Событие<select name="kind">'+Object.entries(types).map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('')+'</select></label><label>Дата<input type="date" name="day" required value="'+date()+'"></label><label>Сумма и валюта<input name="cost"></label><label>Описание<textarea name="text" required></textarea></label>',v=>writers.service_log({...v,id:x.id}));
  el.insertAdjacentHTML('beforeend',ops(x.id).map(o=>'<p>'+esc([o.day,types[o.kind],o.text,o.cost].filter(Boolean).join(' · '))+'</p>').join(''))
 }
 for(const key of ['service_create_maintenance_task','service_create_renewal_event'])expanders[key]=(a,c,n)=>{
  const x=service(a.id),day=a.day||x.renew;check(validDate(day),'Укажите дату');
  const op=n.endsWith('task')?['task_create',{name:a.title||'Обслуживание · '+x.title,due:day,cat:x.cat,assignee:x.owner||people[0].id}]:['calendar_create',{title:a.title||'Продление · '+x.title,day,cat:x.cat,alarm:1440}];
  return work.stepsFor(...op,c).map(s=>({...s,origin:x.id,label:x.title}))
 };
 const schema=id=>check(records.schemas().find(t=>t.id===id||norm(t.name)===norm(id)),'Нет такого типа');
 const field=(t,id)=>check(t.fields.find(f=>f.id===id||norm(f.label)===norm(id)),'Нет поля '+id);
 const record=id=>requireKind(find(id),'record');
 function rowsOf(a){
  const type=a.type?schema(a.type).id:null;
  return select(a,'record').filter(x=>!type||x.type===type)
 }
 handlers.record_list_types=()=>records.schemas().map(({name,id})=>({name,id}));
 handlers.record_get_schema=a=>schema(a.type);
 register(handlers,'record_filter record_search',a=>page(rowsOf(a).map(safe),a));
 handlers.record_read=a=>safe(record(a.id));
 handlers.record_read_many=a=>a.ids.map(id=>safe(record(id)));
 handlers.record_find_incomplete=a=>page(rowsOf(a).filter(missing).map(title),a);
 handlers.record_find_duplicates=a=>page(duplicates(rowsOf(a)),a);
 handlers.record_group=a=>counts(rowsOf(a),x=>safe(x).values[a.field]??'');
 handlers.record_compare=a=>{const x=safe(record(a.id)),y=safe(record(a.target));return [...new Set([...Object.keys(x.values),...Object.keys(y.values)])].filter(k=>json(x.values[k])!==json(y.values[k])).map(k=>({field:k,left:x.values[k],right:y.values[k]}))};
 function validateItem(t,item,others){
  check(item.title?.trim()&&item.title.length<=200,'Проверьте название');
  for(const f of t.fields){
   let v=item.values[f.id];
   if(v==null||v===''){check(!f.required,'Заполните '+f.label);continue}
   if(f.kind==='number'){check(Number.isFinite(Number(v)),f.label);v=Number(v)}
   else if(f.kind==='flag')check(typeof v==='boolean',f.label);
   else if(f.kind==='choice')check(f.choices.split(';').map(x=>x.trim()).includes(v),f.label);
   else if(f.kind==='date')check(validDate(v),f.label);
   else if(f.kind==='url')check(webAddress(v),f.label);
   else v=normalizeField(f,v);
   item.values[f.id]=v
  }
  computed(t,item,others);return item
 }
 handlers.record_validate=a=>rowsOf(a).flatMap(x=>{try{validateItem(schema(x.type),clone(x),records.list());return []}catch(e){return [{...title(x),error:String(e)}]}});
 function recordEdit(a,x,c,n){
  const old=a.id?record(a.id):null,t=schema(old?.type||a.type||(a.ids&&record(a.ids[0]).type));
  const copy=n==='record_copy';
  const item={id:old&&!copy?old.id:uid(),title:a.title??old?.title,type:t.id,values:clone(old?.values||{}),cat:cat(a.cat||old?.cat||c),created:old&&!copy?old.created:now(),modified:now(),trash:n==='record_trash'||n!=='record_restore'&&!!old?.trash};
  if(n==='record_merge')for(const id of a.ids){
   const src=record(id);check(src.type===t.id,'Объединяйте один тип');
   for(const [k,v] of Object.entries(src.values))if(item.values[k]==null||item.values[k]==='')item.values[k]=v
  }
  for(const [k,v] of Object.entries(a.values||{}))item.values[field(t,k).id]=v;
  return item.trash?item:validateItem(t,item,records.list())
 }
 register(writers,'record_create record_update record_merge record_trash record_restore record_copy',async(a,x,c,n)=>{
  const item=recordEdit(a,x,c,n);await records.put(item);
  if(n==='record_merge')for(const id of a.ids)await objects.change(item.id,id,false);return item
 });
 many('record_update_many','record_update');
 expanders.record_create_many=(a,c)=>a.records.flatMap(v=>steps('record_create',{type:a.type,...pick(v,['title','cat','values'])},c));
 function validateSchema(t){
  check(t.name?.trim()&&t.name.length<=80&&!records.schemas().some(x=>x.id!==t.id&&norm(x.name)===norm(t.name)),'Проверьте название типа');
  const labels=new Set(['название','категория']);
  for(const f of t.fields){
   check(typeof f.label==='string'&&f.label.trim()&&f.label.length<=80&&!labels.has(norm(f.label))&&Object.hasOwn(records.kinds,f.kind),'Проверьте поле '+f.label);
   labels.add(norm(f.label));
   if(f.kind==='choice')check(typeof f.choices==='string'&&f.choices.split(';').every(s=>s.trim()),'Укажите варианты');
   if(f.kind==='formula')check(typeof f.formula==='string'&&f.formula.trim(),'Укажите формулу');
   if(f.unique){const values=records.list().filter(x=>x.type===t.id).map(x=>norm(x.values[f.id])).filter(Boolean);check(new Set(values).size===values.length,'Есть дубликаты '+f.label)}
   const old=records.typeOf(t.id)?.fields.find(x=>x.id===f.id);
   for(const r of records.list().filter(x=>x.type===t.id)){
    const v=r.values[f.id];
    if(v==null||v==='')continue;
    check(!old||old.kind===f.kind,'Заполненное поле защищено');
    if(f.kind==='choice')check(f.choices.split(';').map(s=>s.trim()).includes(v),'Используемый вариант нельзя убрать')
   }
  }
  return t
 }
 function changeType(a,n){
  const t=a.type?clone(schema(a.type)):{id:uid(),fields:[],name:a.name};
  if(a.name)t.name=a.name;
  const props=['label','kind','required','choices','unique','formula','target','unit'];
  if(n==='record_update_field')Object.assign(field(t,a.field),pick(a.schema,props));
  else if(n==='record_add_option'){const f=field(t,a.field);check(f.kind==='choice');f.choices+=';'+a.value}
  else for(const v of a.records||(a.schema?[a.schema]:[]))t.fields.push({id:uid(),...pick(v,props)});
  return validateSchema(t)
 }
 handlers.record_validate_schema=handlers.record_preview_schema_change=a=>{
  const t=changeType(a,a.field?'record_update_field':'record_add_field');
  return {schema:t,affected:records.list().filter(x=>x.type===t.id).length}
 };
 register(writers,'record_create_type record_update_type record_add_field record_update_field record_add_option',async(a,x,c,n)=>{
  const t=changeType(a,n);await records.putType(t);return t
 });
 handlers.record_field_types=()=>records.kinds;
 const refs={record:'Запись',task:'Задача',event:'Событие',person:'Контакт',file:'Файл',note:'Заметка',service:'ИТ-сервис',multi:'Несколько ссылок'};
 function controls(f,v,attr){
  if(Object.hasOwn(refs,f.kind)){
   const multiple=f.kind==='multi',ids=multiple?(v||[]):[v];
   return '<select '+attr+(multiple?' multiple size="6"':'')+'>'+(multiple?'':'<option value="">Не выбрано</option>')+objects.catalog().filter(x=>multiple||x.kind===f.kind).map(x=>'<option value="'+esc(x.id)+'" '+(ids.includes(x.id)?'selected':'')+'>'+esc(x.title)+'</option>').join('')+'</select>'
  }
  if(f.kind==='table')return '<textarea rows="4" placeholder="JSON · массив строк" '+attr+'>'+esc(v?json(v):'[]')+'</textarea>';
  if(['auto','formula'].includes(f.kind))return '<input disabled value="'+esc(v||'При сохранении')+'">';
  if(f.kind==='period')return '<input '+attr+' placeholder="ГГГГ-ММ-ДД / ГГГГ-ММ-ДД" value="'+esc(v)+'">';
  if(f.kind==='money')return '<input '+attr+' placeholder="1000 RUB" value="'+esc(v)+'">';
  if(f.kind==='datetime')return '<input type="datetime-local" '+attr+' value="'+esc(v)+'">';
  if(f.kind==='percent')return '<input type="number" step="any" min="0" max="100" '+attr+' value="'+esc(v)+'">';
  return ''
 }
 function showValue(f,v){
  if(v==null||v==='')return '';
  if(Object.hasOwn(refs,f.kind))return [v].flat().map(id=>objects.catalog().find(x=>x.id===id)?.title||'Недоступно').join(', ');
  return typeof v==='object'?json(v):String(v)
 }
 function normalizeField(f,v){
  if(Object.hasOwn(refs,f.kind)){
   const ids=f.kind==='multi'?v:[v];check(Array.isArray(ids)&&(!f.required||ids.length)&&ids.every(id=>objects.catalog().some(x=>x.id===id&&(f.kind==='multi'||x.kind===f.kind))),f.label)
  }else if(f.kind==='table'){
   if(typeof v==='string')v=JSON.parse(v);
   check(Array.isArray(v)&&(!f.required||v.length)&&v.every(r=>r&&typeof r==='object'&&!Array.isArray(r)),f.label)
  }else if(['auto','formula'].includes(f.kind))return Number(v);
  else if(f.kind==='period'){
   const [start,end]=String(v).split(/\s*\/\s*/);check(validDate(start)&&validDate(end)&&end>=start,f.label)
  }else if(f.kind==='money')check(/^-?\d+([.,]\d{1,4})?\s+[a-zа-я]{3}$/i.test(v),f.label);
  else if(f.kind==='datetime')check(validDate(String(v).slice(0,10))&&/T\d\d:\d\d/.test(v)&&Number.isFinite(Date.parse(v)),f.label);
  else if(f.kind==='percent'){check(+v>=0&&+v<=100,f.label);return +v}
  else check(typeof v==='string',f.label);
  return v
 }
 // Формула — два операнда и одна операция. Имена реквизитов заключены в квадратные скобки.
 function calculate(t,item,f){
  const m=/^(\[[^\]]+\]|-?\d+(?:\.\d+)?)\s*([+*/-])\s*(\[[^\]]+\]|-?\d+(?:\.\d+)?)$/.exec(f.formula||'');
  check(m,'Пример формулы [Цена] * [Количество]');
  const operand=s=>{if(!s.startsWith('['))return Number(s);
   const v=field(t,s.slice(1,-1));check(['number','percent','auto'].includes(v.kind),'Ссылка на числовое поле');return Number(item.values[v.id]||0)};
  const l=operand(m[1]),r=operand(m[3]),v={'+':l+r,'-':l-r,'*':l*r,'/':l/r}[m[2]];
  check(Number.isFinite(v),'Недопустимый расчёт '+f.label);return Number(v.toPrecision(14))
 }
 function computed(t,item,others){
  const same=others.filter(o=>o.type===t.id),old=same.find(o=>o.id===item.id);
  for(const f of t.fields.filter(v=>v.kind==='auto'))item.values[f.id]=old?.values[f.id]||same.reduce((m,x)=>Math.max(m,+x.values[f.id]||0),0)+1;
  for(const f of t.fields.filter(v=>v.kind==='formula'))item.values[f.id]=calculate(t,item,f);
  for(const f of t.fields){
   const v=item.values[f.id];if(v==null||v==='')continue;
   if(f.unique||f.kind==='auto')check(!same.some(o=>o.id!==item.id&&norm(o.values[f.id])===norm(v)),'Неуникальное поле · '+f.label)
  }
 }
 handlers.record_table_read=a=>{const f=field(schema(record(a.id).type),a.field);check(f.kind==='table','Ожидается табличная часть');return record(a.id).values[f.id]||[]};
 writers.record_table_append=async(a,x,c)=>{
  const f=field(schema(record(a.id).type),a.field);check(f.kind==='table');
  return writers.record_update({id:a.id,values:{[f.id]:[...(x.values[f.id]||[]),...a.records]}},x,c,'record_update')
 };
 function stats(id){
  return {data:all().filter(x=>x.cat===id).length,children:cats.filter(x=>x.parent===id).length,tasks:tasks.filter(x=>x.cat===id).length,events:agenda.calendar.raw().filter(x=>x.cat===id).length,contacts:people.filter(x=>x.cat===id).length,mail:agenda.mail.entries().filter(x=>x.category===id||x.cat===id).length}
 }
 handlers.category_list=()=>cats;
 handlers.category_get_statistics=a=>stats(cat(a.id));
 handlers.category_find_empty=()=>cats.filter(c=>!Object.values(stats(c.id)).some(Boolean));
 const labels=()=>[...new Set([...db.labels,...Object.values(db.tags).flat()])];
 handlers.tag_list=labels;
 const suggestions=(x,options)=>options.map(v=>({value:v,score:similarity(words(body(x)),words(v.name||v))})).filter(v=>v.score).sort((a,b)=>b.score-a.score).slice(0,5);
 handlers.data_classify=a=>select(a).map(x=>({...title(x),suggestions:suggestions(x,cats)}));
 handlers.tag_suggest=a=>a.ids.map(find).map(x=>({...title(x),matches:suggestions(x,labels()),keywords:[...words(body(x))].filter(w=>w.length>=5).slice(0,10)}));
 writers.tag_create=a=>store({labels:[...new Set([...labels(),a.name])]});
 register(writers,'tag_assign tag_remove',async(a,x,c,n)=>{
  const id=find(a.id).id,old=db.tags[id]||[];
  await store({tags:{...db.tags,[id]:n==='tag_remove'?old.filter(v=>!a.tags.includes(v)):[...new Set([...old,...a.tags])]}});notes.render()
 });
 writers.tag_merge=a=>{
  const rename=arr=>[...new Set(arr.map(x=>a.names.includes(x)?a.name:x))];
  return store({labels:rename(labels()),tags:Object.fromEntries(Object.entries(db.tags).map(([id,t])=>[id,rename(t)]))})
 };
 async function editCategory(a,x,c,n){
  const old=a.id?check(cats.find(t=>t.id===a.id)):null;
  if(n==='category_merge')check(!Object.values(stats(a.id)).some(Boolean),'В исходной категории остались объекты. Проверьте разделы.');
  const before=cats;
  cats=await invoke('category',{id:old?.id||null,name:a.name||old.name,parent:n==='category_move'?a.parent||null:a.parent||old?.parent||null,remove:n==='category_merge'});
  tree=ordered();redrawFilters();list();await notes.refresh();return old||cats.find(t=>!before.some(k=>k.id===t.id))
 }
 register(writers,'category_create category_rename category_move category_merge',editCategory);
 writers.data_move_many=async a=>{
  await invoke('change_selection',{ids:[a.id],target:cat(a.cat)});await notes.reload(await invoke('load'));return find(a.id)
 };
 function perId(n){expanders[n]=(a,c)=>[...new Set(a.ids)].map(id=>{const x=find(id);return {data:true,tool:n,category:c.category,label:x.title,a:{id,...pick(a,['cat','tags'])},before:snapshot(x)}})}
 for(const k of ['data_move_many','tag_assign','tag_remove'])perId(k);
 expanders.category_create_many=(a,c)=>a.records.flatMap(v=>steps('category_create',pick(v,['name','parent']),c));
 expanders.category_merge=(a,c)=>{
  const src=cat(a.id),dest=cat(a.target);check(src!==dest);
  const items=all().filter(x=>x.cat===src&&!x.trash);
  return [...expanders.data_move_many({ids:items.map(x=>x.id),cat:dest},c),{tool:'category_merge',data:true,a:{id:src,target:dest},label:'Удалить только опустевшую категорию · '+catName(src)}]
 };
 const obj=id=>check(objects.catalog().find(x=>x.id===id),'Нет объекта '+id);
 const relations=['Относится к','Создано на основании','Является приложением','Является версией','Зависит от','Заменяет','Подтверждает','Противоречит','Требует выполнения','Ответственный'];
 function graph(id){
  const root=obj(id),nodes=[root,...related(id)],keys=new Set(nodes.map(x=>x.id));
  const links=objects.edges().filter(e=>!e.removed&&keys.has(e.a)&&keys.has(e.b));
  for(const x of nodes.slice(1))if(!links.some(e=>[e.a,e.b].includes(id)&&[e.a,e.b].includes(x.id)))links.push({a:id,b:x.id});
  return {nodes,links}
 }
 handlers.link_get=handlers.link_get_graph=a=>graph(a.id);
 handlers.link_suggest=a=>objects.catalog().filter(v=>v.id!==a.id&&!objects.related(a.id).has(v.id)).map(v=>({...v,score:similarity(words(v.title),words(obj(a.id).title))})).filter(v=>v.score).sort((a,b)=>b.score-a.score).slice(0,20);
 handlers.link_find_path=a=>{
  const queue=[[a.id]],seen=new Set([a.id]);
  const ids=new Map(objects.catalog().map(x=>[x.id,x]));
  while(queue.length){const path=queue.shift(),id=path.at(-1);if(id===a.target)return path.map(k=>ids.get(k));
   for(const to of objects.related(id))if(!seen.has(to)&&ids.has(to)){queue.push([...path,to]);seen.add(to)}
  }return []
 };
 handlers.link_find_orphans=a=>page(select(a).filter(x=>!objects.related(x.id).size).map(title),a);
 handlers.link_check_integrity=()=>{const ids=new Set(objects.catalog().map(x=>x.id));return objects.edges().filter(e=>!e.removed&&(!ids.has(e.a)||!ids.has(e.b)))};
 expanders.link_create_many=(a,c)=>a.records.flatMap(v=>steps('link_create',pick(v,['id','target','relation']),c));
 writers.link_create=async a=>{check(a.id!==a.target);await objects.change(obj(a.id).id,obj(a.target).id,false,a.relation||relations[0])};
 writers.link_remove=a=>objects.change(a.id,a.target,true);
 writers.link_show_graph=a=>showGraph(a.id);
 function showGraph(id){
  const d=document.createElement('dialog');document.body.append(d);d.onclose=()=>d.remove();
  function draw(key){
   const {nodes,links}=graph(key),points=new Map(nodes.map((x,i)=>[x.id,i?[180+145*Math.cos(i*2*Math.PI/(nodes.length-1)),155+126*Math.sin(i*2*Math.PI/(nodes.length-1))]:[180,155]]));
   d.innerHTML='<button data-close>Закрыть</button><h2>'+esc(nodes[0].title)+'</h2><svg width="360" height="310">'+links.map(e=>{const [x,y]=points.get(e.a),[l,r]=points.get(e.b);return '<line x1="'+x+'" y1="'+y+'" x2="'+l+'" y2="'+r+'" stroke="#8da7b7"/>'}).join('')+nodes.map((v,i)=>{const [x,y]=points.get(v.id);return '<g data-node="'+i+'" style="cursor:pointer"><circle cx="'+x+'" cy="'+y+'" r="13" fill="#276e99"/><text x="'+x+'" y="'+(y+4)+'" fill="white" text-anchor="middle">'+(i+1)+'</text><title>'+esc(v.title)+'</title></g>'}).join('')+'</svg>'+nodes.map((x,i)=>'<div><button data-node="'+i+'">'+(i+1)+' · '+esc(x.title)+'</button><button data-open="'+i+'">Открыть</button></div>').join('')+links.map(e=>'<p>'+esc(obj(e.a).title+' → '+(e.relation||relations[0])+' → '+obj(e.b).title)+'</p>').join('');
   d.onclick=e=>{const a=e.target.closest('[data-node],button')?.dataset;if(!a)return;
    if(a.node!=null)draw(nodes[+a.node].id);else{d.close();if(a.open!=null)objects.jump(nodes[+a.open].id).catch(err=>status(String(err),true))}
   }
  }draw(id);d.showModal()
 }
 // Переводы строк и двойные кавычки внутри ячейки не должны сдвигать последующие колонки.
 function parseCsv(text){
  text=text.replace(/^\ufeff/,'');
  const first=text.split(/\r?\n/)[0],sep=[';',',','\t'].sort((x,y)=>first.split(y).length-first.split(x).length)[0];
  const rows=[];let row=[],s='',quoted=false;
  for(let i=0;i<text.length;i++){
   const ch=text[i];
   if(ch==='"'){if(quoted&&text[i+1]==='"'){s+='"';i++}else quoted=!quoted}
   else if(!quoted&&ch===sep){row.push(s);s=''}
   else if(!quoted&&ch==='\n'){row.push(s.replace(/\r$/,''));if(row.some(Boolean))rows.push(row);row=[];s=''}
   else s+=ch
  }
  check(!quoted,'Незакрытые кавычки CSV');if(row.length||s)rows.push([...row,s]);return rows
 }
 async function sourceRows(id){
  const ext=file(id).filename.split('.').pop().toLowerCase();
  if(ext==='json'){
   const data=JSON.parse((await textOf(id)).replace(/^\ufeff/,''));
   check(Array.isArray(data)&&data.length&&data.every(x=>x&&typeof x==='object'&&!Array.isArray(x)),'Нужен массив объектов');return data
  }
  const matrix=ext==='csv'?parseCsv(await textOf(id)):await disk(id,'sheet');
  const keys=check(matrix.shift(),'Нет заголовка').map(x=>String(x).trim());
  check(keys.every(Boolean)&&new Set(keys).size===keys.length&&matrix.length,'Нужны уникальные заголовки и строки');
  return matrix.map((r,i)=>{check(r.length<=keys.length,'Лишние колонки в строке '+(i+2));return Object.fromEntries(keys.map((k,j)=>[k,r[j]??'']))})
 }
 function mapFields(t,keys,mapping){
  return Object.fromEntries(keys.map(k=>[k,mapping?.[k]??(['название','наименование','title','name'].includes(norm(k))?'title':t.fields.find(f=>norm(f.label)===norm(k))?.label||'')]))
 }
 function mapped(t,row,mapping){
  const values=Object.create(null);let title='';
  for(const [k,to] of Object.entries(mapping)){
   if(!to)continue;
   if(to==='title'){title=String(row[k]??'').trim();continue}
   const f=field(t,to);let v=row[k];
   if(f.kind==='flag')v=['1','да','true'].includes(norm(v));
   if(['number','percent'].includes(f.kind)&&typeof v==='string')v=v.replace(',','.');
   values[f.label]=v
  }
  return {type:t.id,title,values}
 }
 const matches=(t,v)=>records.list().filter(x=>!x.trash&&x.type===t.id&&norm(x.title)===norm(v.title));
 register(handlers,'import_analyze import_preview import_map_fields import_validate import_find_matches',async(a,c,n)=>{
  const rows=await sourceRows(a.id),keys=Object.keys(rows[0]);
  if(n==='import_analyze')return {keys,total:rows.length,sample:rows.slice(0,3)};
  const t=schema(a.type),mapping=mapFields(t,keys,a.mapping);
  if(n==='import_map_fields')return mapping;
  const seen=new Set(),result=rows.map((r,i)=>{
   try{
    const v=mapped(t,r,mapping),found=matches(t,v);check(!seen.has(norm(v.title)),'Повтор названия');seen.add(norm(v.title));
    recordEdit(v,null,c.category,'record_create');
    return {row:i+2,...v,matches:found.map(title)}
   }catch(e){return {row:i+2,error:String(e)}}
  });return {mapping,...page(result.filter(r=>n==='import_validate'?r.error:n==='import_find_matches'?r.matches?.length:true),a)}
 });
 register(writers,'import_create_records import_from_excel import_from_csv import_from_json import_update_records',async(a,x,c,n)=>{
  const found=matches(schema(a.type),a);
  if(n==='import_update_records')check(found.length===1&&found[0].id===a.id,'Нет однозначного совпадения');
  else check(!found.length,'Название уже существует');
  return writers.record_update(a,x,c,a.id?'record_update':'record_create')
 });
 async function imports(plan){
  const rows=[];
  for(const s of plan.steps){
   if(!s.tool.startsWith('import_')||s.tool==='import_from_documents'){rows.push(s);continue}
   const a=s.a,t=schema(a.type),data=await sourceRows(a.id),start=Math.max(0,a.offset||0),keys=Object.keys(data[0]),mapping=mapFields(t,keys,a.mapping);
   if(data.length>start+40)(plan.warnings??=[]).push('Следующая страница с offset '+(start+40));
   for(const [i,row] of data.slice(start,start+40).entries()){
    const v=mapped(t,row,mapping),old=s.tool==='import_update_records'?matches(t,v):[];
    if(s.tool==='import_update_records'&&old.length!==1){(plan.warnings??=[]).push('Строка '+(i+start+2)+' · нет однозначного совпадения');continue}
    rows.push({...s,before:old.length?snapshot(old[0]):null,a:{...v,...(a.cat?{cat:a.cat}:{}),...(old.length?{id:old[0].id}:{})},origin:a.id,label:'Строка '+(start+i+2)+' · '+v.title,importRow:{row,mapping}})
   }
   check(!s.ref||data.length===1,'Ссылка на пакетный импорт недоступна')
  }
  check(rows.length<=400,'Разделите план');return {...plan,steps:rows}
 }
 expanders.import_from_documents=(a,c)=>a.records.map(v=>({...steps('record_create',{type:a.type,title:v.title,values:v.values,cat:a.cat||c.category},c)[0],origin:file(v.source).id}));
 function mappingView(s){
  const t=schema(s.a.type);
  return '<details><summary>Сопоставление колонок</summary>'+Object.entries(s.importRow.mapping).map(([k,v])=>'<label>'+esc(k)+' · '+esc(s.importRow.row[k])+'<select data-map="'+esc(k)+'">'+['','title',...t.fields.map(f=>f.label)].map(x=>'<option value="'+esc(x)+'" '+(v===x?'selected':'')+'>'+esc(x==='title'?'Название':x||'Пропустить')+'</option>').join('')+'</select></label>').join('')+'</details>'
 }
 const flat=x=>{const {values,...rest}=safe(x);return {...rest,...values}};
 register(writers,'export_records export_selection export_report',async(a,x,c)=>{
  const rows=a.records||(a.ids?a.ids.map(find):rowsOf({type:a.type,filter:a.filter})).map(flat);
  check(rows.length,'Нет данных');
  return output(a,c,a.format,documentsAI.matrix(rows).map(r=>r.join(' · ')).join('\n'),rows)
 });
 const reportData=a=>(a.type?rowsOf(a):select(a)).map(flat);
 async function calculateReport(a){
  const list=reportData(a);
  const rows=list.map(x=>({group:a.group?String(x[a.group]??'—'):'Итого',column:a.column?String(x[a.column]??'—'):'',value:a.field?x[a.field]:1}));
  return invoke('library_totals',{rows})
 }
 register(handlers,'report_create report_totals record_aggregate report_group report_pivot',calculateReport);
 handlers.report_compare_periods=async a=>({first:await calculateReport(a),second:await calculateReport({...a,since:a.start,until:a.end})});
 handlers.report_find_anomalies=a=>{
  const rows=reportData(a),values=rows.map(x=>Number(x[a.field])).filter(Number.isFinite).sort((a,b)=>a-b);
  check(values.length,'Нет чисел');const q=f=>values[Math.floor(values.length*f)],range=q(.75)-q(.25);
  return rows.filter(x=>!Number.isFinite(+x[a.field])||+x[a.field]<q(.25)-1.5*range||+x[a.field]>q(.75)+1.5*range)
 };
 const reportBy=id=>check(db.reports.find(r=>r.id===id||r.name===id),'Нет отчёта');
 handlers.report_list=()=>db.reports;
 handlers.report_run=a=>calculateReport(reportBy(a.id).options);
 writers.report_save=async a=>{
  const options=pick(a.options,['kind','type','field','group','column','filter','since','until']);
  check(!db.reports.some(r=>r.name===a.name),'Уже существует');await calculateReport(options);
  const r={id:uid(),name:a.name,options};await store({reports:[...db.reports,r]});return r
 };
 writers.report_schedule=async a=>{
  const item=reportBy(a.id);check(['daily','weekly','monthly','off'].includes(a.repeat));
  await store({reports:db.reports.map(r=>r===item?{...r,schedule:a.repeat,last:''}:r)})
 };
 async function reportTick(){
  if(!db||testingMode||!ready||profileBusy||!db.reports.some(x=>x.schedule&&x.schedule!=='off'))return;
  for(const r of db.reports){
   if(!r.schedule||r.schedule==='off')continue;
   const slot=r.schedule==='monthly'?date().slice(0,7):r.schedule==='weekly'?date(-((new Date().getDay()+6)%7)):date();
   if(r.last===slot)continue;
   const rows=await calculateReport(r.options);
   await store({reports:db.reports.map(x=>x.id===r.id?{...x,last:slot,result:rows}:x)});status('Рассчитан отчёт · '+r.name)
  }
 }
 setInterval(()=>reportTick().catch(e=>status(String(e),true)),60000);
 function dialog(title,html){
  const d=document.createElement('dialog');d.className='libraryDialog';d.innerHTML='<button data-close>Закрыть</button><h2>'+esc(title)+'</h2>'+html;document.body.append(d);
  d.querySelector('[data-close]').onclick=()=>d.close();d.onclose=()=>d.remove();d.showModal();return d
 }
 function chart(rows){
  if(rows.some(v=>v.column)){
   const cols=[...new Set(rows.map(v=>v.column))];
   const groups=group(rows,v=>v.group);
   return '<table><thead><tr><th>Группа</th>'+cols.map(c=>'<th>'+esc(c)+'</th>').join('')+'</tr></thead><tbody>'+Object.entries(groups).map(([k,items])=>'<tr><th>'+esc(k)+'</th>'+cols.map(c=>'<td>'+esc(items.find(v=>v.column===c)?.sum??'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table><h3>Детализация</h3>'+chart(rows.map(v=>({...v,group:v.group+' · '+v.column,column:''})))
  }
  const max=Math.max(1,...rows.map(v=>Math.abs(+v.sum)));
  return '<table><thead><tr><th>Группа</th><th>Колонка</th><th>Строк</th><th>Сумма</th><th>Среднее</th><th>Доля от максимума</th></tr></thead><tbody>'+rows.map(v=>'<tr>'+[v.group,v.column,v.count,v.sum,v.average].map(x=>'<td>'+esc(x)+'</td>').join('')+'<td><meter min="0" max="'+max+'" value="'+Math.abs(+v.sum)+'"></meter></td></tr>').join('')+'</tbody></table>'
 }
 function reportUI(){
  const d=dialog('Конструктор отчётов','<form><label>Сохранённые отчёты<select name="saved"><option value="">Новый</option>'+db.reports.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join('')+'</select></label><label>Тип<select name="type">'+records.schemas().map(x=>'<option value="'+x.id+'">'+esc(x.name)+'</option>').join('')+'</select></label><label>Группировка<input name="group" list="reportFields"></label><label>Колонки<input name="column" list="reportFields"></label><label>Числовое поле<input name="field" placeholder="По умолчанию количество" list="reportFields"></label><datalist id="reportFields"></datalist><label>Название<input name="title"></label><button type="button" data-run>Рассчитать</button><button>Сохранить</button></form><section></section>');
  const form=d.querySelector('form'),f=form.elements,out=d.querySelector('section');
  const options=()=>pick(Object.fromEntries(new FormData(form)),['type','field','group','column']);
  f.type.onchange=()=>{d.querySelector('datalist').innerHTML=(records.typeOf(f.type.value)?.fields||[]).map(x=>'<option value="'+esc(x.label)+'"></option>').join('')};
  f.type.onchange();
  f.saved.onchange=()=>{if(!f.saved.value)return;const r=reportBy(f.saved.value);for(const k of ['type','group','column','field'])f[k].value=r.options[k]||'';f.title.value=r.name;f.type.onchange();out.innerHTML=r.result?chart(r.result):''};
  d.querySelector('[data-run]').onclick=async()=>{try{out.innerHTML=chart(await calculateReport(options()))}catch(e){out.textContent=String(e)}};
  form.onsubmit=async e=>{e.preventDefault();try{check(f.title.value.trim(),'Введите название');await writers.report_save({name:f.title.value,options:options()});d.close()}catch(e){out.textContent=String(e)}}
 }
 writers.report_build_chart=async a=>{const r=reportBy(a.id);dialog(r.name,chart(await calculateReport(r.options)))};
 register(writers,'report_export_excel report_export_pdf',async(a,x,c,n)=>{
  const rows=await handlers.report_run(a);return output(a,c,n.endsWith('pdf')?'pdf':'xlsx',documentsAI.matrix(rows).map(r=>r.join(' · ')).join('\n'),rows)
 });
 // Производный индекс хранится только до закрытия профиля. Удалённые карточки
 // исключаем при каждом запросе, даже если на диске остался исходный документ.
 const index=new Map(),indexToken=x=>x.file?[x.hash,x.modified,x.size,x.filename,x.changed].join(':'):snapshot(x);
 async function buildIndex(rows,force=false){
  const failed=[];
  for(const x of rows){
   const key=indexToken(x);if(!force&&index.get(x.id)?.key===key&&!x.changed)continue;
   index.delete(x.id);
   try{
    if(x.file&&x.missing)throw Error('Файл недоступен');
    const text=body(x)+(x.file?'\n'+(await textOf(x.id)).slice(0,250000):'');
    if(!lookup(x.id)||lookup(x.id).trash||key!==indexToken(lookup(x.id)))continue;
    const tokens=words(text);index.set(x.id,{key,text,tokens});
   }catch(e){failed.push({id:x.id,error:String(e)})}
  }
  return {indexed:rows.length-failed.length,failed:failed.slice(0,40)}
 }
 function excerpt(x,q){
  const v=index.get(x.id),lower=norm(v.text),pos=Math.max(0,lower.indexOf(norm(q)));
  const at=pos||[...words(q)].map(w=>lower.indexOf(w)).find(i=>i>=0)||0;
  return {...title(x),source:x.id,excerpt:v.text.slice(Math.max(0,at-160),at+640)}
 }
 async function searchIndex(a,mode='text'){
  const rows=select(pick(a,['kind','cat','ids','tags'])),q=words(a.query);
  check(q.size,'Слишком короткий запрос');
  const info=await buildIndex(rows),available=rows.filter(x=>index.has(x.id));
  const result=available.map(x=>{
   const v=index.get(x.id),matches=[...q].filter(w=>v.tokens.has(w)).length;
   const rank=(norm(v.text).includes(norm(a.query))?1:0)+matches/q.size+(norm(x.title).includes(norm(a.query))?1:0);
   return {...excerpt(x,a.query),rank}
  });
  if(mode!=='text')await semantic(result,a.query,mode);
  return {...info,...page(result.filter(r=>r.rank>0).sort((a,b)=>b.rank-a.rank),a)}
 }
 handlers.knowledge_reindex=a=>buildIndex(select(a),true);
 handlers.data_fulltext_search=a=>searchIndex(a);
 function searchUI(){
  const d=dialog('Поиск по материалам','<label>Запрос<input name="query"></label><select name="mode"><option value="text">По словам</option><option value="semantic">По смыслу</option><option value="hybrid">Гибридный</option></select><button data-run>Найти</button><section></section>'),out=d.querySelector('section');
  d.querySelector('[data-run]').onclick=async()=>{
   try{
    out.textContent='Подготовка индекса…';
    const result=await searchIndex({query:d.querySelector('input').value},d.querySelector('select').value);
    out.innerHTML='<p>Совпадений · '+result.total+' · Не прочитано · '+result.failed.length+'</p>'+result.items.map((x,i)=>'<button data-item="'+i+'">'+esc(x.title)+'</button><p>'+esc(x.excerpt)+'</p>').join('');
    out.onclick=e=>{if(e.target.dataset.item!=null){d.close();objects.jump(result.items[+e.target.dataset.item].id).catch(err=>status(String(err),true))}}
   }catch(e){out.textContent=String(e)}
  }
 }
 // Локальная модель распределительной семантики. Строим разреженные векторы
 // контекстов по совместной встречаемости в окне ±4 слова. Веса PPMI неотрицательны.
 function semantic(rows,query,mode){
  const groups=['договор контракт соглашение','компьютер пк ноутбук','лицензия подписка продление','бэкап backup резервирование резервный','оплата платеж стоимость цена','срок дедлайн дата','ошибка сбой проблема неисправность','письмо почта email','инструкция руководство описание','встреча совещание собрание','сотрудник работник исполнитель','оборудование техника устройство'];
  const stem=w=>w.length<5?w:w.replace(/(иями|ами|ого|ому|ыми|ой|ая|ия|ые|ый|ий|ое|ах|ам|ов|ей|ом|ю|а|е|у|ы|и|я)$/,'');
  const dict=new Map();groups.forEach((g,i)=>g.split(' ').forEach(w=>dict.set(stem(w),'#'+i)));
  const tokenize=s=>(norm(s).match(/[\p{L}\d]{2,}/gu)||[]).filter(w=>!['для','что','как','или','на','об','из','по','за','это'].includes(w)).map(w=>dict.get(stem(w))||stem(w));
  const q=new Set(tokenize(query)),freq=new Map(),co=new Map(),targets=new Set(q);
  const docs=rows.map(r=>tokenize(index.get(r.id).text.slice(0,20000)));let total=0;
  const inc=(m,k)=>m.set(k,(m.get(k)||0)+1);
  for(const tokens of docs)for(const [i,t] of tokens.entries()){
   inc(freq,t);total++;if(q.has(t))tokens.slice(Math.max(0,i-8),i+9).forEach(w=>targets.add(w))
  }
  for(const tokens of docs)for(const [i,t] of tokens.entries())if(targets.has(t)){
   if(!co.has(t))co.set(t,new Map());
   for(let j=Math.max(i-4,0);j<=Math.min(i+4,tokens.length-1);j++)if(i!==j)inc(co.get(t),tokens[j])
  }
  const dot=(a,b)=>{let v=0;for(const [w,x] of a)v+=x*(b.get(w)||0);return v};
  const normalize=m=>{const len=Math.sqrt(dot(m,m))||1;for(const [k,v] of m)m.set(k,v/len)};
  for(const [w,vec] of co){for(const [k,v] of vec)vec.set(k,Math.max(0,Math.log(v*total/(8*freq.get(k)*freq.get(w)))));normalize(vec)}
  const score=new Map();
  for(const [t,v] of co)score.set(t,q.has(t)?1:Math.max(0,...[...q].map(w=>co.has(w)?dot(v,co.get(w))*.6:0)));
  rows.forEach((r,i)=>{
   const hits=[...new Set(docs[i])].map(w=>score.get(w)||0).filter(v=>v>.12).sort((a,b)=>b-a).slice(0,q.size);
   const sim=hits.reduce((s,v)=>s+v,0)/(q.size||1);
   r.rank=mode==='hybrid'?r.rank/3+sim:sim
  })
 }
 handlers.data_semantic_search=a=>searchIndex(a,'semantic');
 handlers.knowledge_search=a=>searchIndex(a,a.mode||'hybrid');
 // Ответы формирует выбранная модель. Для каждого фрагмента передаём источники,
 // а в диалоге превращаем UUID в локальный переход только для существующих карточек.
 register(handlers,'knowledge_answer knowledge_get_sources knowledge_extract_facts knowledge_find_conflicts knowledge_find_outdated knowledge_build_summary knowledge_build_article knowledge_build_faq knowledge_build_timeline knowledge_find_gaps',async(a,c,n)=>{
  const result=a.query?await searchIndex(a,'hybrid'):null;
  const rows=result?result.items.map(x=>find(x.id)):select(a);
  const items=rows.slice(0,20).map(x=>({...title(x),date:dayOf(x.modified),excerpt:result?excerpt(x,a.query).excerpt:body(x).slice(0,1500)}));
  if(n==='knowledge_find_outdated')return page(rows.filter(x=>dayOf(x.modified)<date(-(a.days||365))).map(title),a);
  if(n==='knowledge_get_sources')return rows.map(title);
  if(n==='knowledge_build_timeline')items.sort((a,b)=>a.date.localeCompare(b.date));
  const facts=items.flatMap(x=>x.excerpt.split(/[\n.;]/).map(s=>/^([^:=]{2,70})[:=]\s*(.+)$/.exec(s.trim())).filter(Boolean).map(m=>({source:x.id,key:norm(m[1]),value:m[2].trim()})));
  if(n==='knowledge_find_conflicts')return {candidates:Object.values(group(facts,x=>x.key)).filter(g=>new Set(g.map(v=>norm(v.value))).size>1),items};
  if(n==='knowledge_extract_facts')return {facts,items};
  if(n==='knowledge_find_gaps')return {incomplete:rows.filter(missing).map(title),items};
  if(a.options?.tasks)for(const t of tasks.filter(x=>!x.trash&&norm(x.name+' '+x.description).includes(norm(a.query))).slice(0,5))items.push({id:t.id,title:t.name,excerpt:t.description.slice(0,600),date:t.due});
  if(a.options?.mail&&c.box)for(const m of agenda.mail.entries().filter(x=>x.box===c.box&&x.folder!=='trash'&&norm(x.subject+' '+x.body).includes(norm(a.query))).slice(0,5))items.push({id:m.id,title:m.subject,excerpt:String(m.body||'').slice(0,600)});
  return {instruction:'Используй только подтверждённые фрагменты. Для каждого вывода указывай [[UUID]] источника. Уточни, каких сведений нет.',items,failed:result?.failed}
 });
 function citations(el,text){
  for(const id of new Set(Array.from(text.matchAll(/\[\[([0-9a-f-]{36})\]\]/gi),m=>m[1]))){
   const o=objects.catalog().find(x=>x.id===id);if(!o)continue;
   const b=document.createElement('button');b.textContent='↗ '+o.title;b.type='button';
   b.onclick=()=>objects.jump(id).catch(e=>status(String(e),true));el.append(b)
  }
 }
 function quality(a={}){
  const rows=select(a),issues=[],keys=new Set(rows.map(x=>x.id));
  const add=(x,reason)=>issues.push({...title(x),reason});
  for(const x of rows){
   if(missing(x))add(x,x.file?'Файл недоступен':'Неполная карточка');
   if(x.file&&x.changed)add(x,'Изменён на диске');
   if(!cats.some(c=>c.id===x.cat)||x.cat===cats[0]?.id)add(x,'Нет отдельной категории');
   if(x.service&&x.renew&&x.renew<=date(30))add(x,'Продление · '+x.renew);
   if(x.custom)for(const [k,v] of Object.entries(safe(x).values))if(validDate(v)&&v<=date(30)&&/срок|гарант|лиценз|окончан|продлен/i.test(k))add(x,k+' · '+v);
   if(dayOf(x.modified)<date(-(a.days||365)))add(x,'Давно не обновлялось');
   if(!objects.related(x.id).size)add(x,'Нет связей')
  }
  for(const g of duplicates(rows))for(const x of g.slice(1))add(find(x.id),'Возможный дубль · '+g[0].title);
  for(const e of handlers.link_check_integrity())for(const k of [e.a,e.b])if(keys.has(k))add(find(k),'Недоступная связь');
  for(const v of handlers.record_validate({}))if(keys.has(v.id))add(find(v.id),v.error);
  return issues
 }
 handlers.quality_check=a=>page(quality(a),a);
 function qualityUI(){
  const issues=quality(),d=dialog('Качество данных','<p>Замечаний · '+issues.length+'</p><label>Переместить отмеченные материалы<select>'+catOptions()+'</select></label><button data-move>Переместить выбранные</button><button data-refresh>Проверить заново</button><p data-result></p>'+issues.map((v,i)=>'<div class="row"><input type="checkbox" value="'+i+'"><button data-open="'+i+'">'+esc(v.title)+'</button><span>'+esc(v.reason)+'</span></div>').join(''));
  d.querySelector('[data-refresh]').onclick=async()=>{await notes.refresh();d.close();qualityUI()};
  d.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>{d.close();notes.open(issues[+b.dataset.open].id)});
  d.querySelector('[data-move]').onclick=async()=>{
   const ids=[...d.querySelectorAll('input:checked')].map(v=>issues[+v.value].id);
   if(!ids.length)return;
   try{const items=steps('data_move_many',{ids,cat:d.querySelector('select').value},{});d.querySelector('[data-result]').textContent=await work.execute(items,new Set(),true,[])}
   catch(e){d.querySelector('[data-result]').textContent=String(e)}
  }
 }
 writers.quality_show=()=>qualityUI();
 const triggers={dataNote:'Новая заметка',dataEdit:'Изменение заметки',dataFile:'Добавлен файл',dataRecord:'Создана запись',dataField:'Изменён реквизит',dataDuplicate:'Найден дубликат',dataDate:'Приближается дата',dataRenew:'Продление сервиса',dataCategory:'Добавление в категорию',dataMissing:'Файл отсутствует'};
 function watch(j,before){
  const rows=select({}),next=new Map(),ids=[];
  const repeated=j.mode==='dataDuplicate'?new Set(duplicates(rows).flat().map(x=>x.id)):new Set();
  for(const x of rows){
   const o=safe(x),value=o.values?.[j.field]??o[j.field],old=before?.get(x.id);
   const item={revision:x.revision,cat:x.cat,field:json(value)};
   const day=j.mode==='dataRenew'?o.renew:value;
   const hit=({dataNote:!old&&kind(x)==='note',dataEdit:old&&x.revision!==old.revision&&kind(x)==='note',dataFile:!old&&x.file,dataRecord:!old&&x.custom,dataField:old&&j.field&&item.field!==old.field,dataDuplicate:repeated.has(x.id),dataRenew:x.service&&day&&day>=date()&&day<=date(+j.days),dataDate:validDate(day)&&day>=date()&&day<=date(+j.days),dataCategory:x.cat===j.category&&old?.cat!==x.cat,dataMissing:x.file&&x.missing})[j.mode];
   item.active=!!hit;
   if(before&&hit&&(!old?.active||['dataField','dataEdit'].includes(j.mode)))ids.push(x.id);
   next.set(x.id,item)
  }
  return {next,ids}
 }
 // В журнал попадают только названия, UUID и состояние. Снимки для отмены
 // остаются в текущем сеансе. Отмена не должна затирать ручные правки.
 const rollbacks=new Map(),failures=new Map();
 function keepUndo(key,n,id,old){
  const current=lookup(id);if(!current||!n.match(/^(note_|record_|file_|import_|export_|data_move_many)/)||['note_save_template','note_link','note_pin','note_split','record_merge'].includes(n))return;
  const before=old?.id===id?old:null,after=snapshot(current);
  if(current.service&&n!=='data_move_many')return;
  rollbacks.set(key,{after,id,run:async()=>{
   const x=find(id);
   if(x.file)return invoke('change_file',{id,name:before?.filename||x.filename,cat:before?.cat||x.cat,trash:before?!!before.trash:true,label:before?.label||''}).then(()=>notes.refresh());
   if(x.custom){
    const row=pick(before||x,['id','title','type','cat','values','created','modified','trash']);
    if(!before)row.trash=true;else validateItem(schema(x.type),row,records.list());
    return records.put(row)
   }
   if(x.service)return services.updatePublic(id,{cat:before.cat});
   return writeNote(before?{...before,revision:x.revision}:{...x,trash:true})
  }});
  if(rollbacks.size>100)rollbacks.delete(rollbacks.keys().next().value)
 }
 async function undoEntry(key){
  const entry=check(rollbacks.get(key),'Отмена недоступна');
  check(snapshot(find(entry.id))===entry.after,'Затронутый объект изменился');
  await entry.run();rollbacks.delete(key);
  await store({log:db.log.map(r=>r.key===key?{...r,status:'Отменено'}:r)})
 }
 handlers.journal_list=a=>page(db.log.map(r=>({...r,canUndo:rollbacks.has(r.key)})),a);
 writers.journal_undo=a=>undoEntry(a.key);
 expanders.journal_undo_many=(a,c)=>db.log.filter(r=>a.ids.includes(r.key)&&rollbacks.has(r.key)).map(r=>({tool:'journal_undo',data:true,a:{key:r.key},label:'Отменить · '+r.title+' · '+r.tool,category:c.category}));
 async function failed(s,e){
  if(!s.data)return;
  const key=uid();
  if(!s.ref&&!s.needs?.length&&!s.origin&&!s.tool.startsWith('journal_')&&!String(e).includes('Шаг выполнен')&&!['note_split','record_merge'].includes(s.tool)){
   failures.set(key,clone(s));if(failures.size>100)failures.delete(failures.keys().next().value)
  }
  await store({log:[{key,status:'Ошибка',id:s.a.id,title:s.label,tool:s.tool,at:now()},...db.log].slice(0,1000)})
 }
 function journalUI(){
  const entries=db.log.slice(0,150);
  const el=dialog('Журнал данных','<button data-undo>Отменить отмеченные</button><button data-retry>Повторить отмеченные ошибки</button><p data-result></p>'+entries.map((r,i)=>'<label class="personCheck"><input type="checkbox" value="'+i+'" '+(rollbacks.has(r.key)||failures.has(r.key)?'':'disabled')+'>'+esc([stamp(r.at),r.status||'Выполнено',r.title,r.tool].join(' · '))+'</label>').join(''));
  const run=async retry=>{
   const results=[];
   for(const v of el.querySelectorAll('input:checked')){
    const r=entries[+v.value];
    try{
     if(retry){
      const step=failures.get(r.key);if(!step)continue;
      check(assistant.allowed(step.permission||step.tool),'Инструмент отключён');
      await apply(step,new Map());failures.delete(r.key)
     }else if(rollbacks.has(r.key))await undoEntry(r.key);else continue;
     v.disabled=true;v.checked=false;results.push(r.title+' · готово')
    }catch(e){results.push(r.title+' · '+e)}
   }
   el.querySelector('[data-result]').textContent=results.join('\n')
  };
  el.querySelector('[data-undo]').onclick=()=>run(false);el.querySelector('[data-retry]').onclick=()=>run(true)
 }
 // Изолированный профиль --self-test. Проверяем результат повторным чтением созданных документов.
 async function test(){
  const ctx={category:cats[0].id,scope:[]},name='Данные '+uid().slice(0,8),specs=(await invoke('ai_tools')).filter(t=>t.section?.startsWith('Данные ·'));
  for(const t of specs){
   const code=t.name;
   check(owns(code)&&((t.reading?handlers:writers)[code]||expanders[code]||code.startsWith('data_')),'Нет обработчика '+code)
  }
  check(specs.length>=206,'Каталог данных');
  check(!json(safe({id:'s',service:true,title:'Тест',accounts:[{login:'HIDDEN'}]})).includes('HIDDEN'),'Утечка учётной записи');
  const definition={name,records:[{label:'Номер',kind:'auto'},{label:'Код',kind:'text',unique:true},{label:'Цена',kind:'number'},{label:'Кол',kind:'number'},{label:'Итого',kind:'formula',formula:'[Цена] * [Кол]'}]};
  const plan=await work.prepare('pim_plan',{actions:[{tool:'record_create_type',ref:'schema',args:definition},{tool:'record_create',args:{type:'$schema',title:name,values:{'Код':'A','Цена':12.5,'Кол':2}}}]},ctx);
  const report=await work.execute(plan.steps,new Set(),true,[]);
  const item=all().find(x=>x.title===name&&x.custom);
  check(item&&safe(item).values['Итого']===25,'Тип записи · '+report);
  let duplicate=false;
  try{recordEdit({title:'Дубль',type:item.type,values:{'Код':'A'}},null,ctx.category,'record_create')}catch{duplicate=true}
  check(duplicate,'Уникальность');
  const totals=await calculateReport({type:item.type,field:'Итого'});check(+totals[0].sum===25,'Итоги');
  const run=async(n,a)=>apply(steps(n,a,ctx)[0],new Map());
  const doc=await run('file_create_docx',{name,text:'Договор № 123'});
  check((await textOf(doc.id)).includes('Договор № 123'),'DOCX');
  const rows=[{'Код':'Б-1','Цена':12.5,'Название':'Перенос'}];
  const book=await run('file_create_xlsx',{name,records:rows}),grid=await sourceRows(book.id);
  check(grid[0]['Код']==='Б-1'&&+grid[0]['Цена']===12.5,'Excel');
  const sheets=await handlers.file_read({id:book.id,sheets:true},ctx,'file_read');
  check(sheets.sheets?.[0]==='PIM','Листы Excel');
  const cells=await handlers.file_read({id:book.id,sheet:'PIM',range:'B2:C2'},ctx,'file_read');
  check(cells.rows?.[0].join('|')==='12.5|Перенос','Диапазон Excel');
  const tooLarge=await disk(book.id,'read:{"range":"A1:Z1000"}');
  check(tooLarge.error?.includes('2000'),'Лимит диапазона');
  const imp=await work.prepare('import_from_excel',{id:book.id,type:item.type},ctx);
  check(imp.steps[0].a.title==='Перенос'&&review(imp.steps[0]).includes('data-map'),'Импорт');
  const csv=parseCsv(documentsAI.render('csv','',[{a:'один;два',b:'три\nчетыре'}]));check(csv[1][1]==='три\nчетыре','CSV');
  const pdf=await run('file_create_pdf',{name,text:'TEST 12345'});
  check(pdf.size>5000,'PDF');
  const recognized=await disk(pdf.id,'ocr:1');check(recognized.includes('12345'),'OCR · '+recognized);
  const auto=await disk(pdf.id,'read:{}');
  check(auto.method==='pdf_ocr'&&auto.text.includes('12345'),'Авто OCR PDF · '+JSON.stringify(auto));
  const sample=document.createElement('canvas');sample.width=540;sample.height=140;
  const pen=sample.getContext('2d');pen.fillStyle='white';pen.fillRect(0,0,540,140);pen.fillStyle='black';pen.font='52px Arial';pen.fillText('TEST 12345',25,90);
  for(const type of ['jpeg','png']){
   const bytes=decode64(sample.toDataURL('image/'+type).split(',')[1]);
   const image=await invoke('read_image',bytes);
   check(image.method==='ocr'&&image.text.includes('12345'),'OCR '+type+' · '+JSON.stringify(image))
  }
  const n=await run('note_create',{title:name,text:'Контракт'});
  await run('note_append',{id:n.id,text:'Оплата'});
  check((await versions(n.id)).length===1,'Редакция заметки');
  const stale=steps('note_append',{id:n.id,text:'Лишний пункт'},ctx)[0];
  await undoEntry(db.log[0].key);
  let stopped=false;try{await apply(stale,new Map())}catch{stopped=true}check(stopped,'Устаревший план');
  check(!plain(note(n.id).body).includes('Оплата'),'Отмена');
  const answers=await searchIndex({query:'договор',ids:[n.id]},'semantic');check(answers.total===1,'Поиск по смыслу');
  await writers.link_create({id:n.id,target:item.id,relation:'Основание'});
  check(handlers.link_find_path({id:n.id,target:item.id}).length===2,'Граф связей')
 }
 // Действия в карточке не требуют подключения модели.
 function toolsFor(x,host){
  const bar=document.createElement('div');bar.className='buttons';host.prepend(bar);
  const add=(name,open)=>{const b=document.createElement('button');b.type='button';b.textContent=name;bar.append(b);b.onclick=open};
  const tags=db?.tags[x.id]||[];
  add(tags.length?'Метки · '+tags.join(', '):'＋ Метки',()=>agenda.modal('Метки','<label>Через запятую<input name="tags" value="'+esc(tags.join(', '))+'"></label><p>'+esc(labels().join(' · '))+'</p>',async v=>{
   const values=[...new Set(v.tags.split(',').map(t=>t.trim()).filter(Boolean))];
   await store({tags:{...db.tags,[x.id]:values}});notes.render()
  }));
  if(x.file&&/\.(csv|json|xls|xlsx|ods)$/i.test(x.filename))add('Импорт',async()=>{
   try{
    check(records.schemas().length,'Создайте тип записи в настройках данных');
    const data=await sourceRows(x.id),keys=Object.keys(data[0]);
    const form=agenda.modal('Импорт · '+x.filename,'<select name="type">'+records.schemas().map(t=>'<option value="'+t.id+'">'+esc(t.name)+'</option>').join('')+'</select><section></section><p>Первые 40 строк. Создаются только новые записи.</p><div class="importRows"></div>',async v=>{
     const mapping=Object.fromEntries(keys.map((k,i)=>[k,v['f'+i]]));
     const plan=await imports({steps:steps('import_create_records',{type:v.type,mapping,id:x.id,cat:x.cat},{category:x.cat})});
     const ids=new Set(new FormData(form).getAll('index').map(Number));check(ids.size,'Выберите строки');
     const report=await work.execute(plan.steps,ids,false,[]);
     setTimeout(()=>dialog('Итог импорта','<pre>'+esc(report)+'</pre>'),0)
    },'Создать выбранные записи');
    form.elements.type.onchange=()=>{
     const t=schema(form.elements.type.value),mapping=mapFields(t,keys);
     form.querySelector('section').innerHTML=keys.map((k,i)=>'<label>'+esc(k)+'<select name="f'+i+'">'+['','title',...t.fields.map(f=>f.label)].map(v=>'<option value="'+esc(v)+'" '+(mapping[k]===v?'selected':'')+'>'+esc(v==='title'?'Название':v||'Пропустить')+'</option>').join('')+'</select></label>').join('')
    };
    form.elements.type.onchange();
    form.querySelector('.importRows').innerHTML=data.slice(0,40).map((v,i)=>'<label class="personCheck"><input type="checkbox" name="index" checked value="'+i+'">'+esc(Object.values(v).join(' · '))+'</label>').join('')
   }catch(e){status(String(e),true)}
  });
  if(x.service&&x.links?.length)add('Карта зависимостей',()=>{
   const visited=new Set(),walk=(node,depth)=>{
    if(visited.has(node.id)||depth>32)return '';visited.add(node.id);
    return '<li>'+esc(node.title)+'<ul>'+(node.links||[]).map(lookup).filter(Boolean).map(y=>walk(y,depth+1)).join('')+'</ul></li>'
   };
   dialog('Зависимости','<ul>'+walk(x,0)+'</ul>')
  });
  if(kind(x)!=='note')return;
  add('Чек-лист',()=>agenda.modal('Добавить пункты','<label>По одному на строку<textarea name="items" required></textarea></label>',v=>writers.note_add_checklist({id:x.id,items:v.items.split('\n').filter(Boolean)})));
  add('Таблица',()=>agenda.modal('Вставить таблицу','<label>Первая строка — заголовки. Разделитель — точка с запятой или табуляция<textarea name="table" required></textarea></label>',v=>{
   const [keys,...rows]=parseCsv(v.table);check(rows.length&&new Set(keys).size===keys.length,'Укажите заголовки и строки');
   return writers.note_add_table({id:x.id,records:rows.map(r=>Object.fromEntries(keys.map((k,i)=>[k,r[i]||''])))})
  }));
  add('Сохранить шаблон',()=>agenda.modal('Новый шаблон','<label>Название<input name="name" required value="'+esc(x.title)+'"></label>',v=>writers.note_save_template({id:x.id,name:v.name})));
  if(db?.templates.length)add('Из шаблона',()=>agenda.modal('Новая заметка','<label>Шаблон<select name="name">'+db.templates.map(t=>'<option>'+esc(t.name)+'</option>').join('')+'</select></label><label>Заголовок<input name="title" required></label><label>Подстановки, по строке «поле=значение»<textarea name="values"></textarea></label>',v=>writers.note_from_template({...v,values:Object.fromEntries(v.values.split('\n').filter(s=>s.includes('=')).map(s=>[s.slice(0,s.indexOf('=')).trim(),s.slice(s.indexOf('=')+1)]))},null,x.cat)))
 }
 // Не объединяем суммы в разных валютах и с разными периодами оплаты.
 async function serviceCosts(rows){
  const values=[],unparsed=[];
  for(const x of rows){
   const parts=/^(-?\d+(?:[.,]\d+)?)\s*([a-zа-я]{3}|₽|\$|€)$/iu.exec(String(x.cost||'').trim());
   if(!parts){unparsed.push(x.id);continue}
   values.push({value:parts[1],group:parts[2].toUpperCase(),column:x.period||'Без периода'})
  }
  return {totals:await invoke('library_totals',{rows:values}),unparsed,items:rows.map(x=>({...title(x),cost:x.cost,period:x.period,payments:ops(x.id).filter(o=>o.kind==='payment')}))}
 }
 // Расширения каталога
 return {tags:id=>db?.tags[id]||[],toolsFor,test,failed,watch,triggers,citations,imports,relations,showGraph,refs,controls,showValue,validateSchema,validateItem,servicePanel,pinned,decorate,history,owns,init,steps,review,read,apply}
})();
