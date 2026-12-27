'use strict';
// Копируем только разрешённые узлы. Исходная разметка письма не попадает в рабочий DOM.
function webAddress(raw){
 try{
  const url=new URL(raw);
  if(['https:','http:'].includes(url.protocol)&&!url.username&&!url.password)return url.href;
 }catch{}
 return ''
}
function safeBody(html,parts=[],mode='edit'){
 const tpl=document.createElement('template');tpl.innerHTML=html;
 const clean=document.createElement('div');
 function copy(node,out,depth){
  if(depth>40)return;
  for(const c of node.childNodes){
   if(c.nodeType===3){out.append(c.data);continue}
   const tag=c.localName;
   if(!tag||['script','style','head','iframe','object','svg','form','template','math'].includes(tag))continue;
   if(tag==='img'){
    const src=c.getAttribute('src')||'',img=document.createElement('img');
    const cid=c.dataset.cid||src.replace(/^cid:/i,'');
    const part=cid&&parts.find(p=>p.id===cid||p.cid===cid);
    if(mode==='task'&&/^[a-f0-9-]{36}$/i.test(c.dataset.image||''))img.dataset.image=c.dataset.image;
    else if(part){img.dataset.cid=part.id;img.src='cid:'+part.id}
    else if(mode==='read'&&webAddress(src).startsWith('https://'))img.dataset.remote=webAddress(src);
    else continue;
    img.alt=c.alt||'Изображение';out.append(img);continue
   }
   const el=['b','strong','i','em','u','s','br','p','div','blockquote','ul','ol','li','pre','code','h1','h2','h3','table','tbody','thead','tr','td','th','span','font','a','hr'].includes(tag)?document.createElement(tag):out;
   if(el!==out){
    if(tag==='a'&&webAddress(c.getAttribute('href')))el.href=el.title=webAddress(c.getAttribute('href'));
    if(tag==='font'&&/^[1-7]$/.test(c.size))el.size=c.size;
    if(c.style?.fontWeight==='bold'||Number(c.style?.fontWeight)>=600)el.style.fontWeight='bold';
    if(c.style?.fontStyle==='italic')el.style.fontStyle='italic';
    if(/^(small|medium|large|x-large|xx-large|[1-4]?\dpx)$/.test(c.style?.fontSize))el.style.fontSize=c.style.fontSize;
    out.append(el)
   }
   copy(c,el,depth+1)
  }
 }
 copy(tpl.content,clean,0);return clean.innerHTML
}
// Адреса в обычном тексте тоже можно открыть. В редакторе используем Ctrl+щелчок.
function linkText(root){
 const it=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),nodes=[];
 while(it.nextNode())if(!it.currentNode.parentElement.closest('a,code,pre'))nodes.push(it.currentNode);
 for(const n of nodes){
  const parts=n.data.split(/(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)])/ig);
  if(parts.length<2)continue;
  n.replaceWith(...parts.map((v,i)=>{
   if(i%2===0||!webAddress(v))return v;
   const a=document.createElement('a');a.textContent=v;a.title=a.href=webAddress(v);return a
  }))
 }
}
document.addEventListener('click',e=>{
 const a=e.target.closest('.mailHTML a[href]');if(!a)return;
 e.preventDefault();
 if(a.isContentEditable&&!e.ctrlKey){status('Ctrl + щелчок открывает ссылку');return}
 invoke('open_web_link',{address:a.href}).catch(err=>status(String(err),true))
});
function richBar(){
 return [['bold','Ж'],['italic','К'],['underline','Ч'],['smaller','A−'],['larger','A+'],['insertUnorderedList','• Список'],['removeFormat','Сброс']].map(([cmd,label])=>`<button type="button" data-format="${cmd}">${label}</button>`).join('')
}
function bindRich(bar,editor,input){
 bar.onmousedown=e=>{
  const cmd=e.target.dataset.format;if(!cmd)return;
  e.preventDefault();editor.focus();
  if(cmd==='larger'||cmd==='smaller'){
   const size=+document.queryCommandValue('fontSize')||3;
   document.execCommand('fontSize',false,String(Math.max(1,Math.min(7,size+(cmd==='larger'?1:-1)))))
  }else document.execCommand(cmd);
  input()
 };
 editor.ondrop=e=>e.preventDefault();
 editor.onblur=()=>linkText(editor)
}
// Снимки задач используют то же локальное хранилище PNG, что и заметки.
function taskEditor(root,t,write){
 const el=root.querySelector('.mailHTML');
 if(t.rich)el.innerHTML=safeBody(t.rich,[],'task');else el.innerText=t.description;
 linkText(el);
 function show(img,blob){
  if(!img.isConnected)return;
  const url=URL.createObjectURL(blob);
  img.onload=img.onerror=()=>URL.revokeObjectURL(url);img.src=url
 }
 for(const img of el.querySelectorAll('img[data-image]'))invoke('load_image',{id:img.dataset.image}).then(bytes=>show(img,new Blob([bytes],{type:'image/png'}))).catch(()=>img.alt='Снимок недоступен');
 function input(){
  const clean=el.cloneNode(true);linkText(clean);
  write('description',el.innerText);write('rich',safeBody(clean.innerHTML,[],'task'))
 }
 bindRich(root.querySelector('.richBar'),el,input);
 el.oninput=input;
 el.onpaste=async e=>{
  e.preventDefault();
  const file=Array.from(e.clipboardData.files).find(f=>/^image\/(png|jpeg|webp)$/.test(f.type));
  if(!file){
   const html=e.clipboardData.getData('text/html');
   if(html)document.execCommand('insertHTML',false,safeBody(html));
   else document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));
   return
  }
  const range=getSelection().getRangeAt(0).cloneRange();
  try{
   const bitmap=await createImageBitmap(file),canvas=document.createElement('canvas');
   canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);bitmap.close();
   const png=await new Promise(ok=>canvas.toBlob(ok,'image/png'));
   const id=await invoke('store_image',new Uint8Array(await png.arrayBuffer()));
   if(!el.isConnected||!el.contains(range.startContainer))throw Error('Карточка изменилась, вставьте снимок повторно');
   const img=document.createElement('img');img.dataset.image=id;
   range.deleteContents();range.insertNode(img);range.setStartAfter(img);range.collapse(true);
   getSelection().removeAllRanges();getSelection().addRange(range);show(img,png);input()
  }catch(err){status(String(err),true)}
 }
}
