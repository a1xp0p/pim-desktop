'use strict';
// Подключения и общий список инструментов хранятся на устройстве. Пароли в окно не передаются.
const mcpSource=s=>s.reference?'reference':s.epf?'epf':s.dump?(s.url?'both':'offline'):'http';
const mcpKinds={http:'HTTP-сервис 1С',both:'HTTP + XML',offline:'XML-выгрузка',reference:'Справка BSL и формы · без базы',epf:'Открытая база · MCPConnector.epf'};
function mcpOptions(bases){
 return bases.map(b=>`<option value="${esc(b.id)}">${esc(b.name)} · ${mcpKinds[mcpSource(b)]} · ${b.full_access?'Полный доступ':'Только чтение'}</option>`).join('');
}
// Общий список разрешений не повышает права конкретного подключения.
function mcpCatalog(data,mode,full=false){
 return data[mode].filter(t=>full||!['create_record','update_record','delete_record'].includes(t.name))
}

// Разрешение живёт только в открытом диалоге. В историю и профиль оно не попадает.
function resetMcpAccess(){
 $('aiMcp').value='';
 $('aiMcpNotice').hidden=true;
}

// Предпросмотр сохраняет разовое разрешение. При отправке расходуем его один раз.
function mcpSelection(sending=false){
 const access=$('aiMcp');
 if(access.disabled||!['once','chat'].includes(access.value))return null;
 const selection={id:$('aiMcpBase').value,revision:access.dataset.revision};
 if(sending&&access.value==='once')resetMcpAccess();
 return selection;
}

// Отмена выбора при смене базы не даёт отправить запрос по старому согласию.
async function mcpContext(){
 const data=await invoke('mcp_settings'),s=data.settings,pick=$('aiMcpBase'),access=$('aiMcp');
 $('aiMcpBox').hidden=!s.bases.length;
 $('aiMcpSettings').textContent=s.bases.length?'MCP · Настроить 1С':'MCP · Подключить 1С';
 pick.innerHTML=mcpOptions(s.bases);pick.value=s.active;
 access.onchange=()=>{$('aiMcpNotice').hidden=access.value!=='chat'};
 pick.onchange=()=>{
  resetMcpAccess();
  const base=s.bases.find(b=>b.id===pick.value);
  const names=base?mcpCatalog(data,mcpSource(base),base.full_access).filter(t=>s.allowed.includes(t.name)).map(t=>t.name):[];
  access.disabled=!names.length;
  access.dataset.revision=s.revision;
  const logging=data.diagnostics;
  const warning=logging.enabled?(logging.bodies?'Запись JSON включена · ':'Журнал включён · '):'';
  $('aiMcpInfo').textContent=base?warning+(base.full_access?'Полный доступ · изменения с подтверждением · ':'Только чтение · ')+base.name+' · '+(names.length?names.join(', '):'Выберите инструменты в настройках'):'';
 };
 pick.onchange()
}

async function mcpSettings(body,right,reload){
 const form=document.createElement('form');
 // Даже при ошибке инициализации браузер не должен отправить реквизиты в URL и перезагрузить PIM.
 form.addEventListener('submit',e=>e.preventDefault());
 form.id='mcpForm';body.append(form);
 right.innerHTML='<div class="cap">Настройки ИИ</div><h2>MCP · 1С</h2><p>Выберите базу в чате и разрешите доступ на один запрос или до закрытия чата. Инструменты общие для всех баз.</p><p>HTTP получает данные из базы. XML позволяет изучать код, формы и расширения. Модель может получить конфиденциальные данные. Для чтения используйте отдельную учётную запись без прав записи. Полный доступ требует роли MCP_Запись, прав 1С и подтверждения каждой операции.</p><p>Пароли остаются в Windows. Подключения не переносятся при экспорте профиля.</p>';
 const data=await invoke('mcp_settings');
 if(!form.isConnected)return;
 const {bases,allowed,active,revision}=data.settings;
 mcpDiagnostics(form,data.diagnostics);
 const tools=document.createElement('div');
 tools.style.cssText='display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px';
 tools.innerHTML='<button class="outline" type="button">Базы 1С на компьютере</button><button class="outline" type="button" title="Отдельные настройки сервера для других клиентов ИИ">Редактор mcp.json ↗</button>';
 form.before(tools);
 tools.firstChild.onclick=()=>pickOneC(()=>invoke('mcp_installed'),request=>invoke('mcp_install',{request}),async rows=>{
  await invoke('mcp_import',{revision,rows});reload();status('Добавлено подключений 1С — '+rows.length)
 });
 tools.lastChild.onclick=()=>invoke('mcp_editor').catch(e=>status(String(e)));
 right.insertAdjacentHTML('beforeend','<details><summary>mcp-1c-rust · MIT</summary><p style="white-space:pre-wrap">'+esc(data.license)+'</p></details>');
 form.innerHTML=`<label>Подключение<select id="mcpBase">${mcpOptions(bases)}<option value="">＋ Новое подключение</option></select></label>
 <label>Название<input name="label" maxlength="100" required placeholder="Например, Учебная база"></label>
 <label>Источник<select id="mcpMode">${Object.entries(mcpKinds).map(([v,n])=>`<option value="${v}">${n}</option>`).join('')}</select></label>
 <div id="mcpEpf"><p>Откройте MCPConnector.epf в 1С на этом компьютере. Введите порт и код, подключитесь и оставьте обработку открытой. Код действует пять минут. После перезапуска PIM повторите сопряжение.</p>
 <button type="button" class="outline" id="epfPair">Получить новый код</button> <button type="button" id="epfStop">Отключить</button><p id="epfCode"></p></div>
 <div id="mcpHttp"><label>Адрес сервиса (HTTP или HTTPS)<input name="endpoint" type="url" required aria-describedby="mcpHttpWarning" placeholder="https://example.org/base/hs/mcp-1c"></label>
 <p id="mcpHttpWarning" class="late" role="status" hidden>По HTTP логин, пароль и данные 1С передаются без шифрования. Если доступен HTTPS, используйте его.</p>
 <label>Режим работы с базой<select id="mcpAccess" name="dbAccess"><option value="read_only">Только чтение</option><option value="full">Полный доступ · создание, изменение, пометка на удаление</option></select></label>
 <p id="mcpWriteWarning" class="late" hidden>Требуется наше расширение с ролью MCP_Запись. Отметьте нужные команды ниже. Перед записью PIM покажет данные и запросит подтверждение.</p>
 <label>Пользователь<input name="user" autocomplete="off"></label>
 <label>Пароль<input name="password" type="password" autocomplete="new-password"></label>
 <label class="aiCheck"><input type="checkbox" name="clear">Удалить сохранённый пароль</label>
 <div class="mcpLimits"><label>Таймаут, с<input type="number" name="timeout" min="1" max="3600" required></label>
 <label>Размер ответа, МиБ<input type="number" name="max_mib" min="1" max="512" required></label></div>
 <small>Для модели действует отдельный предел 64 000 байт на результат инструмента.</small></div>
 <label id="mcpFolder">Каталог XML-выгрузки<input name="dump" required></label>
 <h3>Общие инструменты</h3><p class="sub">Отметки действуют для всех подключений. Показаны инструменты выбранного источника.</p><div id="mcpTools"></div>
 <p id="mcpStatus" role="status"></p><div class="aiButtons"><button id="mcpDelete" type="button">Удалить</button><button id="mcpTest" type="button" class="outline">Проверить</button><button class="primary">Сохранить</button></div>
 <div id="mcpConfirm" hidden><p>Удалить это подключение и сохранённый пароль с устройства? Данные в 1С и XML останутся на месте.</p><button id="mcpCancel" type="button">Отмена</button> <button id="mcpRemove" type="button">Удалить подключение</button></div>`;
 const f=form.elements,mode=$('mcpMode'),pick=$('mcpBase'),message=$('mcpStatus');
 // Проверяем также при выборе сохранённой базы, когда событие input не возникает.
 f.endpoint.oninput=f.user.oninput=()=>{
  $('mcpHttpWarning').hidden=!/^http:/i.test(f.endpoint.value.trim());
  if(current?.full_access&&(current.url!==f.endpoint.value.trim()||current.user!==f.user.value.trim())&&f.dbAccess.value==='full'){f.dbAccess.value='read_only';mode.onchange()}
  const changed=current?.url!==f.endpoint.value.trim()||current?.user!==f.user.value.trim();
  f.password.placeholder=current?.secret?(changed?'Введите заново для нового адреса или логина':'Сохранён для текущего адреса и логина'):'Не задан';
 };
 const grants=new Set(allowed);
 let current;
 for(const start of [true,false]){
  const out=$('epfCode');
  $(start?'epfPair':'epfStop').onclick=async()=>{
   try{const r=await invoke('mcp_epf',{start});out.textContent=r?'Порт '+r.port+' · Код '+r.code:'Отключено'}catch(e){out.textContent=String(e)}
  }
 }
 mode.onchange=()=>{
  const http=['http','both'].includes(mode.value),xml=['offline','both'].includes(mode.value);
  $('mcpEpf').hidden=mode.value!=='epf';$('mcpHttp').hidden=!http;
  for(const field of $('mcpHttp').querySelectorAll('input,select'))field.disabled=!http;
  if(!http)f.dbAccess.value='read_only';
  $('mcpWriteWarning').hidden=f.dbAccess.value!=='full';
  $('mcpFolder').hidden=f.dump.disabled=!xml;
  $('mcpTools').innerHTML=mcpCatalog(data,mode.value,f.dbAccess.value==='full').map(t=>`<label class="aiCheck"><input name="access" type="checkbox" value="${esc(t.name)}" ${grants.has(t.name)?'checked':''}><span>${esc(t.description)}<br><small>${esc(t.name)}</small></span></label>`).join('');
  $('mcpConfirm').hidden=true;message.textContent='';
 };
 f.dbAccess.onchange=()=>{readGrants();mode.onchange()};
 pick.onchange=()=>{
  current=bases.find(b=>b.id===pick.value);
  const s=current||{name:'',user:'',url:'',dump:'',timeout:30,max_mib:16};
  mode.value=mcpSource(s);f.label.value=s.name;f.endpoint.value=s.url;f.user.value=s.user;f.dbAccess.value=s.full_access?'full':'read_only';f.endpoint.oninput();f.dump.value=s.dump;
  f.timeout.value=s.timeout;f.max_mib.value=s.max_mib;f.clear.checked=false;f.password.value='';
  $('mcpDelete').hidden=!current;$('epfCode').textContent='';mode.onchange();
 };
 pick.value=bases.length?active:'';pick.onchange();
 function readGrants(){
  for(const el of form.querySelectorAll('[name=access]')){if(el.checked)grants.add(el.value);else grants.delete(el.value)}
 }
 $('mcpTools').onchange=readGrants;
 const action=async command=>{
  if(form.inert)return;
  if(command!=='mcp_remove'&&!form.reportValidity())return;
  form.inert=true;message.textContent='Подождите…';readGrants();
  const id=current?.id||'00000000-0000-0000-0000-000000000000',http=!f.endpoint.disabled;
  const settings={id,name:f.label.value.trim(),full_access:http&&f.dbAccess.value==='full',reference:mode.value==='reference',epf:mode.value==='epf',url:http?f.endpoint.value.trim():'',user:http?f.user.value.trim():'',dump:f.dump.disabled?'':f.dump.value.trim(),timeout:http?+f.timeout.value:30,max_mib:http?+f.max_mib.value:16};
  try{
   const password=!http||f.clear.checked?'':f.password.value||null;
   const reply=await invoke(command,command==='mcp_remove'?{choice:{revision,id}}:{settings,password,revision,allowed:[...grants]});
   if(!form.isConnected)return;
   if(command==='mcp_check')message.textContent=reply;else{reload();status(command==='mcp_save'?'Настройки MCP сохранены':'Подключение удалено')}
  }catch(e){message.textContent=String(e)}finally{form.inert=false}
 };
 $('mcpDelete').onclick=()=>{$('mcpConfirm').hidden=false;$('mcpConfirm').scrollIntoView({block:'nearest'})};
 $('mcpCancel').onclick=()=>{$('mcpConfirm').hidden=true};
 $('mcpRemove').onclick=()=>action('mcp_remove');
 $('mcpTest').onclick=()=>action('mcp_check');
 form.onsubmit=e=>{e.preventDefault();action('mcp_save')};
}

// Отладка управляется независимо от формы базы и не требует её сохранения.
function mcpDiagnostics(form,initial){
 const bar=document.createElement('div');
 bar.id='mcpDebugBar';
 bar.innerHTML=`<button type="button" class="outline" id="mcpLogOpen">Журнал и отладка</button><small id="mcpLogState"></small>`;
 form.before(bar);
 let state=initial;
 function badge(){
  $('mcpLogState').textContent=state.error?'Ошибка записи журнала':state.enabled?(state.bodies?'Запись с JSON':'Запись событий'):'Отладка выключена';
  bar.classList.toggle('recording',state.enabled);
 }
 badge();
 $('mcpLogOpen').onclick=async()=>{
  const dialog=document.createElement('dialog');
  dialog.id='mcpLogDialog';
  dialog.setAttribute('aria-labelledby','mcpLogTitle');
  dialog.innerHTML=`<div class="row"><h2 id="mcpLogTitle">Журнал MCP · 1С</h2><button class="primary" id="mcpLogClose">Закрыть</button></div>
  <div class="row logOptions">
    <label><input type="checkbox" id="mcpDebug"> Отладочный режим</label>
    <label><input type="checkbox" id="mcpBodies"> Записывать запросы и ответы в JSON</label>
  </div>
  <small>Настройки действуют сразу и сбрасываются при выходе. Хранятся до ${state.files} файлов по ${state.mib} МиБ. Журнал остаётся на устройстве до очистки или замены старых записей.</small>
  <p class="logPrivacy">JSON может содержать персональные данные и код 1С. Проверьте записи перед передачей. Для каждого поля JSON действует предел 64 КиБ.</p>
  <div class="logFilters">
   <select id="logBase" aria-label="База"></select><select id="logTool" aria-label="Инструмент"></select>
   <select id="logLevel" aria-label="Уровень"><option value="">Все уровни</option><option>DEBUG</option><option>INFO</option><option>ERROR</option></select>
   <input type="search" id="logText" placeholder="Поиск по журналу" aria-label="Поиск по журналу">
  </div>
  <div class="row logCommands">
   <button id="logRefresh" class="outline">Обновить</button><button id="logReset">Сбросить фильтры</button>
   <button id="logExport" class="outline" title="Все найденные записи в папку загрузок">Экспорт JSON</button>
   <button id="logClear">Очистить всё</button>
  </div>
  <div id="logConfirm" hidden>Удалить весь журнал, включая архивы и записи вне фильтра? Экспортированные файлы сохранятся.
   <div class="row"><button id="logCancel">Отмена</button><button id="logErase" class="outline">Удалить журнал</button></div>
  </div>
  <div role="status" id="logNotice"></div>
  <div id="logList"></div>
  <div class="row"><small id="logCount"></small><button id="logPrev">← Новее</button><button id="logNext">Старше →</button></div>`;
  document.body.append(dialog);
  const debug=$('mcpDebug'),bodies=$('mcpBodies'),list=$('logList'),notice=$('logNotice');
  const base=$('logBase'),tool=$('logTool'),level=$('logLevel'),search=$('logText');
  let offset=0,timer;
  function toggles(){
   debug.checked=state.enabled;bodies.checked=state.bodies;bodies.disabled=!debug.checked;
  }
  function options(el,title,values){
   const old=el.value;
   el.replaceChildren(new Option(title,''));
   for(const v of values)if(v)el.add(new Option(v,v));
   if(old&&values.includes(old))el.value=old;
  }
  function entry(r){
   const item=document.createElement('details'),head=document.createElement('summary');
   const when=new Date(r.time);
   head.textContent=[when.toLocaleString('ru-RU'),r.level,r.base,r.tool,r.event==='start'?'Начало':r.source,r.method,r.status,r.event==='finish'?r.ms+' мс':'',r.bytes!=null?r.bytes+' Б':''].filter(Boolean).join(' · ');
   item.append(head);item.dataset.level=r.level;
   const note=document.createElement('small');note.textContent=[r.id,r.route,r.error].filter(Boolean).join(' · ');item.append(note);
   // Не интерпретируем HTML из базы. Числа в JSON уже отформатированы на стороне Rust.
   for(const [key,title] of [['request','Запрос MCP'],['response','Ответ MCP'],['http_request','Запрос HTTP'],['http_response','Ответ HTTP']]){
    if(r[key]==null)continue;
    const label=document.createElement('b'),pre=document.createElement('pre');
    label.textContent=title;pre.textContent=r[key];item.append(label,pre);
   }
   return item;
  }
  async function load(action='list',start=0){
   clearTimeout(timer);
   if(!dialog.open||dialog.inert)return;
   const focus=document.activeElement;
   dialog.inert=true;notice.textContent='';$('logConfirm').hidden=true;
   try{
    const request={action,enabled:debug.checked,bodies:debug.checked&&bodies.checked,base:base.value,tool:tool.value,level:level.value,search:search.value.trim(),offset:start};
    const data=await invoke('mcp_log',{request});
    if(!dialog.open)return;
    if(action==='export'){notice.textContent='Сохранено записей — '+data.count+'. Файл — '+data.path;return}
    state=data.status;badge();offset=start;
    options(base,'Все базы',data.bases);options(tool,'Все инструменты',data.tools);
    list.replaceChildren(...data.rows.map(entry));list.scrollTop=0;
    if(!data.rows.length)list.textContent='Записей нет. Проверьте фильтры или включите отладку и выполните вызов 1С.';
    $('logCount').textContent=data.rows.length?(start+1)+'–'+(start+data.rows.length)+' из '+data.total:'Нет записей';
    $('logPrev').disabled=start===0;$('logNext').disabled=start+data.rows.length>=data.total;
    $('logExport').disabled=!data.total;
    if(state.error)notice.textContent='Не удалось записать события. Проверьте права и свободное место.';
   }catch(e){notice.textContent=String(e)}finally{dialog.inert=false;toggles();if(dialog.open&&dialog.contains(focus)&&!focus.disabled)focus.focus({preventScroll:true})}
  }
  $('mcpLogClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{clearTimeout(timer);dialog.remove()};
  debug.onchange=bodies.onchange=()=>load('configure');
  base.onchange=level.onchange=tool.onchange=()=>load();
  search.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>load(),350)};
  $('logReset').onclick=()=>{base.value=level.value=tool.value=search.value='';return load()};
  $('logRefresh').onclick=()=>load();
  $('logPrev').onclick=()=>load('list',Math.max(0,offset-25));
  $('logNext').onclick=()=>load('list',offset+25);
  $('logExport').onclick=()=>load('export');
  $('logClear').onclick=()=>{$('logConfirm').hidden=false};
  $('logCancel').onclick=()=>{$('logConfirm').hidden=true};
  $('logErase').onclick=()=>{base.value=level.value=tool.value=search.value='';return load('clear')};
  toggles();dialog.showModal();await load();
 };
}
