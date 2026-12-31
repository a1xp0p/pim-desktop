'use strict';
// Общий интерфейс Desktop и Android. Состояние читается локально,
// запрос в сеть запускается только кнопкой выбранного маршрута.
function telegramIndicator(parent,call){
 const line=document.createElement('small');
 line.style.cssText='display:block;overflow-wrap:anywhere;margin:5px 0';
 line.textContent='Маршрут Telegram…';parent.append(line);
 async function update(){
  if(!line.isConnected)return;
  if(!document.hidden){
   try{
    const {active}=await call('routeStatus');
    line.textContent=active.length?'● Telegram · '+active.join(' / '):'○ Telegram · нет активного соединения';
   }catch{line.textContent='○ Маршрут Telegram неизвестен'}
  }
  if(line.isConnected)setTimeout(update,3000)
 }
 update()
}

function telegramDiagnostics(parent,call,fields){
 function make(root,tag,text=''){
  const el=document.createElement(tag);el.textContent=text;root.append(el);return el
 }
 const panel=make(parent,'details');
 panel.style.cssText='margin:10px 0;overflow-wrap:anywhere';
 make(panel,'summary','Проверка маршрутов Telegram');
 make(panel,'p','Проверяется один маршрут с текущими полями формы. Вход и сохранение не требуются. Время включает установку соединения.');
 const dc=make(make(panel,'label','Дата-центр '),'select');
 for(let i=0;i<=5;i++)make(dc,'option',i?'DC'+i:'Основной (до входа DC2)').value=i;
 const mode=make(make(panel,'label','Тип подключения '),'select');
 make(mode,'option','Сообщения');make(mode,'option','Медиа');
 const list=make(panel,'div');
 list.style.cssText='max-height:36vh;overflow:auto';
 let version=0;
 async function render(){
  const rev=++version;
  if(!panel.open)return;
  list.textContent='Получение списка…';
  const options={dc:Number(dc.value)||undefined,media:mode.selectedIndex===1,
   proxy:fields.proxy.checked,tcp:fields.tcp.checked,h2:fields.h2.checked,
   workers:fields.workers.value,gateways:fields.gateways.value};
  try{
   const data=await call('routeList',options);
   if(rev!==version)return;
   list.replaceChildren();list.scrollTop=0;
   options.dc=data.dc;
   make(list,'p','DC'+data.dc+' · '+(options.proxy?'Без перехода на запасной маршрут':'Напрямую, TG WS Proxy выключен'));
   for(const route of data.routes){
    const row=make(list,'div');
    row.style.cssText='padding:8px 0;border-top:1px solid #87999055;display:flex;align-items:center;gap:6px;flex-wrap:wrap';
    const name=make(row,'span',route);name.style.cssText='flex:1 1 155px;min-width:0';
    const test=make(row,'button','Проверить');test.type='button';
    test.setAttribute('aria-label','Проверить '+route);
    const result=make(row,'small');result.style.flexBasis='100%';result.setAttribute('role','status');
    test.onclick=async()=>{
     test.disabled=true;result.textContent='Ожидаем ответ Telegram…';
     try{
      const {error,ms}=await call('routeTest',{...options,route});
      result.textContent=(error?'✕ '+error:'✓ Telegram ответил')+' · '+ms+' мс'
     }catch(e){result.textContent=String(e)}
     finally{test.disabled=false}
    }
   }
  }catch(e){if(rev===version)list.textContent=String(e)}
 }
 panel.ontoggle=render;dc.onchange=mode.onchange=render;
 for(const key of ['workers','gateways','tcp','proxy','h2'])fields[key].addEventListener('input',render)
}
