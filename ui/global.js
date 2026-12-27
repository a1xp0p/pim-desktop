'use strict';
// Один запрос по локальным снимкам разделов. Текст запроса не отправляем ни в сеть, ни модели ИИ.
function globalSearch(){
 const input=$('query'),panel=$('hits');
 let serial=0,timer,index=0,rows=[];
 function hide(){clearTimeout(timer);serial++;panel.hidden=true;input.setAttribute('aria-expanded','false')}
 function position(){
  const r=input.getBoundingClientRect(),w=Math.min(innerWidth-24,Math.max(470,r.width));
  panel.style.width=w+'px';panel.style.left=Math.min(r.left,innerWidth-w-12)+'px';
 }
 async function find(q){
  const found=[],has=values=>values.join(' ').toLowerCase().includes(q);
  const add=(type,title,go)=>found.push({type,title,go});
  for(const t of tasks)if(!t.trash&&has([t.number,t.name,t.description,t.result,t.wait,t.due,states[t.state],catName(t.cat),personName(t.assignee),personName(t.requester),...t.attachments.map(f=>f.name)]))
   add('Задачи',t.name,()=>agenda.task(t.id));
  for(const [id,title,type] of notes.find(q))add(type,title,()=>notes.open(id));
  for(const [id,title] of agenda.mail.matches(q))add('Почта',title,()=>agenda.open('mail',id));
  for(const [id,title] of agenda.calendar.matches(q))add('Календарь',title,()=>agenda.open('calendar',id));
  for(const c of cats)if(has([c.name]))add('Категории',c.name,()=>desk.categories(c.id));
  for(const p of people)if(has([p.name,p.description,catName(p.cat),...Object.values(p.routes)]))add('Контакты',p.name,()=>desk.jump(p.id));
  for(const m of desk.messages(q))add('Сообщения',personName(m.contact)+' · '+m.body.slice(0,120),()=>desk.jump(m.contact,m));
  // Недоступная история ИИ не должна скрывать найденные документы и письма.
  try{for(const c of await assistant.find(q))add('Диалоги ИИ',c.title,()=>assistant.jump(c))}
  catch{found.warning='История ИИ недоступна'}
  return found.sort((a,b)=>Number(b.title.toLowerCase().includes(q))-Number(a.title.toLowerCase().includes(q)));
 }
 async function choose(i){
  const row=rows[i];if(!row)return;
  hide();input.value='';input.blur();
  try{await row.go()}catch(e){status(String(e),true)}
 }
 function mark(i){
  panel.querySelector('.active')?.classList.remove('active');index=i;
  const b=panel.children[i+1];b?.classList.add('active');b?.scrollIntoView({block:'nearest'});
 }
 async function render(ticket){
  const q=input.value.trim().toLowerCase();if(!q||!ready)return hide();
  const result=await find(q);if(ticket!==serial)return;
  rows=result;position();panel.hidden=false;input.setAttribute('aria-expanded','true');
  panel.innerHTML='<p>'+(rows.length?'Найдено · '+rows.length:'Ничего не найдено')+(rows.warning?' · '+rows.warning:'')+'</p>'+
   rows.map(r=>'<button><small>'+esc(r.type)+'</small><span>'+esc(r.title)+'</span></button>').join('');
  panel.scrollTop=0;mark(0);
 }
 function refresh(){hide();const ticket=serial;timer=setTimeout(()=>render(ticket).catch(e=>status(String(e),true)),150)}
 input.oninput=input.onfocus=refresh;
 input.onkeydown=e=>{
  if(e.key==='Escape'){hide();input.value='';e.preventDefault();e.stopPropagation();return}
  if(panel.hidden||!rows.length)return;
  if(e.key==='Enter'&&panel.querySelector('button'))choose(index);
  else if(['ArrowDown','ArrowUp'].includes(e.key))mark((index+rows.length+(e.key==='ArrowDown'?1:-1))%rows.length);
  else return;
  e.preventDefault();
 };
 panel.onclick=e=>{const b=e.target.closest('button');if(b)choose(Array.prototype.indexOf.call(panel.children,b)-1)};
 window.addEventListener('resize',position);
 for(const name of ['pointerdown','focusin'])document.addEventListener(name,e=>{if(e.target!==input&&!panel.contains(e.target))hide()});
 return {find,async test(){
  localFilter='';input.value='инструкция';await render(++serial);
  if(panel.hidden||!rows.some(r=>r.type==='Заметка'))throw Error('global notes');
  await choose(rows.findIndex(r=>r.type==='Заметка'));
  if(!notes.active()||!notes.currentId())throw Error('global navigation');
  await notes.switchTo(false);
 }};
}

// Проверка при запуске работает в фоне. Установка всегда требует явного согласия.
function updatePanel(){
 let busy=false,release=null,info='Проверка ещё не выполнялась.';
 function draw(){
  if(!$('updateInfo'))return;
  $('updateInfo').textContent=info;
  $('checkUpdate').disabled=busy;$('applyUpdate').hidden=!release;$('applyUpdate').disabled=busy;
 }
 async function check(auto=false){
  if(busy)return;
  busy=true;release=null;info='Проверяем GitHub…';draw();
  try{
   release=await invoke('latest_release');
   info=release?'Доступна версия '+release.version+'\n\n'+release.notes:'Более новых стабильных выпусков нет.';
   if(auto&&release){$('settings').textContent='Настройки •';$('settings').title='Доступно обновление PIM '+release.version;status('Доступна PIM '+release.version+' · Настройки → Обновления')}
  }catch{info='Не удалось проверить обновления. Проверьте подключение и повторите попытку.'}
  finally{busy=false;draw()}
 }
 async function install(){
  if(!release||busy)return;
  busy=true;info='Загрузка и проверка подписи…';draw();
  try{
   await invoke('prepare_update',{version:release.version});
   info='Обновление проверено. Для установки нужен перезапуск.';
   // Используем диалог PIM, чтобы отказ и Escape одинаково работали в WebView2.
   const ok=await new Promise(resolve=>{
    const form=agenda.modal('Установить PIM '+release.version+'?','<p>Программа перезапустится. Перед установкой сохраните черновики.</p>',()=>resolve(true),'Установить и перезапустить');
    form.closest('dialog').addEventListener('close',()=>resolve(false),{once:true});
   });
   if(!ok||!$('applyUpdate'))return;
   document.body.inert=true;
   if(profileBusy||desk.busy()||notes.busy()||!await assistant.finish()||!await agenda.finish()||!await flush()||!await notes.finish())throw Error('Завершите текущие операции.');
   await invoke('install_update',{version:release.version});
  }catch(e){info=String(e)}
  finally{document.body.inert=false;busy=false;draw()}
 }
 return {check,mount(body,right){
  body.innerHTML='<div class="buttons"><button class="primary" id="checkUpdate">Проверить обновления</button><button id="applyUpdate">Скачать и установить</button></div><p id="updateInfo"></p>';
  right.innerHTML='<h2>PIM</h2><p>Стабильные выпуски GitHub · Windows x64</p><p>При запуске проверяется наличие новой версии. Предыдущая версия сохраняется в папке .pim-backup рядом с программой.</p>';
  $('settings').textContent='Настройки';$('settings').title='';$('checkUpdate').onclick=()=>check();$('applyUpdate').onclick=install;draw()
 }};
}
