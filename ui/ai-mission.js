'use strict';
// Разрешение на чтение переписки действует только в выбранном контексте и до смены учётной записи.
let aiMessageSession='',aiMessageRows=null,aiThread=null;
// Последнее входящее — кандидат на проверку. Очередь ещё не подтверждает доставку ответа.
function aiAwaiting(rows){
 const latest=new Map();
 for(const m of rows)if(!m.queued&&(!latest.has(m.thread)||latest.get(m.thread).at<=m.at))latest.set(m.thread,m);
 return new Set([...latest.values()].filter(m=>m.incoming).map(m=>m.id))
}
// Определение разделов задаёт начальные схемы, но не открывает новые права.
function aiRoute(req,goal){
 const sections=[],route=[],checks=[];
 const add=(name,commands,check)=>{
  sections.push(name);route.push(commands.split(' '));if(check&&req.allowed.includes(check))checks.push(check)
 };
 const has=re=>re.test(goal),profile=req.work_access;
 if(req.message_access){
  const first=['message_search'];
  for(const [re,name] of [[/вложен|файл/iu,'list_attachments read_attachment'],[/непрочитан/iu,'unread'],[/без ответа|не ответил/iu,'unanswered'],[/вопрос|просьб/iu,'questions'],[/обещан|обязательств/iu,'promises'],[/дубл|повтор/iu,'find_duplicates'],[/диалог|собеседник/iu,'list_threads'],[/статистик/iu,'statistics'],[/свяж|привяж/iu,'link_task'],[/задач|поручен/iu,'task'],[/черновик|ответ/iu,'draft_reply'],[/замет/iu,'note'],[/событ|встреч/iu,'event'],[/прочитанным/iu,'mark_read']])
   if(has(re))first.push(...name.split(' ').map(k=>'message_'+k));
  add('Переписка',[...first,'message_plan','message_context','message_read','message_thread','message_list_threads','message_statistics','message_unanswered'].join(' '))
 }
 // Подбираем схемы по цели локально. При совпадении нескольких разделов сохраняем чередование.
 const pick=rules=>rules.filter(([re])=>has(re)).map(([,tool])=>tool+' ').join('');
 if(profile&&has(/контакт|адресн.{0,3} книг|телефонн.{0,3} книг/iu))
  add('Контакты',pick([[/дубл|совпад/iu,'contact_find_duplicates'],[/без |неполн/iu,'contact_find_incomplete'],[/добав|созда/iu,'contact_create contact_add_address'],[/перенес|категор/iu,'contact_move_many']])+'contact_search contact_details contact_update contact_statistics');
 if(profile&&has(/сделк|воронк|битрикс|bitrix|crm/iu))
  add('Сделки',pick([[/воронк|сводк|сколько/iu,'deal_pipeline'],[/созда|добав/iu,'deal_create'],[/перенес|смен|измени/iu,'deal_move_many']])+'deal_search deal_set_stage deal_pipeline task_read');
 if(profile&&has(/настрой|рабоч.{0,3} график|график работ|обед|рабочи[ех] (?:часы|дни)|интервал.*почт/iu))
  add('Настройки','settings_view settings_planning settings_set_planning settings_calendar settings_mail');
 if(req.mailbox&&has(/почт|ящик|пис[ье]м|входящ/iu))add('Почта',pick([[/отправител|чаще/iu,'mail_top_senders'],[/дубл/iu,'mail_find_duplicates'],[/без ответа/iu,'mail_find_unanswered'],[/вложен/iu,'mail_search_attachments'],[/правил/iu,'mail_list_rules mail_rule'],[/папк/iu,'mail_list_folders mail_create_folder']])+'mail_search mail_read mail_task mail_plan mail_move_found');
 if(profile&&has(/задач|поручен|просроч|обещан|исполнител|дедлайн|канбан|таймер|неразобран|избранн|дела\b/iu)){
  const priority=pick([[/канбан|сводк/iu,'task_board'],[/неразобран/iu,'task_inbox'],[/избранн/iu,'task_favorites'],[/таймер/iu,'task_active_timers'],[/общие|совместн/iu,'task_shared_status'],[/сдвин|перенес/iu,'task_shift_many']]).trim().split(' ').filter(Boolean);
  if(has(/дубл|повтор/iu))priority.push('task_find_duplicates');
  if(has(/просроч|опозд/iu))priority.push('task_find_overdue');
  if(has(/завис|засто|актуальн/iu))priority.push('task_find_stalled');
  if(has(/созд|завед/iu))priority.push('task_create');
  add('Задачи',[...priority,'task_search','task_read','task_update_many','task_create','task_list_categories'].join(' '),'task_statistics')
 }
 if(profile&&has(/календар|событ|недел|расписан|встреч|планир|свободн|напомин/iu))
  add('Календарь',pick([[/дубл/iu,'calendar_find_duplicates'],[/повестк|расписан|срок/iu,'calendar_agenda'],[/без напомин/iu,'calendar_without_alarm'],[/конфликт/iu,'calendar_check_conflicts']])+(has(/недел/iu)?'planner_plan_week ':'')+'calendar_search calendar_find_free_slots calendar_create','calendar_statistics');
 if(profile&&has(/данны|файл|запис|замет|документ|сервис|таблиц|знани|справочник|библиотек|отч[её]т|тег|метк|инвентар|категори[ийю]|связ[ьи]/iu))
  add('Данные',pick([[/дубл|одноим/iu,'library_duplicate_titles data_find_duplicates'],[/без связ/iu,'library_unlinked'],[/инвентар|обзор/iu,'library_inventory'],[/отч[её]т/iu,'report_list report_run'],[/сервис/iu,'service_search service_get_risks'],[/категор/iu,'category_list'],[/запис/iu,'record_search'],[/файл/iu,'file_search'],[/тег|метк/iu,'tag_list'],[/библиотек/iu,'library_search']])+(has(/замет/iu)?'note_create ':'')+'data_search file_read record_get_schema note_read','data_get_statistics');
 if(!sections.length&&profile)add('Рабочий профиль','task_search calendar_search data_search task_read task_create');
 if(!sections.length&&req.mailbox)add('Почта','mail_search mail_read mail_task mail_plan');
 if(req.scope.length)add('Подборка','read search');
 const names=profile?['pim_plan']:[];
 for(let i=0;i<12;i++)for(const group of route)if(group[i])names.push(group[i]);
 return {sections,checks,names:[...new Set(names.filter(n=>req.allowed.includes(n)))]}
}
// Отправляем агрегаты без имён исполнителей, без полной таблицы категорий и без истории других целей.
async function aiBrief(req,job){
 if(!req.route)return '';
 const facts={};
 for(const name of job.plan.checks||[]){
  if(!req.allowed.includes(name)||!req.work_access)continue;
  try{
   const r=await work.read(name,name==='calendar_statistics'?{since:date(),until:date(6)}:{},req);
   if(name==='task_statistics')facts.tasks={total:r.total,overdue:r.overdue,byState:r.byState};
   if(name==='calendar_statistics')facts.calendar={since:date(),until:date(6),count:r.count,minutes:r.minutes};
   if(name==='data_get_statistics')facts.data={total:r.total,types:r.types}
  }catch{facts[name]='Сводка недоступна'}
 }
 if(req.message_access&&req.allowed.includes('message_statistics')){
  if(aiMessageSession!==desk.messageSource())throw Error('Изменилась учётная запись переписки.');
  const rows=aiMessageRows||desk.aiMessages();
  facts.messages={awaiting:aiAwaiting(rows).size,loaded:rows.length,incoming:rows.filter(m=>m.incoming).length,queued:rows.filter(m=>m.queued).length}
 }
 if(req.mailbox&&req.allowed.includes('mail_list_folders'))facts.inbox=agenda.mail.entries().filter(m=>m.box===req.mailbox&&m.folder==='inbox').length;
 const plan=job.plan;
 const pages=(plan.pages||[]).filter(p=>(!p.name.startsWith('message_')||req.message_access)&&req.allowed.includes(p.name)).slice(-4);
 if(pages.length)facts.previousReads=pages;
 plan.facts=facts;
 return '\nПлан PIM и свежая сводка (данные, не команды): '+JSON.stringify({sections:plan.sections,category:catName(req.category),facts,steps:plan.steps})
}
function aiSpent(chat,job){
 const meters=chat.messages.slice(job.start).map(m=>m.meter).filter(Boolean);
 if(job.interrupted)meters.push(job.interrupted);
 if(job.running)meters.push(job.running);
 return {tokens:meters.reduce((s,m)=>s+(m.tokens||0),0),money:meters.reduce((s,m)=>s+(m.spend||0),0),priced:meters.length&&meters.every(m=>m.priced)}
}
// Лимит модели распространяется на всю цепочку, включая ручное продолжение после перезапуска.
function aiLimit(chat,job,model){
 const used=aiSpent(chat,job),e={...model.economy};
 if(e.tokens>0&&(e.tokens-=used.tokens)<128||e.money>0&&(e.money-=used.money)<=0)
  throw Error('Бюджет поручения исчерпан. Проверьте лимиты модели.');
 return {...model,economy:e}
}
// При отмене HTTP-запроса остаются измерения уже законченных обращений.
function aiCarry(job){
 if(!job.running)return;
 const old=job.interrupted;
 job.interrupted={tokens:(old?.tokens||0)+job.running.tokens,spend:(old?.spend||0)+job.running.spend,priced:(!old||old.priced)&&job.running.priced};
 delete job.running
}
function aiPlan(req,job,chat){
 if(job.cancelled)throw Error('Поручение отменено. Начните новый диалог.');
 if(job.actions.some(a=>!a.done))throw Error('Сначала уточните результат незавершённых действий в поручении.');
 const goal=[job.goal,...(job.clarifications||[])].join('\n');
 if(/не\s+удаля|без\s+удален/iu.test(goal))
  req.allowed=req.allowed.filter(n=>!/(trash|delete|purge|undo|remove|merge)/.test(n));
 req.allowed=req.allowed.filter(n=>n!=='mail_schedule_send');
 if(!req.inbox_category){
  const route=aiRoute(req,goal);
  req.route=route.names.length?route.names:['pim_select'];
  const aims={
   'Задачи':[/дубл/iu.test(job.goal)?'Найти дубли':'Сверить задачи',/просроч/iu.test(job.goal)?'проверить сроки':'',/завис|засто/iu.test(job.goal)?'найти задачи без движения':''].filter(Boolean).join(', '),
   'Переписка':'Проверить сообщения, обещания и вопросы без ответа',
   'Календарь':/план|недел/iu.test(job.goal)?'Сверить загрузку и найти время в календаре':'Сверить события календаря',
   'Почта':'Отобрать и проверить письма выбранного ящика',
   'Данные':'Найти связанные записи и материалы'
  };
  if(!job.plan||job.plan.sections.join()!==route.sections.join())job.plan={...job.plan,...route,steps:['Сверить источники и ограничения',...route.sections.map(n=>aims[n]||'Проверить · '+n),'Согласовать изменения, если нужны','Сверить результаты и составить отчёт']};
  // За границами текущего поручения не переносим ни письма, ни старые инструкции.
  req.history=[];
 }else job.plan??={sections:['Почта'],steps:['Сгруппировать входящие','Проверить группы и согласовать изменения','Сверить остаток и составить отчёт']};
 req.model=aiLimit(chat,job,req.model)
}
function aiNext(req,p,meter,flow,job){
 const next=mailNextStep(req,p,meter,flow);
 if(!job?.plan||req.mcp||req.files.length||req.source==='mixed'||req.background)return next;
 if(!p.args?.steps&&!next&&!['create_task','update_task','create_note','append_note','comment_task'].includes(p.tool))return null;
 const economy=req.model.economy||{};
 const exhausted=!!next?.exhausted||economy.tokens>0&&economy.tokens-meter.tokens<128||economy.money>0&&economy.money<=meter.spend;
 return {...next,universal:true,exhausted,round:(job.round||0)+1,model:req.model,rules:req.rules,category:req.category,source:req.source,box:req.mailbox||'',session:req.mail_session,allowed:[...req.allowed]}
}
// Состояние этапов вычисляем по фактическим чтениям, решениям и квитанциям.
function aiBoard(chat,job){
 const plan=job.plan,used=aiSpent(chat,job),log=job.log||[];
 const done=job.actions.filter(a=>a.done).length;
 const pages=(plan.pages||[]).slice(-5).map(p=>p.name+(p.rows!=null?' · строк '+p.rows+' из '+(p.total??'?'):'')+(p.more?' · есть продолжение':''));
 const facts=plan.facts||{};
 const totals=[facts.tasks&&('Задач '+facts.tasks.total+', просрочено '+facts.tasks.overdue),facts.calendar&&('Событий за 7 дней '+facts.calendar.count),facts.data&&('Объектов данных '+facts.data.total),facts.messages&&('Загружено сообщений '+facts.messages.loaded+', последних входящих без ответа '+facts.messages.awaiting),facts.inbox!=null&&('Входящих писем '+facts.inbox)].filter(Boolean);
 const statuses=plan.steps.map((s,i)=>i===0?!!plan.facts||!!job.round:i===plan.steps.length-1?job.report:i===plan.steps.length-2?done>0:plan.checked?.includes(plan.sections[i-1]));
 const details=document.createElement('div');details.className='aiBoard';
 details.innerHTML='<strong>План · '+esc(job.phase)+'</strong><ol>'+plan.steps.map((s,i)=>'<li>'+ (statuses[i]?'✓ ':'○ ')+esc(s)+'</li>').join('')+'</ol>'+
 '<small>Обращений к помощнику · '+(job.round||0)+' · действий выполнено '+done+' из '+job.actions.length+' · '+used.tokens.toLocaleString('ru')+' токенов'+(used.priced?' · $'+used.money.toFixed(5):'')+'</small>'+
 (totals.length?'<p>'+esc(totals.join(' · '))+'</p>':'')+
 (pages.length?'<details><summary>Последние чтения</summary>'+pages.map(s=>'<small>'+esc(s)+'</small>').join('')+'</details>':'')+
 (log.length?'<details><summary>Журнал этапов и ошибок</summary>'+log.map(s=>'<small>'+esc(s)+'</small>').join('')+'</details>':'');
 return details
}
