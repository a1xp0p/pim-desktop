'use strict';
// Общие реквизиты доступны в любом отборе. Дополнительные колонки строим
// из актуальной схемы типа, без чтения учётных записей и секретов ИТ-сервисов.
function materialTable(refresh,plain,files){
 const layout=setupColumns(refresh,message=>status(message,true),'data-');
 const compare=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
 let signature='',fields;
 function prepare(kind,testing){
  const type=records.typeOf(kind);
  const title=type?.name||{all:'Все материалы',file:'Файлы',service:'ИТ-сервисы',note:'Заметки'}[kind]||'Данные';
  const next=JSON.stringify([kind,testing,type]);
  if(signature===next)return;
  signature=next;
  fields=new Map();
  function add(key,title,width,visible,value=n=>n[key],format=v=>v){
   fields.set(key,{key,title,width,visible,value,format})
  }
  add('title','Название',235,true);
  add('type','Тип',122,kind==='all',n=>n.custom||(n.service?'ИТ-сервис':n.file?'Файл':'Заметка'));
  add('cat','Категория',134,true,n=>catName(n.cat));
  add('modified','Изменено',160,true,n=>n.modified,stamp);
  add('created','Создано',160,false,n=>n.created,stamp);
  if(kind==='file'){
   add('filename','Имя файла',195,true);
   add('size','Размер',98,true,n=>n.size,(_,n)=>files.summary({...n,missing:false,changed:false}));
   add('state','Состояние',125,true,n=>n.missing?'Не найден':n.changed?'Изменён вне PIM':'Доступен');
   add('ext','Расширение',96,false,n=>n.filename.includes('.')?n.filename.split('.').pop():'');
   add('path','Путь',270,false);
   add('hash','SHA-256',230,false)
  }
  if(kind==='note'){
   add('preview','Текст',230,false,n=>plain(n.body).trim().slice(0,500));
   add('revision','Редакция',96,false)
  }
  if(kind==='service'){
   add('owner','Ответственный',150,true,n=>personName(n.owner));
   for(const [key,name] of Object.entries(services.fields)){
    if(key!=='title')add(key,name,150,key==='state')
   }
  }
  if(type)for(const f of type.fields){
   add('field-'+f.id,f.label,150,false,n=>n.values[f.id],(_,n)=>records.display(n,f))
  }
  layout.load(testing,[...fields.values()],kind,title)
 }
 function render(items,kind,testing){
  prepare(kind,testing);
  const {sort,direction}=layout.order,field=fields.get(sort);
  // Сортируем исходные числа и метки времени, а не их текстовое представление.
  const values=new Map(items.map(n=>[n,field.value(n)]));
  items.sort((a,b)=>{
   const x=values.get(a)??'',y=values.get(b)??'';
   const diff=typeof x==='number'&&typeof y==='number'?x-y:compare.compare(x,y);
   return diff*direction||compare.compare(a.title,b.title)||a.id.localeCompare(b.id)
  });
  layout.render(sort,direction);
  $('dataTable').style.minWidth=layout.visible.length*88+'px'
 }
 function rows(items,picked,draggable,empty){
  $('data-rows').innerHTML=items.map(n=>{
   const cells=layout.visible.map(c=>{
    const v=c.format(c.value(n),n)??'';
    const text=esc(v);
    return `<td data-col="${esc(c.key)}" title="${text}">${text}</td>`
   }).join('');
   return `<tr tabindex="0" data-id="${esc(n.id)}" draggable="${draggable}" class="${picked.has(n.id)?'selected':''}" aria-selected="${picked.has(n.id)}">${cells}</tr>`
  }).join('');
  $('data-empty').hidden=!!items.length;
  $('data-empty').textContent=empty
 }
 $('data-columns').onclick=e=>{
  const key=e.target.closest('[data-sort]')?.dataset.sort;if(!key)return;
  layout.sortBy(key);refresh();$('noteList').scrollTop=0
 };
 return {render,rows}
}
