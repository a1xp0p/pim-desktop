'use strict';
// Поддерживаем ограниченный Markdown. Весь текст модели экранируется,
// ссылки на карточки сверяются с журналом именно этого ответа.
function aiMarkdown(source,ids){
 function inline(text){
  const token=/(!?)\[([^\]\n]{1,500})\]\(([^()\s]{1,4096})\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|https:\/\/[^\s<>"()]+/g;
  let html='',pos=0;
  for(const m of text.matchAll(token)){
   html+=esc(text.slice(pos,m.index));pos=m.index+m[0].length;
   const [raw,image,label,target,code,bold]=m;
   if(code){html+='<code>'+esc(code)+'</code>';continue}
   if(bold){html+='<strong>'+esc(bold)+'</strong>';continue}
   const url=webAddress(target||raw),id=target?.slice(4);
   if(target?.startsWith('pim:')&&ids.has(id)){
    html+='<button type="button" class="aiLink" data-open="'+esc(id)+'">'+esc(label)+' ↗</button>';
   }else if(url.startsWith('https://')){
    // Не загружаем картинки из ответа автоматически даже при повторном открытии истории.
    html+='<button type="button" class="aiLink" data-'+(image?'image':'web')+'="'+esc(url)+'" title="'+esc(url)+'">'+(image?'▧ Показать · ':'')+esc(label||url)+(label?' · '+esc(new URL(url).host):'')+'</button>';
   }else html+=esc(raw);
  }
  return html+esc(text.slice(pos))
 }
 const lines=source.replace(/\r\n?/g,'\n').split('\n'),out=[];
 const cells=line=>line.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(x=>x.trim().replaceAll('\\|','|'));
 const row=(values,tag)=>'<tr>'+values.map(v=>'<'+tag+'>'+inline(v)+'</'+tag+'>').join('')+'</tr>';
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(!line.trim())continue;
  if(/^\s*\x60{3}/.test(line)){
   const block=[];
   while(++i<lines.length&&!/^\s*\x60{3}/.test(lines[i]))block.push(lines[i]);
   out.push('<pre><code>'+esc(block.join('\n'))+'</code></pre>');continue
  }
  if(line.includes('|')&&lines[i+1]?.includes('|')){
   const head=cells(line),sep=cells(lines[i+1]);
   if(head.length===sep.length&&sep.every(s=>/^:?-{2,}:?$/.test(s))){
    out.push('<div class="aiGrid"><table><thead>'+row(head,'th')+'</thead><tbody>');i++;
    while(lines[i+1]?.includes('|'))out.push(row(cells(lines[++i]),'td'));
    out.push('</tbody></table></div>');continue
   }
  }
  const heading=line.match(/^#{1,6}\s+(.+)/),list=line.match(/^\s*([-*+]|\d+\.)\s+/);
  if(heading)out.push('<h3>'+inline(heading[1])+'</h3>');
  else if(list){
   const ordered=/\d/.test(list[1]),tag=ordered?'ol':'ul',marker=ordered?/^\s*\d+\.\s+/:/^\s*[-*+]\s+/;
   out.push('<'+tag+'>');
   while(i<lines.length&&marker.test(lines[i])){
    out.push('<li>'+inline(lines[i].replace(marker,''))+'</li>');i++
   }
   i--;
   out.push('</'+tag+'>')
  }else out.push('<p>'+inline(line)+'</p>')
 }
 return out.join('')
}

// Упоминание само по себе не даёт прав на чтение. В модель уходят
// только связи с карточками, которые пользователь добавил в контекст.
const aiWords={task:'Задача',mail:'Письмо',event:'Событие',message:'Сообщение',person:'Контакт',note:'Заметка',file:'Файл',record:'Запись',service:'ИТ-сервис',category:'Категория',chat:'Диалог'};
function aiMentions(text){
 return [...text.matchAll(/(?<![\p{L}\p{N}_.+@-])@(?:"([^"\n]+)"|([\p{L}\p{N}_-]+))/gu)].map(m=>({name:m[1]||m[2],start:m.index,end:m.index+m[0].length}))
}
function aiContactMatches(person,name){
 const value=person.title.replaceAll('"','”').toLowerCase(),q=name.toLowerCase();
 return person.kind==='person'&&(value===q||value.split(/\s+/).includes(q))
}
// Эти слова обозначают источник данных. Они не выбирают подключение
// и не подменяют согласие пользователя на передачу результатов модели.
const aiOnecWords=['База','УТ11'];
function aiQuery(text,docs,mcp=null){
 const words=text.match(/[\p{L}\p{N}_-]+/gu)||[];
 const onec=aiOnecWords.filter(word=>words.includes(word));
 const kinds=Object.entries(aiWords).filter(([,word])=>words.includes(word)).map(([kind,word])=>word+' = '+kind);
 const contacts=aiMentions(text).map(({name})=>{
  const found=docs.filter(d=>aiContactMatches(d,name));
  return {name,id:found.length===1?found[0].id:null}
 });
 const hints=[];
 if(onec.length){
  hints.push(onec.join(', ')+' — обращение к 1С через mcp-1c-rust. '+(mcp?
   'Сразу используй подходящие инструменты onec_ выбранного подключения. Ответ о данных дай только по результатам вызовов. Для дополнительных схем используй onec_select_tools, если он доступен. Сообщи о недоступных командах.':
   'Доступ к 1С выключен. Попроси выбрать подключение и разрешить доступ модели к 1С. Не придумывай данные.'));
 }
 if(kinds.length)hints.push('Обозначения PIM с заглавной буквы: '+kinds.join(', '));
 if(contacts.length)hints.push('@ означает Контакт. Если id пуст, не угадывай личность. Упоминания (JSON): '+JSON.stringify(contacts));
 return hints.length?hints.join('\n')+'\n\n'+text:text
}
