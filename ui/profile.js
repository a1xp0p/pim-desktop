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
async function profileSettings(body,right){
 const call=(action,path='',work='')=>invoke('profile_transfer',{action,path,work,layout:Object.fromEntries(layoutKeys.map(k=>[k,localStorage.getItem(k)]))});
 // В изолированной самопроверке операции переноса профиля заблокированы.
 const info=testingMode?{path:'Тестовый профиль',work:''}:await call('info');
 if(!body.isConnected)return;
 right.innerHTML=`<div class="cap">Текущий профиль</div><p class="letterText">${esc(info.path)}</p><div class="cap">Рабочая папка</div><p class="letterText">${esc(info.work)}</p><hr>
 <p>Профиль содержит письма, вложения, переписку, снимки, настройки и индексы. Файлы из рабочей папки и секреты Windows не копируются.</p>
 <p>Копия не зашифрована. Храните её в защищённом месте. На другом ПК заново задайте пароли и ключи API.</p>`;
 body.innerHTML=`<div class="transfer"><h3>Экспорт профиля</h3>
 <label>Существующая папка для копии<input id="exportDir" placeholder="D:\\Копии"></label>
 <button class="primary" data-op="export">Экспортировать</button><p class="letterText" id="backupPath"></p>
 <hr><h3>Импорт профиля</h3>
 <label>Папка копии с pim-profile.json<input id="importDir" placeholder="D:\\Копии\\PIM-…"></label>
 <label>Рабочая папка с файлами<input id="workDir" placeholder="Оставьте пустым для новой папки"></label>
 <button class="outline" type="button" id="sameWork">Подставить текущую папку</button>
 <p class="sub">Существующие файлы останутся на месте. В выбранной папке PIM создаст недостающие каталоги категорий. Если оставить поле пустым, индексы сохранятся, а файлы будут отображаться как отсутствующие.</p>
 <button class="primary" data-op="import">Импортировать…</button>
 ${info.previous?`<hr><h3>Предыдущий профиль</h3><p class="letterText">${esc(info.previous)}</p><button class="outline" data-op="previous">Вернуться к предыдущему…</button>`:''}</div>`;
 $('sameWork').onclick=()=>$('workDir').value=info.work;
 body.onclick=async e=>{
  const action=e.target.closest('[data-op]')?.dataset.op;if(!action||profileBusy)return;
  const path=$(action==='export'?'exportDir':'importDir').value.trim().replace(/^"|"$/g,'');
  const work=$('workDir').value.trim().replace(/^"|"$/g,'');
  async function perform(){
   if(profileBusy||desk.busy()||notes.busy()||!await flush()||!await notes.finish()||!await agenda.finish()||!await assistant.finish())throw Error('Завершите текущие операции');
   profileBusy=true;document.body.inert=true;
   try{
    status('Проверка и копирование профиля…');
    const result=await call(action,path,work);
    if(action==='export'){
     $('backupPath').textContent='Копия сохранена · '+result;
     $('importDir').value=result;status('Экспорт завершён')
    }
   }finally{profileBusy=false;document.body.inert=false}
  }
  if(action==='export'){
   try{await perform()}catch(err){$('backupPath').textContent=String(err);status(String(err),true)}
  }else agenda.modal('Переключить профиль?',`<p>${action==='import'?'Открывайте только собственные доверенные копии. Будет создан отдельный профиль.':'Откроется предыдущий профиль.'} Текущий профиль сохранится. PIM перезапустится.</p><p class="letterText">${esc(action==='import'?path:info.previous)}</p>`,perform,'Продолжить')
 }
}
