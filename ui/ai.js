'use strict';
function aiWorkspace(){
 const panel=$('aiPanel'),modal=$('aiModal'),layout=panelLayout($('aiWorkspace'),$('aiLeft'),$('aiFold'));
 const extras=aiExtras();
 const labels={person:'Контакт',event:'Событие',service:'ИТ-сервис',record:'Запись',task:'Задача',note:'Заметка',file:'Файл',mail:'Письмо'};
 const presets={
  'OpenAI':'https://api.openai.com/v1/responses','Chat Completions':'https://api.openai.com/v1/chat/completions',
  DeepSeek:'https://api.deepseek.com/chat/completions','Ollama':'http://127.0.0.1:11434/v1/chat/completions','LM Studio':'http://127.0.0.1:1234/v1/chat/completions'};
 // Идентификаторы доступны для правки: локальное имя зависит от загруженной модели.
 const suggested={OpenAI:'gpt-6.3-astra',DeepSeek:'deepseek-flash','LM Studio':'local-model'};
 const uid=()=>crypto.randomUUID();
 let inline=null,db,tools,chat,items=[],scope=[],pending=null,busy=false,writing=Promise.resolve(),failed=false;
 const active=()=>db.models.find(m=>m.id===chat.model);
 const toolName=k=>tools.find(t=>t.name===k)?.description||k;
 const entry=id=>items.find(x=>x.id===id);
 const info=(text,error=false)=>{$('aiInfo').textContent=text;$('aiInfo').classList.toggle('late',error)};
 const fail=e=>{if(modal.open&&$('aiError'))$('aiError').textContent=String(e);else info(String(e),true)};
 const run=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(fail);
 // Снимки истории записываются по порядку. Секрет из формы никогда не попадает в db.
 function save(){
  const data=structuredClone(db);
  const op=writing.then(()=>invoke('ai_save',{data}));
  writing=op.then(()=>failed=false,e=>{failed=true;fail(e)});
  return op;
 }
 async function finish(){
  if(!db)return true;
  if(busy||pending){info('Дождитесь ответа или примите решение по предложению.',true);return false}
  await writing;
  if(failed)try{await save()}catch{return false}
  return true;
 }
 function blank(){return {id:uid(),title:'Новый диалог',messages:[],model:db.last||db.models[0]?.id||'',events:[]}}
 function history(){
  const q=$('aiFilter').value.toLowerCase();
  $('aiHistory').innerHTML=db.chats.filter(c=>[c.title,...c.messages.map(m=>m.content)].some(t=>t.toLowerCase().includes(q))).map(c=>`<button data-chat="${c.id}" class="${chat.id===c.id?'active':''}">${esc(c.title)}<small>${stamp(c.at)}</small></button>`).join('')||'<small>Диалогов пока нет</small>';
 }
 function popup(title,html,fn,action='Сохранить'){
  modal.innerHTML=`<form><h2>${esc(title)}</h2>${html}<p class="late" id="aiError"></p><div class="aiButtons"><button type="button" id="aiBack">${fn?'Отмена':'Закрыть'}</button>${fn?`<button class="primary">${action}</button>`:''}</div></form>`;
  const form=modal.firstChild;
  $('aiBack').onclick=()=>modal.close();
  form.onsubmit=e=>{
   e.preventDefault();if(!fn)return modal.close();
   form.inert=true;Promise.resolve().then(()=>fn(form)).then(()=>modal.close()).catch(fail).finally(()=>form.inert=false);
  };
  modal.oncancel=e=>{if(form.inert)e.preventDefault()};
  modal.onclose=()=>{if(!modal.open)modal.replaceChildren()};
  if(inline){inline.append(modal);if(!modal.open)modal.show()}
  else if(!modal.open)modal.showModal();return form;
 }
 const modelOptions=id=>db.models.map(m=>`<option value="${m.id}" ${m.id===id?'selected':''}>${esc(m.name)} · ${esc(m.model)}</option>`).join('');
 function settings(id){
  const m=db.models.find(x=>x.id===id);
  const form=popup('Настройки ИИ',`<label>Профиль<select id="aiChoose"><option value="">＋ Новый профиль</option>${modelOptions(id)}</select></label>
   <label>Название<input name="label" required maxlength="70" value="${esc(m?.name||'OpenAI')}"></label>
   <div class="buttons" id="providerTabs">${Object.keys(suggested).map(k=>`<button type="button" class="${(m?.url||presets.OpenAI)===presets[k]?'active':''}" data-preset="${k}">${k}</button>`).join('')}</div>
   <label>Сервер<select id="aiPreset"><option value="">Свой адрес</option>${Object.keys(presets).map(n=>`<option ${presets[n]===(m?.url||presets.OpenAI)?'selected':''}>${n}</option>`).join('')}</select></label>
   <label>Полный адрес API<input required type="url" name="url" value="${esc(m?.url||presets.OpenAI)}"></label>
   <label>Идентификатор модели<input required name="model" placeholder="Имя модели у провайдера" value="${esc(m?.model||suggested.OpenAI)}"></label>
   <label>Ключ API ${m?.hasKey?'· сохранён, оставьте пустым для сохранения':''}<input name="secret" type="password" autocomplete="new-password"></label>
   <small>Ключ хранится в Windows. Для локальной модели запустите сервер и загрузите модель.</small>
   ${m?'<button type="button" class="outline" id="aiTest">Проверить сохранённое подключение</button><small>Проверка отправит только тестовую фразу без материалов PIM.</small><button id="aiForget" type="button">Забыть ключ</button><button type="button" id="aiRemoveProfile">Удалить профиль</button>':''}`,
   async form=>{
    const f=form.elements;
    const profile={id:m?.id||uid(),name:f.label.value.trim(),url:f.url.value.trim(),model:f.model.value.trim()};
    if(!profile.name)throw Error('Введите название');
    if(m&&db.chats.some(c=>c.model===id)&&(profile.url!==m.url||profile.model!==m.model))throw Error('Для другой модели или сервера создайте новый профиль. История привязана к прежнему подключению.');
    profile.hasKey=await invoke('ai_profile',{model:profile,key:f.secret.value});
    if(m&&new URL(m.url).origin!==new URL(profile.url).origin)await invoke('ai_profile',{model:m,key:null});
    if(m)Object.assign(m,profile);else db.models.push(profile);
    db.last=profile.id;
    if(!chat.messages.length)chat.model=profile.id;
    await save();render();info('Профиль сохранён');
   });
  $('aiChoose').onchange=e=>settings(e.target.value);
  $('aiPreset').onchange=e=>{
   const name=e.target.value;if(!name)return;
   form.elements.url.value=presets[name];form.elements.label.value=name;
   form.elements.model.value=suggested[name]||'';
   form.elements.secret.value='';
   for(const b of $('providerTabs').children)b.classList.toggle('active',b.dataset.preset===name)
  };
  $('providerTabs').onclick=e=>{if(e.target.dataset.preset){$('aiPreset').value=e.target.dataset.preset;$('aiPreset').dispatchEvent(new Event('change'))}};
  if(m){
   $('aiTest').onclick=run(async()=>{
    if(busy)return;
    const b=$('aiTest');
    busy=true;form.inert=true;b.textContent='Подключение…';
    try{
     const answer=await invoke('ai_ask',{request:{model:m,history:[{role:'user',content:'Ответь одним словом OK'}],day:date(),category:cats[0].id,rules:'',direct:false,scope:[],allowed:[]}});
     b.textContent='Получен ответ · '+answer.text.slice(0,60);
    }catch(e){b.textContent='Проверить ещё раз';throw e}
    finally{busy=false;form.inert=false}
   });
   $('aiForget').onclick=run(async()=>{await invoke('ai_profile',{model:m,key:null});m.hasKey=false;await save();settings(id)});
   $('aiRemoveProfile').onclick=()=>popup('Удалить профиль?','Ключ будет удалён из Windows. История останется доступной для чтения.',async()=>{
    await invoke('ai_profile',{model:m,key:null});db.models=db.models.filter(x=>x!==m);db.last=db.models[0]?.id||'';
    if(!chat.messages.length)chat.model=db.last;
    await save();render();
   },'Удалить');
  }
 }
 function permissions(){
  const form=popup('Инструменты ИИ',`<h3>Мои инструменты</h3><div id="aiTemplates"></div><button type="button" class="outline" id="newAiTool">＋ Инструмент</button><h3>Встроенные инструменты</h3><p>Чтение ограничено материалами справа. Для каждой записи требуется ваше подтверждение.</p>
    ${tools.map((t,i)=>`<label class="aiCheck"><input type="checkbox" name="${t.name}" ${db.allowed.includes(t.name)?'checked':''}><span>${t.description}<small>${i<2?'Чтение':'Предложение'} · ${t.name}</small></span></label>`).join('')}
    <label>Правила для всех диалогов<textarea name="rules" maxlength="4000" rows="4" placeholder="Например, указывай источник каждого вывода">${esc(db.rules)}</textarea></label>
    <small>Если модель не поддерживает вызов функций, отключите все инструменты.</small>`,async form=>{
     db.templates=templates();
     db.allowed=tools.filter(t=>form.elements[t.name].checked).map(t=>t.name);db.rules=form.elements.rules.value;
     await save();context();
    });
  const templates=templateEditor(form.querySelector('#aiTemplates'),db.templates);
 }
 function materialList(){
  const q=$('aiSearch').value.toLowerCase(),kind=$('aiKind').value;
  const filtered=items.filter(d=>d.kind===kind&&!scope.includes(d.id)&&(!q||[d.title,d.text].join(' ').toLowerCase().includes(q)));
  $('aiList').innerHTML=filtered.slice(0,60).map(d=>`<button data-add="${d.id}">＋ ${esc(d.title||'Без темы')}</button>`).join('')||'<small>Нет доступных материалов</small>';
 }
 function context(){
  extras.update(db.templates||[],chat.stats);
  $('aiSelected').innerHTML=scope.map(id=>`<span><button data-goto="${id}" title="Открыть карточку">${labels[entry(id).kind]} · ${esc(entry(id).title||'Без темы')}</button><button data-drop="${id}" title="Убрать из контекста">×</button></span>`).join('')||'<small>Материалы не выбраны</small>';
  $('aiCatalog').textContent='Инструменты ИИ · '+db.allowed.length;
  $('aiHint').textContent=$('aiDirect').checked?'Модель получит текст выбранных объектов, до 12 000 знаков на каждый. Вложения объектов исключены. Файлы, добавленные вручную, отправляются отдельно.':'Сначала только названия и ID. При разрешённом чтении модель может запросить текст.';
  $('aiCurrent').disabled=!entry(currentId());
  materialList();
 }
 const currentId=()=>desk.active()?null:agenda.active()?agenda.mailActive()?agenda.mail.currentId():agenda.calendar.currentId():notes.active()?notes.currentId():selected?.id;
 function collect(){
  items=tasks.filter(t=>!t.trash).map(t=>({id:t.id,kind:'task',title:t.name,revision:t.revision,text:[states[t.state],catName(t.cat),personName(t.assignee),'Срок: '+t.due,t.description,t.wait,t.result].join('\n')}));
  items.push(...notes.materials(),...agenda.mail.materials());
  const push=(d,kind,title,text)=>items.push({id:d.id,kind,title,text,revision:0});
  for(const e of agenda.calendar.entries())push(e,'event',e.title,[e.day,e.time,e.duration+' мин',e.repeat,e.until,e.text,...(e.participants||[]).map(personName)].filter(Boolean).join('\n'));
  for(const p of people)push(p,'person',p.name,[catName(p.cat),p.description].join('\n'));
  // Учётные записи, пароли и локальные пути в контекст не попадают.
  for(const n of notes.entries())if(!n.trash&&!entry(n.id)){
   if(n.service)push(n,'service',n.title,[n.purpose,n.vendor,n.state,n.environment].filter(Boolean).join('\n'));
   if(n.custom)push(n,'record',n.title,n.body.join('\n'));
   if(n.file)push(n,'record',n.title,'Карточка файла · '+n.size+' байт. Содержимое не прикреплено.')
  }
  for(const m of agenda.mail.entries())if(m.folder!=='trash'&&!entry(m.id))push(m,'mail',m.subject||'Без темы',[m.to,m.body].join('\n'));
  scope=scope.filter(entry);
 }
 function add(id){
  if(!entry(id)||scope.includes(id))return;
  if(scope.length>=20)return info('Выберите не более 20 объектов',true);
  scope.push(id);context();
 }
 async function documents(){
  const docs=[];
  for(const id of scope){
   const d=entry(id);
   const text=d.kind==='file'?new TextDecoder().decode(await invoke('preview_file',{id})):d.text;
   docs.push({...d,text:d.kind==='mail'?text:Array.from(text.slice(0,24000)).slice(0,12000).join('')});
  }
  return docs;
 }
 function conversation(){
  const area=$('aiConversation');
  area.innerHTML=chat.messages.map((m,i)=>`<article class="${m.role==='user'?'aiUser':'aiAnswer'}"><b>${m.role==='user'?'Вы':esc(active()?.name||'ИИ')}</b><div>${esc(m.content)}</div></article>${chat.events.filter(e=>e.index===i).map(e=>`<small class="aiLog">${esc(e.label)} ${e.id?`<button data-open="${e.id}" data-type="${e.kind}">Открыть →</button>`:''}</small>`).join('')}`).join('')||
   `<div class="aiWelcome"><div>✧</div><h1>Помощник PIM</h1><p>${active()?'Выберите материалы справа или начните с вопроса.':'Добавьте подключение к модели, чтобы начать диалог.'}</p>
   ${active()?['Составь план по выбранным задачам','Сделай краткую выжимку из заметок','Подготовь черновик ответа на письмо'].map(t=>`<button data-prompt="${t}">${t}</button>`).join(''):'<button class="primary" data-setup>＋ Подключить модель</button>'}</div>`;
  area.scrollTop=area.scrollHeight;
 }
 function render(){
  history();context();conversation();
  $('aiModel').innerHTML=(!active()?'<option value="">Выберите профиль</option>':'')+modelOptions(chat.model);
  $('aiModel').disabled=!!chat.messages.length;
  $('aiDelete').hidden=!chat.messages.length;
  $('aiSend').disabled=!active();
  $('aiDestination').textContent=active()?new URL(active().url).host+' · до 32 сообщений':'Нет подключения';
 }
 function reset(c){
  $('aiMcp').checked=false;
  extras.clear();chat=c||blank();scope=[];$('aiInput').value='';$('aiSearch').value='';info('');render();
  if(chat.messages.length)info('Материалы выбираются заново. Предыдущие ответы остаются в истории.');
 }
 async function init(){
  if(!db){
   tools=await invoke('ai_tools');db=await invoke('ai_load')||{models:[],chats:[],rules:'',allowed:['search','read'],last:''};
   chat=blank()
  }
 }
 function detach(){
  if(inline){modal.close();document.body.append(modal);inline=null}
 }
 async function configure(key,host){
  detach();await init();if(desk.active()!=='settings')return;
  inline=host;
  const again=document.createElement('button');again.textContent=key==='tools'?'Изменить инструменты':'Настроить профиль';
  again.onclick=()=>key==='tools'?permissions():settings(chat.model);host.append(again);again.click();
 }
 function hide(){extras.clear();detach();panel.hidden=true;document.body.classList.remove('aiShown');scope=[];$('aiNav').classList.remove('active')}
 async function open(where){
  if(!panel.hidden)return close();
  if(!ready||desk.busy()||notes.busy()||!await flush()||!await notes.finish()||!await agenda.finish())return;
  detach();await init();
  $('aiMcp').checked=false;$('aiMcpBox').hidden=true;
  try{
   const {settings:s}=await invoke('mcp_settings');
   $('aiMcpBox').hidden=!s.allowed.length;$('aiMcp').value=s.id;
   $('aiMcpSettings').textContent=s.allowed.length?'MCP · Настроить 1С':'MCP · Подключить 1С';
   $('aiMcpInfo').textContent=(s.reference?'Локальная справка':s.epf?'MCPConnector.epf':s.dump||new URL(s.url||'https://localhost').host)+' · '+s.allowed.join(', ');
  }catch(e){status(String(e),true)}
  scope=[];collect();
  $('aiKind').value=entry(currentId())?.kind||'task';
  $('aiCategory').innerHTML=catOptions($('aiCategory').value);
  document.body.classList.add('aiShown');panel.hidden=false;$('aiNav').classList.add('active');layout();render();
  if(where==='setup')settings(chat.model);
  if(where==='tools')permissions();
 }
 // При подтверждении отображаем именно те поля, которые проверил Rust.
 function proposal(p){
  pending=p;
  const args=p.args,d=entry(args.id),t=tasks.find(x=>x.id===args.id);
  const old={title:d?.title,state:t?.state,due:t?.due};
  const names={title:'Название',text:'Текст',state:'Статус',due:'Срок'};
  const show=(k,v)=>esc(k==='state'?states[v]:v||'—');
  const changes=Object.keys(names).filter(k=>k in args).map(k=>`<div class="aiChange"><b>${names[k]}</b>${old[k]!=null?`<del>${show(k,old[k])}</del>`:''}<div>${show(k,args[k])}</div></div>`).join('');
  popup('Проверить предложение',`<p>${esc(toolName(p.tool))}</p><strong>${esc(d?.title||catName(p.category))}</strong>${p.tool==='draft_reply'?`<p>${esc(d.text.split('\n')[0])} · Только черновик</p>`:''}${changes}`,()=>decide(true),'Применить');
  $('aiBack').textContent='Отклонить';
  $('aiBack').onclick=run(async()=>{await decide(false);modal.close()});
  modal.oncancel=e=>{e.preventDefault();if(!modal.firstChild.inert)$('aiBack').click()};
 }
 function record(label,item){
  chat.events.push({label,index:chat.messages.length-1,kind:item?.kind,id:item?.item.id});
 }
 async function decide(approve){
  if(!pending)return;
  const p=pending;pending=null;
  try{
   const result=await invoke('ai_decide',{token:p.token,approve});
   if(result){
    const {item,kind}=result;
    if(kind==='task'){
     const prev=tasks.find(t=>t.id===item.id);
     if(prev)Object.assign(prev,item);else tasks.unshift(item);
     list();
    }else if(kind==='note')notes.accept(item);else agenda.mail.accept(item);
    collect();
   }
   const label=(approve?'Применено':'Отклонено')+' · '+p.tool;
   record(label,result);info(label);
  }catch(e){record('Не выполнено · '+p.tool);info(String(e),true)}
  finally{render();await save().catch(fail)}
 }
 async function request(){
  const history=chat.messages.slice(-32).map(({role,content})=>({role,content}));
  return {mcp:$('aiMcp').checked?$('aiMcp').value:null,model:active(),history,scope:await documents(),direct:$('aiDirect').checked,day:date(),category:$('aiCategory').value,rules:[db.rules,extras.rules(db.templates||[])].filter(Boolean).join("\n"),files:await extras.payload(),allowed:db.allowed};
 }
 async function send(){
  if(!active()||pending||busy)return;
  const template=extras.selected(db.templates||[]);
  const content=$('aiInput').value.trim()||(template?'Примени инструмент «'+template.title+'»':extras.names().length?'Проанализируй вложения':'');if(!content)return;
  busy=true;$('aiWorkspace').inert=true;info('Ожидание ответа…');
  try{
   const req=await request();
   $('aiMcp').checked=false;
   req.history=req.history.slice(-31);req.history.push({role:'user',content});
   $('aiStop').hidden=false;
   const start=performance.now();
   const result=await invoke('ai_ask',{request:req});
   chat.stats={...result.usage,model:req.model.model,ms:performance.now()-start,calls:result.log.length,items:scope.length,files:req.files.length};
   if(!chat.messages.length)chat.title=Array.from(content).slice(0,55).join('');
   chat.messages.push({role:'user',content},{role:'assistant',content:result.text||'Подготовлено предложение для проверки.'});
   for(const id of scope)record(labels[entry(id).kind]+' · '+entry(id).title,{kind:entry(id).kind,item:entry(id)});
   for(const name of extras.names())record('Вложение · '+name);
   extras.clear();
   for(const k of result.log)record('Вызов · '+k);
   chat.at=Math.floor(Date.now()/1000);
   db.chats=[chat,...db.chats.filter(c=>c!==chat)];db.last=chat.model;
   $('aiInput').value='';info('');render();
   if(result.proposal)proposal(result.proposal);
   await save();
  }finally{$('aiStop').hidden=true;busy=false;$('aiWorkspace').inert=false;if(!pending)$('aiInput').focus()}
 }
 async function close(){
  if(await finish()){hide()}
 }
 const launch=where=>()=>open(where).catch(e=>{if(!panel.hidden)fail(e);else status(String(e),true)});
 $('aiMcpSettings').onclick=run(async()=>{await close();if(panel.hidden)await desk.openMcp()});
 $('aiNav').onclick=launch();
 $('aiPermissions').onclick=$('aiCatalog').onclick=permissions;
 $('aiEdit').onclick=$('aiProfiles').onclick=()=>settings(chat.model);
 $('aiNew').onclick=()=>reset();
 $('aiFilter').oninput=history;
 $('aiHistory').onclick=e=>{const b=e.target.closest('button');if(b)reset(db.chats.find(c=>c.id===b.dataset.chat))};
 $('aiModel').onchange=run(async()=>{$('aiMcp').checked=false;chat.model=$('aiModel').value;db.last=chat.model;render();await save()});
 $('aiDelete').onclick=()=>popup('Удалить диалог?','Записи PIM останутся без изменений.',async()=>{
  db.chats=db.chats.filter(c=>c!==chat);await save();reset();
 },'Удалить');
 $('aiCurrent').onclick=()=>add(currentId());
 $('aiList').onclick=e=>add(e.target.closest('button')?.dataset.add);
 $('aiKind').onchange=materialList;$('aiSearch').oninput=materialList;
 $('aiDirect').onchange=context;
 $('aiSelected').onclick=async e=>{const id=e.target.closest('button')?.dataset.goto;if(id){await close();if(panel.hidden)await objects.jump(id);return}scope=scope.filter(id=>id!==e.target.closest('button')?.dataset.drop);context()};
 $('aiPreview').onclick=run(async()=>{
  const r=await request();
  popup('Что получит модель',`<p>${esc(r.model?.url||'Модель не выбрана')}</p>${r.mcp?'<p>1С · '+esc($('aiMcpInfo').textContent)+'</p>':''}<p>История · до 31 предыдущего сообщения из этого диалога, текущий вопрос и правила. ${esc($('aiHint').textContent)}</p>
   <div class="aiPlain">${esc([r.rules,...r.history.slice(-31).map(t=>t.content),$('aiInput').value].filter(Boolean).join('\n\n'))}</div>
   ${r.files.map(f=>'<p>Файл · '+esc(f.name)+'</p>').join('')}
   ${r.scope.map(d=>`<h3>${esc(d.title)}</h3><div class="aiPlain">${esc(d.text)}</div>`).join('')}`);
 });
 $('aiConversation').onclick=run(async e=>{
  const b=e.target.closest('button');if(!b)return;
  const d=b.dataset;
  if('setup' in d)return settings();
  if(d.prompt){$('aiInput').value=d.prompt;$('aiInput').focus()}
  if(d.open){await close();if(!panel.hidden)return;
   return objects.jump(d.open);
  }
 });
 $('aiComposer').onsubmit=e=>{e.preventDefault();run(send)()};

 panel.oncancel=e=>{e.preventDefault();run(close)()};
 $('aiClose').onclick=run(close);
 $('aiStop').onclick=run(()=>invoke('ai_cancel'));
 return {
  async forObject(id){
   if(!panel.hidden||!await finish())return;
   await open();if(panel.hidden)return;
   if(!entry(id))throw Error('Материал недоступен');
   if(!$('aiInput').value.trim())reset();
   $('aiKind').value=entry(id).kind;add(id);$('aiInput').focus()
  },
  async find(q){await init();return db.chats.filter(c=>[c.title,...c.messages.map(m=>m.content)].join(' ').toLowerCase().includes(q))},
  async jump(c){if(!await finish())return;if(panel.hidden)await open();if(!panel.hidden)reset(c)},
  active:()=>!panel.hidden,hide,configure,detach,finish,async test(){
  await open();if(panel.hidden||tools.length!==8)throw Error('ai tools');
  const first=items.find(d=>d.kind==='task');add(first.id);
  const req=await request();if(req.scope.length!==1||req.scope[0].id!==first.id)throw Error('ai scope');
  const files=new DataTransfer();files.items.add(new File(['fixture'],'sample.txt'));$('aiPickFiles').files=files.files;$('aiPickFiles').onchange();
  if((await request()).files[0].data!=='fixture')throw Error('AI file');extras.clear();
  settings();if(!$('aiPreset'))throw Error('ai setup');
  const f=modal.firstChild;
  if(f.elements.url.value!==presets.OpenAI||!f.elements.url.checkValidity())throw Error('OpenAI address');
  $('aiPreset').value='Ollama';$('aiPreset').onchange({target:$('aiPreset')});
  if(!f.elements.label.value||!f.elements.url.value.includes('11434'))throw Error('ai preset');
  f.elements.model.value='example';modal.close();
  permissions();if(!modal.querySelector('[name="draft_reply"]'))throw Error('ai permission');
  $('newAiTool').click();
  if(!$('aiTemplates').querySelector('textarea'))throw Error('AI templates');modal.close();
  await save();await close();await assistant.forObject(first.id);
  if(!$('aiSelected').querySelector('[data-goto]')||(await request()).scope[0]?.id!==first.id)throw Error('AI object link');
  await close();
 }};
}
