'use strict';
// WebView хранит геометрию отдельно от бизнес-данных. Переносим только известные ключи PIM.
let profileBusy=false;
const layoutKeys=['eventSize','categoryOrder','taskSize','taskPanels','dataPanels','agendaPanels','aiPanels','taskColumns.v1','dataColumns.v1','dataFolders','panels.calendar','panels.mail','panels.settings','panels.talk'].map(k=>'pim.'+k);
function restoreView(profile){
 if(profile.self_test||!profile.layout)return;
 try{
  if(localStorage.getItem('pim.layoutProfile')===profile.layoutId)return;
  for(const k of layoutKeys){
   const value=profile.layout[k];
   if(typeof value==='string'){JSON.parse(value);localStorage.setItem(k,value)}
   else localStorage.removeItem(k)
  }
  localStorage.setItem('pim.layoutProfile',profile.layoutId);
  location.reload();return true
 }catch(e){status(String(e),true)}
}
// Пока размер копии неизвестен, показываем движение без условных процентов.
// Таймер работает независимо от сообщений Rust, в том числе на больших вложениях.
function profileProgress(action){
 const dialog=document.createElement('dialog');
 dialog.className='profileProgress';
 dialog.setAttribute('aria-labelledby','profileProgressTitle');
 dialog.innerHTML=`<h2 id="profileProgressTitle"></h2><p role="status">Подготовка профиля…</p>
 <progress aria-label="Обработано файлов"></progress><p class="row"><span></span><time></time></p>
 <small>Дождитесь завершения операции. Не закрывайте PIM.</small>`;
 dialog.querySelector('h2').textContent={export:'Экспорт профиля',import:'Импорт профиля',previous:'Переключение профиля'}[action];
 const bar=dialog.querySelector('progress'),start=performance.now();
 function tick(){
  const seconds=Math.floor((performance.now()-start)/1000);
  dialog.querySelector('time').textContent=Math.floor(seconds/60)+' мин '+seconds%60+' с';
 }
 dialog.oncancel=e=>e.preventDefault();
 document.body.append(dialog);dialog.showModal();tick();
 const timer=setInterval(tick,1000);
 return {
  update([stage,done,total]){
   dialog.querySelector('[role=status]').textContent=stage;
   dialog.querySelector('span').textContent=total?'Файлов проверено: '+done+' из '+total:'';
   if(total&&done<total){bar.max=total;bar.value=done}
   else bar.removeAttribute('value');
  },
  close(){clearInterval(timer);dialog.close();dialog.remove()}
 }
}
async function profileSettings(body,right){
 const call=(action,path='',work='',update=()=>{})=>{
  const progress=new window.__TAURI__.core.Channel();
  progress.onmessage=update;
  return invoke('profile_transfer',{action,path,work,progress,layout:Object.fromEntries(layoutKeys.map(k=>[k,localStorage.getItem(k)]))})
 };
 function directory(id,label,placeholder){
  return `<label for="${id}">${label}</label><div class="profileDirectory"><input id="${id}" placeholder="${placeholder}">
  <button type="button" class="outline" data-folder="${id}" aria-label="Выбрать: ${label}">Выбрать…</button></div>`
 }
 // В изолированной самопроверке операции переноса профиля заблокированы.
 const info=testingMode?{path:'Тестовый профиль',work:''}:await call('info');
 if(!body.isConnected)return;
 right.innerHTML=`<div class="cap">Текущий профиль</div><p class="letterText">${esc(info.path)}</p><div class="cap">Рабочая папка</div><p class="letterText">${esc(info.work)}</p><hr>
 <p>Профиль содержит письма, вложения, переписку, снимки, настройки и индексы. Файлы из рабочей папки и секреты Windows не копируются.</p>
 <p>Копия не зашифрована. Храните её в защищённом месте. На другом ПК заново задайте пароли и ключи API.</p>`;
 body.innerHTML=`<div class="transfer"><h3>Экспорт профиля</h3>
 ${directory('exportDir','Существующая папка для копии','D:\\Копии')}
 <button class="primary" data-op="export">Экспортировать</button><p class="letterText" id="backupPath"></p>
 <hr><h3>Импорт профиля</h3>
 ${directory('importDir','Папка копии с pim-profile.json','D:\\Копии\\PIM-…')}
 ${directory('workDir','Рабочая папка с файлами','Оставьте пустым для новой папки')}
 <button class="outline" type="button" id="sameWork">Подставить текущую папку</button>
 <p class="sub">Существующие файлы останутся на месте. В выбранной папке PIM создаст недостающие каталоги категорий. Если оставить поле пустым, индексы сохранятся, а файлы будут отображаться как отсутствующие.</p>
 <button class="primary" data-op="import">Импортировать…</button>
 ${info.previous?`<hr><h3>Предыдущий профиль</h3><p class="letterText">${esc(info.previous)}</p><button class="outline" data-op="previous">Вернуться к предыдущему…</button>`:''}</div>`;
 $('sameWork').onclick=()=>$('workDir').value=info.work;
 body.onclick=async e=>{
  const field=e.target.closest('[data-folder]')?.dataset.folder;
  if(field&&!profileBusy){
   const input=$(field);
   try{
    const selected=await invoke('choose_profile_folder',{field});
    if(selected){input.value=selected;input.focus();input.setSelectionRange(selected.length,selected.length)}
   }catch(err){status(String(err),true)}
   return
  }
  const action=e.target.closest('[data-op]')?.dataset.op;if(!action||profileBusy)return;
  const path=$(action==='export'?'exportDir':'importDir').value.trim().replace(/^"|"$/g,'');
  const work=$('workDir').value.trim().replace(/^"|"$/g,'');
  async function perform(){
   if(profileBusy||desk.busy()||notes.busy())throw Error('Завершите текущие операции');
   const progress=profileProgress(action);
   profileBusy=true;
   try{
    if(!await flush()||!await notes.finish()||!await agenda.finish()||!await assistant.finish())throw Error('Завершите текущие операции');
    status('Проверка и копирование профиля…');
    const result=await call(action,path,work,progress.update);
    if(action==='export'){
     $('backupPath').textContent='Копия сохранена · '+result;
     $('importDir').value=result;status('Экспорт завершён')
    }
   }finally{profileBusy=false;progress.close()}
  }
  if(action==='export'){
   try{await perform()}catch(err){$('backupPath').textContent=String(err);status(String(err),true)}
  }else agenda.modal('Переключить профиль?',`<p>${action==='import'?'Открывайте только собственные доверенные копии. Будет создан отдельный профиль.':'Откроется предыдущий профиль.'} Текущий профиль сохранится. PIM перезапустится.</p><p class="letterText">${esc(action==='import'?path:info.previous)}</p>`,perform,'Продолжить')
 }
}
