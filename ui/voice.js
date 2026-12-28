// Один микрофон для всех редакторов. Сеанс привязан к конкретному полю,
// чтобы запоздавший ответ не попал в другой диалог или профиль.
const dictation=(()=>{
 let current;
 const limit=120*16000;
 function release(s){
  clearInterval(s.timer);
  clearTimeout(s.timeout);
  s.stream?.getTracks().forEach(t=>t.stop());
  s.node?.disconnect();
  s.node?.port.close();
  if(s.context && s.context.state!=='closed')s.context.close().catch(()=>{});
 }
 function finish(s,message=''){
  if(current!==s)return;
  current=null;
  release(s);
  s.observer.disconnect();
  s.button.textContent='🎙 Диктовать';
  s.button.classList.remove('recording');
  s.button.title='Голосовой ввод на русском языке · до 2 минут';
  s.note.textContent=message;
 }
 function cancel(field){
  if(current && current.field===field)finish(current);
 }
 function valid(s){
  if(current!==s)return false;
  if(!s.field.isConnected||!s.field.getClientRects().length||s.field.closest('[inert]')){
   finish(s);return false;
  }
  return true;
 }
 // Используем актуальную позицию курсора и штатный обработчик черновика.
 // Не обрезаем текст и не заменяем выделение, если превышен лимит поля.
 function insert(field,text){
  const a=field.selectionStart,b=field.selectionEnd,value=field.value;
  if(a && !/\s$/.test(value.slice(0,a)))text=' '+text;
  if(b<value.length && !/^[\s.,!?…:;)]/.test(value.slice(b)))text+=' ';
  if(field.maxLength>=0 && value.length-(b-a)+text.length>field.maxLength)
   return 'Недостаточно места в поле. Сократите текст и повторите диктовку.';
  field.setRangeText(text,a,b,'end');
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.focus();
  return '';
 }
 async function recognize(s){
  release(s);
  s.button.textContent='Отменить';
  s.button.title='Отменить вставку текста';
  s.button.classList.remove('recording');
  s.note.textContent='Распознаю…';
  try{
   const text=(await invoke('dictate',new Uint8Array(s.pcm.buffer,0,s.size*2))).trim();
   if(valid(s))finish(s,text?insert(s.field,text):'Речь не распознана. Попробуйте ещё раз.');
  }catch(err){finish(s,String(err))}
 }
 function stop(s){
  if(current!==s||!s.recording)return;
  s.recording=false;
  clearInterval(s.timer);
  s.node.port.postMessage('stop');
  s.stream.getTracks().forEach(t=>t.stop());
  s.timeout=setTimeout(()=>finish(s,'Не удалось завершить запись'),3000);
 }
 async function start(field,button,note,source){
  const s=current={field,button,note,size:0};
  s.observer=new MutationObserver(()=>valid(s));
  s.observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','inert','class','style']});
  button.textContent='Отменить';
  button.title='Отменить диктовку';
  note.textContent='Подключаю микрофон…';
  try{
   const ctx=s.context=new AudioContext({sampleRate:16000});
   await ctx.resume();
   if(!valid(s))return;
   await ctx.audioWorklet.addModule('recorder.js');
   if(!valid(s))return;
   // Разрешение на доступ может прийти уже после закрытия чата.
   s.stream=await source(ctx);
   if(!valid(s)){release(s);return}
   s.pcm=new Int16Array(limit);
   const node=s.node=new AudioWorkletNode(ctx,'pim-recorder',{channelCount:1,channelCountMode:'explicit'});
   node.port.onmessage=({data})=>{
    if(current!==s)return;
    if(data===null)return recognize(s);
    const part=data.subarray(0,limit-s.size);
    s.pcm.set(part,s.size);s.size+=part.length;
    if(s.size===limit)stop(s);
   };
   node.onprocessorerror=()=>finish(s,'Ошибка записи звука');
   s.stream.getAudioTracks()[0].onended=()=>stop(s);
   ctx.createMediaStreamSource(s.stream).connect(node).connect(ctx.destination);
   s.recording=true;
   s.button.classList.add('recording');
   button.textContent='■ Стоп';
   button.title='Остановить и распознать речь';
   const since=Date.now();
   const tick=()=>{
    const sec=Math.floor((Date.now()-since)/1000);
    note.textContent='Запись '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
    if(sec>=120)stop(s);
   };
   tick();s.timer=setInterval(tick,250);
  }catch(err){
   finish(s,err.name==='NotAllowedError'?'Разрешите PIM доступ к микрофону в Windows и в окне приложения.':'Не удалось начать запись. Проверьте микрофон. '+err.message);
  }
 }
 function attach(field,before){
  const button=document.createElement('button'),note=document.createElement('small');
  button.type='button';button.className='voiceButton';button.textContent='🎙 Диктовать';
  button.title='Голосовой ввод на русском языке · до 2 минут';
  note.className='voiceNote';note.setAttribute('role','status');
  before.before(button,note);
  button.onclick=()=>{
   if(!current)return start(field,button,note,()=>navigator.mediaDevices.getUserMedia({audio:true}));
   if(current.field!==field){note.textContent='Завершите диктовку в другом окне';return}
   if(current.recording)stop(current);else cancel(field);
  };
 }
 document.addEventListener('keydown',e=>{
  if(current&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish(current)}
 },true);
 window.addEventListener('pagehide',()=>{if(current)finish(current)});
 // Самопроверка использует искусственную тишину без доступа к микрофону.
 async function test(field){
  // В форме могут быть и другие кнопки, например словарь помощника.
  const button=field.form.querySelector(".voiceButton"),note=button.nextElementSibling;
  field.value="До после";
  field.setSelectionRange(2,2);
  if(insert(field,"слово")||field.value!=="До слово после")throw Error("voice insertion");
  field.value="";
  await start(field,button,note,ctx=>{
   const dest=ctx.createMediaStreamDestination(),osc=ctx.createConstantSource();
   osc.offset.value=0;osc.connect(dest);osc.start();return dest.stream;
  });
  if(!current?.recording)throw Error("voice start "+note.textContent);
  for(let i=0;i<60&&current&&current.size<8000;i++)await new Promise(r=>setTimeout(r,50));
  if(!current?.size)throw Error("voice capture "+note.textContent);
  button.click();
  for(let i=0;i<200&&current;i++)await new Promise(r=>setTimeout(r,50));
  if(!note.textContent.startsWith("Речь не распознана")||field.value)throw Error("voice stop "+note.textContent);
  note.textContent="";
 }
 return {attach,cancel,test,busy:field=>current?.field===field};
})();
