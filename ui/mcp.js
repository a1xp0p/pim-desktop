'use strict';
// Подключения меняет внешний редактор. В чате остаётся только разрешение текущего сеанса.
let currentMcp=null,mcpGeneration=0;
function mcpSelection(){return currentMcp}
function showMcp(value){
 currentMcp=value?.choice||null;
 $('aiMcp').setAttribute('aria-pressed',String(!!currentMcp));
 $('aiMcpInfo').textContent=value?value.label+' · '+(value.write?'Запись с подтверждением':'Только чтение')+'. Ответы получит поставщик ИИ.':'';
 $('aiCross').checked=false;
 $('aiMcp').dispatchEvent(new Event('change'));
}
function resetMcpAccess(){
 ++mcpGeneration;
 const enabled=!!currentMcp;
 showMcp(null);
 if(enabled)return invoke('mcp_access',{enabled:false}).catch(e=>status(String(e),true))
}
document.getElementById('aiMcp').onclick=async()=>{
 if(currentMcp)return resetMcpAccess();
 const generation=++mcpGeneration;
 $('aiMcp').disabled=true;
 try{
  const permission=await invoke('mcp_access',{enabled:true});
  if(generation===mcpGeneration)showMcp(permission);
  else await invoke('mcp_access',{enabled:false});
 }catch(e){$('aiMcpInfo').textContent=String(e)}
 finally{$('aiMcp').disabled=false}
};
