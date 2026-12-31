'use strict';
// Пользовательские инструменты — инструкции без исполняемого кода. Разрешения встроенных функций остаются отдельными.
function templateEditor(root,templates=[]){
 function append(t={}){
  const row=document.createElement('fieldset');
  row.dataset.id=t.id||crypto.randomUUID();
  row.innerHTML=`<label>Название<input maxlength="100" required value="${esc(t.title||'')}" placeholder="Ответ на письмо"></label>
   <label>Когда применять<input maxlength="350" value="${esc(t.hint||'')}" placeholder="При подготовке ответа заказчику"></label>
   <label>Инструкция для ИИ<textarea maxlength="8000" required rows="4">${esc(t.algorithm||'')}</textarea></label>
   <label class="aiCheck"><input type="checkbox" ${t.auto?'checked':''}>Предлагать модели автоматически</label>
   <button type="button">Убрать инструмент</button>`;
  root.append(row);row.querySelector('button').onclick=()=>row.remove();return row
 }
 templates.forEach(append);
 $('newAiTool').onclick=()=>append().querySelector('input').focus();
 return ()=>{
  const names=new Set();
  return [...root.children].map(r=>{
   const [title,hint,algorithm,auto]=r.querySelectorAll('input,textarea');
   const key=title.value.trim().toLowerCase();
   if(!key||!algorithm.value.trim()||names.has(key))throw Error('Нужны уникальное название и непустая инструкция');
   names.add(key);return {id:r.dataset.id,title:title.value.trim(),hint:hint.value.trim(),algorithm:algorithm.value.trim(),auto:auto.checked}
  })
 }
}
// Вложения выбираются только для следующего сообщения. В историю попадают имена файлов, но не их байты.
function aiExtras(){
 let files=[];
 const picker=$('aiPickFiles'),menu=$('aiTemplate'),list=$('aiFilesList');
 function draw(){
  list.innerHTML=files.map((f,i)=>`<button data-index="${i}" type="button" title="Убрать">× ${esc(f.name)} · ${Math.ceil(f.size/1024)} КБ</button><label title="По умолчанию модели передаётся только результат местного чтения. Для визуального анализа можно отправить оригинал."><input type="checkbox" data-original="${i}" ${f.original?'checked':''}> Передать оригинал</label>`).join('')
 }
 $('aiAttachments').onclick=()=>picker.click();
 picker.onchange=()=>{
  const all=files.concat([...picker.files]);picker.value='';
  if(all.length>6||all.reduce((a,f)=>a+f.size,0)>10*1024*1024){$('aiInfo').textContent='До 6 файлов и 10 МБ на один запрос';return}
  files=all;draw()
 };
 list.onclick=e=>{const b=e.target.closest('button');if(b){files.splice(+b.dataset.index,1);draw()}};
 // Выбор действует только на этот файл текущего запроса.
 list.onchange=e=>{if(e.target.dataset.original!==undefined)files[+e.target.dataset.original].original=e.target.checked};
 async function payload(){
  return Promise.all(files.map(async f=>{
   const ext=f.name.split('.').pop().toLowerCase();
   if(f.original&&['txt','log','md','csv','json','xml','html','rs','js','css','yaml','yml','sql','bsl','py'].includes(ext)){
    if(f.size>512*1024)throw Error('Текстовый файл больше 512 КБ');
    return {name:f.name,kind:'text',data:await f.text()}
   }
   const mime={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}[ext];
   if(f.original&&!mime)throw Error('Выберите текст, изображение, PDF или документ Office');
   const reader=new FileReader();
   const base64=await new Promise((ok,fail)=>{reader.onload=()=>ok(reader.result.split(',')[1]);reader.onerror=()=>fail(Error('Не удалось прочитать файл'));reader.readAsDataURL(f)});
   if(!f.original)return {name:f.name,kind:'local',data:base64};
   return {name:f.name,kind:mime.startsWith('image/')?'image':ext==='pdf'?'pdf':'office',data:'data:'+mime+';base64,'+base64}
  }))
 }
 function update(templates,stats){
  const prev=menu.value;
  menu.innerHTML='<option value="">Выбрать инструмент…</option>'+templates.map(t=>`<option value="${esc(t.id)}" title="${esc(t.hint)}">${esc(t.title)}</option>`).join('');
  if(templates.some(t=>t.id===prev))menu.value=prev;
  const u=$('aiUsage');
  u.textContent=stats?[
   stats.missing===stats.requests?'Модель не сообщила число токенов':(stats.missing?'Не менее ':'')+stats.total.toLocaleString('ru-RU')+' токенов',
   stats.missing===stats.requests?'':'Вход '+stats.input+' · Выход '+stats.output,
   stats.model+' · '+(stats.ms/1000).toFixed(1)+' с',
   'Запросов '+stats.requests+' · Вызовов инструментов '+stats.calls,
   stats.peak?'Пик входа ≈ '+stats.peak+' токенов · исключено пар '+stats.removed+' · раундов '+stats.dropped:'',
   stats.corrections?'Ошибок для исправления · '+stats.corrections:'',
   stats.meter?'За вопрос · '+aiMoney(stats.meter)+' · снимков '+stats.meter.snapshots+' · из памяти '+stats.meter.hits:'',
   stats.meter?.warning?'Достигнуто 80% бюджета':'',
   stats.stop,
   'Материалов '+stats.items+' · Файлов '+stats.files
  ].filter(Boolean).join('\n'):'';
  menu.onchange=()=>{$('aiInfo').textContent=templates.find(t=>t.id===menu.value)?.hint||''}
 }
 return {payload,update,names:()=>files.map(f=>f.name),clear(){files=[];menu.value='';draw()},
  selected:ts=>ts.find(t=>t.id===menu.value),
  rules:ts=>ts.filter(t=>t.auto||menu.value===t.id).map(t=>[menu.value===t.id?'Примени выбранный инструмент':'Инструмент по условию',t.title,t.hint,t.algorithm].join('\n')).join('\n\n')}
}
