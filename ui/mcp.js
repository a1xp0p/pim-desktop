'use strict';
// Подключение действует только на этом устройстве. Пароль никогда не читается в интерфейс.
async function mcpSettings(body,right,reload){
 const form=document.createElement('form');
 form.id='mcpForm';body.append(form);
 right.innerHTML='<div class="cap">Настройки ИИ</div><h2>MCP · 1С</h2><p>Выберите инструменты, которыми сможет пользоваться модель. В контексте чата отдельно разрешите доступ на один запрос.</p><p>Результаты могут содержать данные базы и код. Ответ модели останется в истории. Используйте учётную запись только для чтения.</p><p>Пароль хранится в Windows. Подключение и разрешения не переносятся при экспорте профиля.</p>';
 const data=await invoke('mcp_settings');
 if(!form.isConnected)return;
 const s=data.settings;
 right.insertAdjacentHTML('beforeend','<details><summary>mcp-1c-rust · MIT</summary><p style="white-space:pre-wrap">'+esc(data.license)+'</p></details>');
 form.innerHTML=`<label>Источник<select id="mcpMode"><option value="http">HTTP-сервис 1С</option><option value="reference">Справка BSL и формы · без базы</option><option value="epf">Открытая база · MCPConnector.epf</option><option value="offline">XML-выгрузка</option></select></label>
 <div id="mcpEpf"><p>Откройте MCPConnector.epf в 1С на этом компьютере. Введите порт и код, подключитесь и оставьте обработку открытой. Код действует пять минут. После перезапуска PIM повторите сопряжение.</p>
 <button type="button" class="outline" id="epfPair">Получить новый код</button> <button type="button" id="epfStop">Отключить</button><p id="epfCode"></p></div>
 <div id="mcpHttp"><label>Адрес сервиса<input name="endpoint" type="url" placeholder="https://example.org/base/hs/mcp-1c"></label>
 <label>Пользователь<input name="user" autocomplete="off"></label>
 <label>Пароль<input name="password" type="password" autocomplete="new-password"></label>
 <label class="aiCheck"><input type="checkbox" name="clear">Удалить сохранённый пароль</label></div>
 <label id="mcpFolder">Папка с Configuration.xml<input name="dump"></label>
 <h3>Доступ модели</h3><div id="mcpTools"></div>
 <div class="aiButtons"><button id="mcpTest" type="button" class="outline">Проверить</button><button class="primary">Сохранить</button></div><p role="status"></p>`;
 const f=form.elements,mode=$('mcpMode'),message=form.querySelector('[role=status]');
 for(const start of [true,false]){
  const out=$('epfCode');
  $(start?'epfPair':'epfStop').onclick=async()=>{
   try{const r=await invoke('mcp_epf',{start});out.textContent=r?'Порт '+r.port+' · Код '+r.code:'Отключено'}catch(e){out.textContent=String(e)}
  }
 }
 mode.value=s.reference?'reference':s.epf?'epf':s.dump?'offline':'http';f.endpoint.value=s.url;f.user.value=s.user;f.dump.value=s.dump;
 f.password.placeholder=s.secret?'Сохранён для текущего адреса и логина':'Не задан';
 mode.onchange=()=>{
  const offline=mode.value==='offline';
  $('mcpEpf').hidden=mode.value!=='epf';$('mcpHttp').hidden=mode.value!=='http';f.endpoint.disabled=mode.value!=='http';$('mcpFolder').hidden=!offline;
  $('mcpTools').innerHTML=data[mode.value==="epf"?"http":mode.value].map(t=>`<label class="aiCheck"><input name="access" type="checkbox" value="${esc(t.name)}" ${s.allowed.includes(t.name)?'checked':''}><span>${esc(t.description)}<br><small>${esc(t.name)}</small></span></label>`).join('');
  message.textContent='';
 };
 mode.onchange();
 const action=async save=>{
  if(form.inert)return;
  form.inert=true;message.textContent=save?'Сохранение…':'Проверка…';
  const offline=mode.value==='offline';
  const settings={id:s.id,reference:mode.value==='reference',epf:mode.value==='epf',url:mode.value==='http'?f.endpoint.value.trim():'',user:mode.value==='http'?f.user.value.trim():'',dump:offline?f.dump.value.trim():'',allowed:[...form.querySelectorAll('[name=access]:checked')].map(n=>n.value)};
  try{
   const password=mode.value!=='http'||f.clear.checked?'':f.password.value||null;
   const reply=await invoke(save?'mcp_save':'mcp_check',{settings,password});
   if(!form.isConnected)return;
   if(save){reload();status('Настройки MCP сохранены')}else message.textContent=reply;
  }catch(e){message.textContent=String(e)}finally{form.inert=false}
 };
 $('mcpTest').onclick=()=>action(false);
 form.onsubmit=e=>{e.preventDefault();action(true)};
}
