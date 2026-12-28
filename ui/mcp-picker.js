'use strict';
// Общий диалог PIM и редактора. Адрес 1С не равен адресу HTTP-публикации.
async function pickOneC(load,install,add){
 const d=document.createElement('dialog');
 d.id='oneCPicker';
 d.innerHTML=`<style>
 #oneCPicker{padding:22px;border:none;border-radius:16px;background:white;color:#24374a;width:min(760px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 70px #1235;font:14px/1.45 "Segoe UI",sans-serif}
 #oneCPicker::backdrop{background:#10283f66}
 #oneCPicker .line{display:flex;align-items:center;gap:10px;margin:8px 0}
 #oneCPicker input:not([type=checkbox]),#oneCPicker select{min-width:0;width:100%;padding:8px;border:1px solid #c2cdd8;border-radius:7px;background:white;color:#193450}
 #oneCPicker button{padding:8px 12px;background:#edf2f6;border:0;border-radius:8px;color:#183852;cursor:pointer}
 #oneCPicker .primary{background:#166a68;color:white}
 #oneCPicker button:disabled{opacity:.5;cursor:default}
 #oneCPicker .bases{overflow:auto;max-height:35vh}
 #oneCPicker article{padding:9px;border-bottom:1px solid #dae3eb;overflow-wrap:anywhere}
 #oneCPicker article:has(:checked){background:#eff9f8}
 #oneCPicker label{display:flex;gap:10px;align-items:center;cursor:pointer;font-size:14px}
 #oneCPicker small{display:block;color:#54677a;font-size:13px}
 #oneCPicker output{white-space:pre-wrap;display:block;color:#814421}
 </style>
 <div class="line"><strong style="font-size:19px;flex:1">Базы 1С на компьютере</strong><button data-close>Закрыть</button></div>
 <input type="search" placeholder="Поиск по названию или адресу">
 <div class="bases"></div>
 <div class="line"><button class="primary">Добавить выбранные</button><small>Укажите адрес сервиса /hs/mcp-1c или каталог выгрузки XML. Доступ к данным потребует отдельной настройки.</small></div>
 <details><summary style="cursor:pointer">Установка расширения MCP_HTTPService</summary>
 <small>Только для файловых и серверных баз. Создайте резервную копию. Расширение заменит одноимённое. После установки опубликуйте HTTP-сервис.</small>
 <select aria-label="Конфигуратор"></select>
 <div class="line"><input placeholder="Администратор 1С" autocomplete="off"><input type="password" placeholder="Пароль 1С" autocomplete="new-password"></div>
 <small>Общие реквизиты для выбранных баз. Пароль не сохраняется, но виден в командной строке Конфигуратора.</small>
 <button data-install>Установить расширение…</button></details>
 <output role="status">Чтение списка запуска 1С…</output>`;
 const q=s=>d.querySelector(s),out=q('output'),list=q('.bases'),platform=q('select'),save=q('.primary'),run=q('[data-install]'),pass=q('[type=password]');
 let busy=false;
 const rows=[],selected=()=>rows.filter(r=>r.box.checked);
 function refresh(){
  const s=selected();save.disabled=busy||!s.length;run.disabled=busy||!platform.value||!s.length||s.some(r=>r.item.kind==='web');
  save.textContent='Добавить выбранные ('+s.length+')';
 }
 q('[data-close]').onclick=()=>d.close();
 d.oncancel=e=>{if(busy)e.preventDefault()};
 d.onclose=()=>{pass.value='';d.remove()};
 d.onkeydown=e=>{
  if(e.key!=='Enter'||e.isComposing)return;
  e.stopPropagation();e.preventDefault();
  if(e.ctrlKey)return save.click();
  const inputs=[...d.querySelectorAll('input,select')].filter(x=>x.offsetWidth&&!x.disabled);
  inputs[(inputs.indexOf(e.target)+1)%inputs.length]?.focus()
 };
 document.body.append(d);refresh();d.showModal();
 try{
  const {entries,platforms}=await load();
  for(const path of platforms)platform.add(new Option(path,path));
  if(!platforms.length)platform.add(new Option('Конфигуратор 1С не найден',''));
  for(const item of entries){
   const el=document.createElement('article');
   el.innerHTML='<label><input type="checkbox"><span><b></b><small></small></span></label><div hidden><div class="line"><input placeholder="Название"><input placeholder="URL HTTP-сервиса"><input placeholder="Папка XML"></div></div>';
   const [box,name,url,dump]=el.querySelectorAll('input');
   el.querySelector('b').textContent=name.value=item.name;
   el.querySelector('small').textContent=({file:'Файловая',server:'Серверная',web:'Веб'})[item.kind]+' · '+item.target;
   url.value=item.url;
   box.onchange=()=>{el.querySelector('div').hidden=!box.checked;refresh()};
   rows.push({el,item,box,name,url,dump});list.append(el)
  }
  out.textContent=rows.length?'':'Базы не найдены в списках 1C\\1CEStart';
 }catch(e){out.textContent=String(e)}
 q('[type=search]').oninput=e=>{for(const r of rows)r.el.hidden=!r.el.textContent.toLowerCase().includes(e.target.value.toLowerCase().trim())};
 function lock(value){busy=value;d.querySelectorAll('input,button,select').forEach(x=>x.disabled=value);refresh()}
 save.onclick=async()=>{
  lock(true);
  try{
   const data=selected().map(r=>({name:r.name.value.trim(),url:r.url.value.trim(),dump:r.dump.value.trim()}));
   if(data.some(r=>!r.name||(!r.url&&!r.dump)))throw Error('Для каждой базы нужны название и URL или папка XML');
   await add(data);d.close()
  }catch(e){out.textContent=String(e)}finally{lock(false)}
 };
 run.onclick=async()=>{
  lock(true);out.textContent='Ожидаем подтверждение и результат Конфигуратора…';
  try{out.textContent=await install({ids:selected().map(r=>r.item.id),platform:platform.value,user:q('details input').value,password:pass.value})}
  catch(e){out.textContent=String(e)}finally{pass.value='';lock(false)}
 };
 refresh()
}
