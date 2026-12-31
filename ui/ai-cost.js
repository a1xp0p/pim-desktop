'use strict';
// Стоимость в USD по тарифу профиля в момент вопроса. Изменение цены не пересчитывает прошлые шаги.
function aiEconomyForm(o={}){
 const number=(id,label,v)=>`<label>${label}<input type="number" min="0" max="1000000000" step="any" name="${id}" value="${esc(String(v??''))}"></label>`;
 return `<label>Режим анализа<select name="economy">${[['classic','Обычный · как в 0.8.16'],['eco','Экономный · 6 схем 1С'],['balanced','Сбалансированный · 10 схем 1С'],['deep','Глубокий · 16 схем 1С']].map(([key,title])=>`<option value="${key}" ${key===(o.mode||'balanced')?'selected':''}>${title}</option>`).join('')}</select></label>
 <strong>Стоимость за 1 млн токенов, USD</strong>
 <small>Заполните вход и выход. Для бесплатных токенов укажите 0. Кэш без отдельной цены считается по цене входа.</small>
 ${number('inputRate','Вход',o.priced?o.input:o.input||'')}${number('outputRate','Выход',o.priced?o.output:o.output||'')}${number('cachedRate','Кэшированный вход',o.cached)}
 <details><summary>Бюджет вопроса</summary>
 <label>Лимит токенов на вопрос<input name="budgetTokens" type="number" min="0" max="1000000000" value="${esc(String(o.tokens||0))}"></label>
 ${number('budgetMoney','Бюджет на вопрос, USD',o.money)}
 <small>Ноль отключает ограничение. PIM оценивает остаток перед обращением. Итоговый счёт провайдера может отличаться.</small></details>`
}
function aiEconomyRead(f){
 const options={priced:f.inputRate.value!==''&&f.outputRate.value!=='',mode:f.economy.value,input:+f.inputRate.value,output:+f.outputRate.value,cached:f.cachedRate.value===''?null:+f.cachedRate.value,tokens:+f.budgetTokens.value,money:+f.budgetMoney.value};
 if(!options.priced&&(f.inputRate.value!==''||f.outputRate.value!==''))throw Error('Заполните обе цены или оставьте обе пустыми');
 if(options.money&&!options.priced)throw Error('Для бюджета USD заполните цены входа и выхода');
 return options
}
function aiParts(p){
 return Object.entries({system:'Инструкции',skills:'Навыки и MCP',schemas:'Схемы и протокол',history:'История',question:'Вопрос и материалы',memory:'Память',tools:'Вызовы и результаты'}).map(([k,label])=>label+' '+(p[k]||0)).join(' · ')
}
// Суммируем до округления, по расценкам на момент выполнения каждого шага.
function aiForecast(p){
 return Number.isFinite(p.inputCost)?'вход без кэша ≈ $'+p.inputCost.toFixed(6):'тариф не задан'
}
function aiBreakdown(m){
 const steps=Array.isArray(m.steps)?m.steps:[];
 const sum=k=>steps.reduce((n,s)=>n+(Number(s[k])||0),0);
 const split=m.priced&&steps.length&&steps.every(s=>Number.isFinite(s.inputCost)&&Number.isFinite(s.outputCost));
 const cost=k=>split?' ($'+sum(k).toFixed(6)+')':'';
 return (steps.length?(m.estimated?'≈ ':'')+'Вход '+sum('input')+cost('inputCost')+' · выход '+sum('output')+cost('outputCost')+' · ':'')+'За запрос '+aiMoney(m)
}
function aiTotal(chat){
 const answers=chat.messages.filter(m=>m.role==='assistant'&&!m.failed);
 const priced=answers.filter(m=>m.meter?.priced&&Number.isFinite(m.meter.spend));
 if(!priced.length)return answers.length?'нет данных о стоимости':'';
 return (priced.some(m=>m.meter.estimated)?'≈ ':'')+'$'+priced.reduce((n,m)=>n+m.meter.spend,0).toFixed(6)+
  (priced.length===answers.length?'':' · без цены '+(answers.length-priced.length))
}
function aiMoney(m){
 return m?.priced&&Number.isFinite(m.spend)?(m.estimated?'≈ ':'')+'$'+m.spend.toFixed(6):'тариф не задан'
}
function aiReport(chat){
 // Импортированные JSON-метрики считаем данными, выводим только числа и экранированные имена.
 const meters=chat.messages.filter(m=>Array.isArray(m.meter?.steps)).map(({meter:m})=>({
   ...m,tokens:Number(m.tokens)||0,spend:Number(m.spend)||0,estimated:Number(m.estimated)||0,
   snapshots:Number(m.snapshots)||0,hits:Number(m.hits)||0,verified:Number(m.verified)||0,cached:Number(m.cached)||0,reasoning:Number(m.reasoning)||0
 }));
 if(!meters.length)return '<p>Здесь появятся данные после следующего ответа.</p>';
 const sum=k=>meters.reduce((s,m)=>s+m[k],0);
 const intro=`<p>Вопросов с замерами — ${meters.length} · токенов ${sum('tokens').toLocaleString('ru-RU')} · из них шагов с оценкой вместо usage — ${sum('estimated')}.</p>
 <p>За диалог · ${esc(aiTotal(chat))}</p>
 <small>Разбивка входа приблизительная. Кэш входит во входные токены, рассуждение — в выходные. Учитываются завершённые вопросы с замерами.</small>`;
 return intro+meters.slice().reverse().map((m,i)=>`<details ${i?'':'open'}><summary>Вопрос ${meters.length-i} · ${m.tokens} ток. · ${esc(aiBreakdown(m))}</summary>
 <p>Снимков ${m.snapshots} · из памяти ${m.hits} · проверок ${m.verified} · токенов из кэша API ${m.cached} · рассуждение ${m.reasoning}</p>
 ${m.steps.map((s,j)=>`<details><summary>${j+1}. ${s.approx?'≈ ':''}Вход ${+s.input} · выход ${+s.output} · ${m.priced?'$'+Number(s.cost).toFixed(6):'без тарифа'} · ${+s.ms} мс</summary><p>${esc((Array.isArray(s.calls)?s.calls:[]).join(', '))}</p><p>Оценка входа ${+s.estimate}. ${esc(aiParts(s.parts||{}))}</p><p>Кэш API ${+s.cached} · рассуждение ${+s.reasoning}</p></details>`).join('')}</details>`).join('')
}
// Контрольный запрос не наследует историю, правила, вложения, MCP или права на изменения.
function aiScore(text,expected){
 let parsed;
 try{parsed=JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''))}catch{return 0}
 return Object.entries(expected).filter(([k,v])=>Object.hasOwn(parsed||{},k)&&parsed[k]===v).length
}
async function aiCompare(model,popup,ask=request=>invoke('ai_ask',{request})){
 const cases=await invoke('ai_cases');
 const form=popup('Сравнение режимов ИИ',`
 <p>${esc(model?.name||'Сначала выберите модель')} · вымышленные материалы и справка MCP 2.9.0 при включённом доступе к 1С. Обычный режим и выбранная оптимизация получают одинаковый вопрос и данные.</p>
 <label>Оптимизация<select name="mode"><option value="balanced">Сбалансированная</option><option value="eco">Экономная</option><option value="deep">Глубокая</option></select></label>
 ${cases.map((c,i)=>`<label class="aiCheck"><input type="checkbox" name="control" ${c.reference&&!mcpSelection()?'disabled':''} value="${i}" ${i===0?'checked':''}>${esc(c.title)}</label><details><summary>Задание и эталон</summary><p>${esc(c.question)}</p><pre>${esc(JSON.stringify(c.expected))}</pre></details>`).join('')}
 <p class="late">Два независимых вопроса на задание. API может взимать плату за каждый шаг. Бюджет профиля применяется отдельно к каждому вопросу.</p>
 <p>Оценка проверяет точные поля JSON. Обоснование и ссылки на источники проверьте по полным ответам.</p>
 <button type="button" class="primary" id="aiRunCases">Запустить сравнение</button>
 <button type="button" hidden id="aiHaltCases">Остановить</button>
 <p id="aiCaseStatus" role="status"></p><div id="aiCaseReport"></div>`);
 const go=$('aiRunCases'),halt=$('aiHaltCases'),status=$('aiCaseStatus'),report=$('aiCaseReport'),back=$('aiBack');
 go.disabled=!model;
 let cancelled=false;
 halt.onclick=()=>{cancelled=true;invoke('ai_cancel').catch(()=>{})};
 go.onclick=async()=>{
  const selected=[...form.querySelectorAll('[name=control]:checked')].map(e=>cases[+e.value]);
  if(!selected.length){status.textContent='Выберите задания';return}
  const choice=form.elements.mode.value;
  const target=model.steps||256;
  const modes=['classic',choice];
  cancelled=false;report.replaceChildren();
  form.querySelectorAll('button,select,input').forEach(e=>e.disabled=e!==halt);halt.hidden=false;
  const dialog=form.parentElement;
  const oldCancel=dialog.oncancel;dialog.oncancel=e=>{e.preventDefault();halt.click()};
  const totals=modes.map(()=>({tokens:0,cost:0,correct:0,approx:false}));
  let fields=0,finished=0;
  try{
   for(const c of selected){
    const group=document.createElement('section');report.append(group);group.innerHTML='<h3>'+esc(c.title)+'</h3>';
    for(const [index,mode] of modes.entries()){
     if(cancelled)return;
     status.textContent=c.title+' · '+(index?'после':'до');
     const request={model:{...model,steps:target,economy:{...model.economy,mode}},scope:c.scope,history:[{role:'user',content:c.question}],control_reference:!!c.reference,allowed:c.reference?[]:['read'],direct:false,category:'00000000-0000-0000-0000-000000000000',rules:'',day:date(),files:[],mcp:c.reference?mcpSelection():null};
     const r=await ask(request);
     const m=r.usage.meter,score=aiScore(r.text,c.expected),t=totals[index];
     t.tokens+=m.tokens;t.cost+=m.spend;t.correct+=score;t.approx||=!!m.estimated;
     const detail=document.createElement('details');
     detail.innerHTML=`<summary>${index?'После':'До'} · ${score}/${Object.keys(c.expected).length} · ${m.estimated?'≈ ':''}${m.tokens} ток. · ${aiMoney(m)} · ${m.steps.length} обращ. · ${m.steps.reduce((sum,s)=>sum+s.ms,0)} мс</summary><div class="aiPlain">${esc(r.text)}</div><p>${esc(r.log.join(', '))}</p>`;
     group.append(detail);
    }
    fields+=Object.keys(c.expected).length;finished++;
   }
   const [a,b]=totals;
   const saving=a.tokens?((1-b.tokens/a.tokens)*100).toFixed(1)+'%':'нет данных';
   status.textContent=`Пар заданий ${finished}. Совпало полей ${a.correct}/${fields} → ${b.correct}/${fields}. Токены ${a.tokens} → ${b.tokens}. Экономия ${saving}${a.approx||b.approx?' (часть расхода оценена)':''}.`;
   if(model.economy?.priced??(model.economy?.input&&model.economy?.output))status.textContent+=' USD '+a.cost.toFixed(6)+' → '+b.cost.toFixed(6);
  }catch(e){status.textContent=String(e)}
  finally{
   if(cancelled)status.textContent='Сравнение остановлено';
   dialog.oncancel=oldCancel;
   form.querySelectorAll('button,select,input').forEach(e=>e.disabled=false);halt.hidden=true;back.disabled=false
  }
 };
}
