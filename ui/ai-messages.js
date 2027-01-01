'use strict';
// Снимок хранит адрес маршрута и служебные поля для проверки при подтверждении.
// Модели отдаём только явно перечисленные поля и короткие страницы.
function aiMessagePage(rows,a,size=10){
 const offset=a.offset||0,items=rows.slice(offset,offset+size);
 return {total:rows.length,items,next:offset+items.length<rows.length?offset+items.length:null}
}
function aiMessageCard(m,position=0,size=240){
 const {id,at,peer,author,channel,incoming,queued,unread,text}=m,end=position+size;
 return {id,at,local:stamp(at),peer,author,channel,incoming,queued,unread,linked:!!m.linked,attachments:m.parts?.length||0,
  text:text.slice(position,end),nextPosition:text.length>end?end:null}
}
function aiMessageById(rows,id){
 const m=rows.find(m=>m.id===id);
 if(!m)throw Error('Сообщение недоступно. Повторите поиск.');
 return m
}
function aiMessageIds(ids,max){
 if(!Array.isArray(ids)||!ids.length||ids.length>max||new Set(ids).size!==ids.length)throw Error('Укажите от 1 до '+max+' разных идентификаторов');
 return ids
}
function aiReadMessages(rows,a,n='message_search'){
 const day=t=>{const d=new Date(t*1000);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')};
 for(const value of [a.since,a.until])if(value&&(!/^\d{4}-\d\d-\d\d$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value))throw Error('Нужны даты ГГГГ-ММ-ДД');
 if(a.since&&a.until&&a.since>a.until)throw Error('Проверьте период');
 if(a.offset<0||a.position<0)throw Error('Смещение не может быть отрицательным');
 if(n==='message_read')return aiMessageCard(aiMessageById(rows,a.id),a.position,3000);
 if(n==='message_read_many')return aiMessageIds(a.ids,10).map(id=>aiMessageCard(aiMessageById(rows,id),0,650));
 const q=a.query?.trim().toLowerCase(),files=n==='message_list_attachments';
 const thread=['message_thread','message_context'].includes(n)?aiMessageById(rows,a.id).thread:null;
 const waiting=aiAwaiting(rows);
 // Ответ за пределами выбранного периода тоже закрывает ожидание ответа.
 const matches=m=>(!thread?(!a.id||m.id===a.id):m.thread===thread)&&
  (!a.channel||m.channel===a.channel)&&(!a.peer||m.peer?.toLowerCase().includes(a.peer.toLowerCase()))&&
  (!a.since||day(m.at)>=a.since)&&(!a.until||day(m.at)<=a.until)&&
  (a.incoming==null||m.incoming===a.incoming)&&(a.unread==null||!!m.unread===a.unread)&&
  (a.attachments==null||!!m.parts?.length===a.attachments)&&(!a.awaiting||waiting.has(m.id))&&
  (!q||files||[m.peer,m.author,m.text].join(' ').toLowerCase().includes(q));
 let found=rows.filter(matches).sort((a,b)=>b.at-a.at||String(b.id).localeCompare(String(a.id),undefined,{numeric:true}));
 if(n==='message_context'){
  const i=found.findIndex(m=>m.id===a.id);
  return {anchor:a.id,items:found.slice(Math.max(0,i-4),i+5).reverse().map(m=>aiMessageCard(m))}
 }
 if(files)return aiMessagePage(found.flatMap(m=>(m.parts||[]).filter(p=>!q||p.name?.toLowerCase().includes(q))
  .map(p=>({id:m.id,peer:m.peer,channel:m.channel,part:p.id,name:p.name,size:p.size,local:!!p.id}))),a);
 if(n==='message_statistics'||n==='message_list_threads'){
  const groups=new Map(),channels=new Map();
  for(const m of found){
   if(!groups.has(m.thread))groups.set(m.thread,{latest:aiMessageCard(m,0,90),count:0,unread:0,awaiting:false});
   const group=groups.get(m.thread);
   group.count++;if(m.unread)group.unread++;if(waiting.has(m.id))group.awaiting=true;
   channels.set(m.channel,(channels.get(m.channel)||0)+1)
  }
  if(n==='message_list_threads')return aiMessagePage([...groups.values()],a);
  return {total:found.length,threads:groups.size,channels:Object.fromEntries(channels),incoming:found.filter(m=>m.incoming).length,
   queued:found.filter(m=>m.queued).length,unread:found.filter(m=>m.unread).length,awaiting:found.filter(m=>waiting.has(m.id)).length}
 }
 if(n==='message_find_duplicates'){
  const groups=new Map();
  for(const m of found){
   const text=m.text.trim().toLowerCase().replace(/\s+/gu,' ');if(!text)continue;
   const key=JSON.stringify([m.thread,m.incoming,m.author,text]);
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(m)
  }
  return aiMessagePage([...groups.values()].filter(g=>g.length>1).map(g=>({count:g.length,latest:aiMessageCard(g[0]),ids:g.slice(0,10).map(m=>m.id)})),a)
 }
 const filter={
  message_unread:m=>m.incoming&&m.unread,
  message_unanswered:m=>waiting.has(m.id),
  message_questions:m=>m.incoming&&/\?|пожалуйста|прошу|пришлите|уточните|подскажите|нужно ли|можете ли/iu.test(m.text),
  message_promises:m=>!m.incoming&&!m.queued&&/обеща|сделаю|пришлю|отправлю|подготовлю|перезвоню|проверю|сообщу|вернусь|возьму|договорились|оплачу|уточню/iu.test(m.text)
 }[n];
 if(filter)found=found.filter(filter);
 const page=aiMessagePage(found,a);
 page.items=page.items.map(m=>aiMessageCard(m,thread?0:a.position||0,a.id&&!thread?3000:240));
 return page
}

// Каждое сообщение выводится отдельной строкой. Даже массовое действие можно подтвердить выборочно.
function aiMessageSteps(tool,args,ctx){
 if(!aiMessageRows||!$('aiMessages').checked||aiMessageSession!==desk.messageSource())throw Error('Проверьте доступ к переписке');
 const ids=args.ids?aiMessageIds(args.ids,40):[args.id];
 return ids.map(id=>{
  const m=aiMessageById(aiMessageRows,id),a={...args,id};delete a.ids;
  const source=[m.peer,m.author,m.channel,stamp(m.at)].filter(Boolean).join(' · ');
  const status=tool.startsWith('message_mark_');
  if(status&&(m.internal||!m.incoming||!!m.unread===(tool==='message_mark_unread')))throw Error('Для смены отметки выберите локальные входящие с противоположным статусом');
  if(tool==='message_draft_reply'&&(!m.incoming||m.hasDraft))throw Error('Выберите входящее без существующего черновика');
  if(m.linked&&['message_task','message_create_tasks'].includes(tool))throw Error('Сообщение уже связано с задачей');
  if(tool==='message_create_tasks')a.name=m.text.trim().slice(0,100)||'Сообщение от '+m.peer;
  if(['message_task','message_create_tasks'].includes(tool))a.description??=m.text.slice(0,2000);
  if(['message_note','message_event'].includes(tool))a.text??=m.text.slice(0,2000);
  if(a.priority!=null&&![0,1,2].includes(a.priority))throw Error('Приоритет от 0 до 2');
  const label=source+' · '+m.text.slice(0,130)+(status||tool==='message_draft_reply'?'':' · '+catName(ctx.category));
  return {tool,a,category:ctx.category,label,message:{id,source,session:aiMessageSession,thread:m.thread,at:m.at,text:m.text,unread:m.unread,incoming:m.incoming}}
 })
}
// При смене аккаунта, маршрута или текста устаревшее предложение нельзя применить.
function aiCheckMessage(s){
 const ref=s.message;
 if(!$('aiMessages').checked||ref.session!==desk.messageSource()||ref.session!==aiMessageSession)throw Error('Сменился доступ к сообщениям');
 const m=aiMessageById(desk.aiMessages(),ref.id);
 if(s.a.id!==ref.id||['thread','at','text','incoming'].some(k=>ref[k]!==m[k])||s.tool.startsWith('message_mark_')&&m.unread!==ref.unread)throw Error('Сообщение изменилось. Повторите поиск.');
 if(m.linked&&['message_task','message_create_tasks'].includes(s.tool))throw Error('Сообщение уже связано с задачей');
 if(s.tool==='message_draft_reply'&&(!s.a.text.trim()||s.a.text.length>8000||m.hasDraft))throw Error('Нужен ответ до 8000 символов и пустое поле черновика');
 return m
}
