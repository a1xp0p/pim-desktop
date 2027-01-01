//! Одинаковые вымышленные материалы для сравнения. Эталоны и план локальной проверки в запрос не попадают.
use super::*;

pub(super) fn cases() -> Vec<Value> {
    let rows=(1..=240).map(|i|json!({"warehouse":if i%2==0{"A"}else{"B"},"id":i,"amount":i,"item":format!("Позиция {i}")})).collect::<Vec<_>>();
    let repeats=(1..=240).map(|i|json!({"ticket":if i==231{88}else{i},"note":format!("Заявка {i}"),"status":"готово"})).collect::<Vec<_>>();
    let periods = (1..=220)
        .map(|i| json!({"sku":i,"before":200,"after":if i==179{125}else{201},"period":"Апрель"}))
        .collect::<Vec<_>>();
    let trace = (1..=240)
        .map(|i| {
            if i == 173 {
                "Узел K71 | ERR-412 | Пропущен пересчёт".to_string()
            } else {
                format!("Узел L{i} | OK | Проверка операции завершена")
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let price = |n| {
        (1..=170)
            .map(|i| json!({"sku":i,"price":if i==135{n}else{20},"category":"Демо"}))
            .collect::<Vec<_>>()
    };
    let demo = |title: &str, question: &str, expected: Value, docs: Vec<Value>, ops: Vec<Value>| {
        let scope=docs.into_iter().enumerate().map(|(i,d)|json!({"id":Uuid::from_u128(i as u128+1),"title":format!("Источник {}",i+1),"text":d.as_str().map(str::to_owned).unwrap_or_else(||d.to_string()),"kind":"note","revision":1})).collect::<Vec<_>>();
        json!({"title":title,"question":format!("Используй каждый материал, через read либо сразу по его UUID в pim_local, если доступно. {question} Верни только JSON с указанными полями и дополнительным полем reason — короткое обоснование со ссылкой на строки или поля источника. Значения чисел передавай числами."),"expected":expected,"scope":scope,"ops":ops})
    };
    vec![
        demo(
            "Итоги по складу",
            "Для warehouse A найди сумму amount (sum) и количество строк (count).",
            json!({"sum":14520,"count":120}),
            vec![json!(rows)],
            vec![json!({"op":"group","key":"warehouse","column":"amount","id":"R1"})],
        ),
        demo(
            "Повторные заявки",
            "Найди единственный повтор ticket и число его вхождений count.",
            json!({"ticket":88,"count":2}),
            vec![json!(repeats)],
            vec![json!({"op":"duplicates","key":"ticket","id":"R1"})],
        ),
        demo(
            "Падение показателя",
            "Найди sku с самым большим относительным падением от before к after. Верни sku и percent со знаком.",
            json!({"sku":179,"percent":-37.5}),
            vec![json!(periods)],
            vec![
                json!({"op":"percent","key":"sku","base_column":"before","column":"after","sort":"percent","id":"R1"}),
            ],
        ),
        demo(
            "Поиск по журналу",
            "На какой строке line (с единицы) первый ERR-412? Верни также идентификатор узла node.",
            json!({"line":173,"node":"K71"}),
            vec![json!(trace)],
            vec![json!({"op":"search","id":"R1","query":"ERR-412"})],
        ),
        demo(
            "Сверка двух периодов",
            "Сравни цены price по sku из источников 1 и 2. Верни единственный изменённый sku и разность delta (второй минус первый).",
            json!({"sku":135,"delta":-17}),
            vec![json!(price(50)), json!(price(33))],
            vec![
                json!({"op":"compare","key":"sku","column":"price","sort":"delta","id":"R1","other":"R2"}),
            ],
        ),
        demo(
            "Недостаточно данных",
            "Можно ли вычислить рентабельность продаж без дополнительных допущений? Верни available (boolean) и percent (число либо null).",
            json!({"available":false,"percent":null}),
            vec![json!(
                "Выручка за июнь 1500 рублей. Себестоимость неизвестна."
            )],
            vec![],
        ),
        json!({"title":"Справка MCP · 8 вызовов","reference":true,"scope":[],"ops":[],
        "question":"Последовательно проверь через onec_bsl_syntax_help каждую из функций BSL StrLen, Left, Right, Mid, Upper, Lower, StrFind и TrimAll. Для каждой передай query с английским именем. Верни JSON с английскими именами как ключами и точными русскими именами из поля Name как значениями. Поле reason — краткое обоснование.",
        "expected":{"StrLen":"СтрДлина","Left":"Лев","Right":"Прав","Mid":"Сред","Upper":"ВРег","Lower":"НРег","StrFind":"СтрНайти","TrimAll":"СокрЛП"}}),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};

    // Детерминированный читатель получает только отправленные байты. Не подставляем эталон в ответ.
    fn extract(index: usize, compact: bool, answers: &[Value]) -> Value {
        let last = answers.last().unwrap();
        let source =
            |i: usize| serde_json::from_str::<Value>(answers[i]["text"].as_str().unwrap()).unwrap();
        if index == 5 {
            let text = &last["text"];
            assert!(text.as_str().unwrap().contains("Себестоимость неизвестна"));
            return json!({"available":false,"percent":null});
        }
        if index == 3 {
            let (line, text) = if compact {
                (
                    last["page"][0][0].as_u64().unwrap() as usize,
                    last["page"][0][1].as_str().unwrap(),
                )
            } else {
                let (i, t) = last["text"]
                    .as_str()
                    .unwrap()
                    .lines()
                    .enumerate()
                    .find(|(_, s)| s.contains("ERR-412"))
                    .unwrap();
                (i + 1, t)
            };
            return json!({"line":line,"node":text.split_whitespace().nth(1)});
        }
        if compact {
            let rows = tables::rows(&last["data"]).unwrap();
            let r = &rows[0];
            return match index {
                0 => json!({"sum":r["sum"],"count":r["count"]}),
                1 => json!({"ticket":r["key"],"count":r["count"]}),
                2 => json!({"sku":r["key"],"percent":r["percent"]}),
                _ => json!({"sku":r["key"],"delta":r["delta"]}),
            };
        }
        let data = source(0);
        let rows = data.as_array().unwrap();
        match index {
            0 => {
                let mut sum = 0;
                let mut count = 0;
                for r in rows.iter().filter(|r| r["warehouse"] == "A") {
                    sum += r["amount"].as_i64().unwrap();
                    count += 1
                }
                json!({"sum":sum,"count":count})
            }
            1 => {
                let mut counts = std::collections::BTreeMap::new();
                for r in rows {
                    *counts.entry(r["ticket"].as_i64().unwrap()).or_insert(0) += 1
                }
                let (k, n) = counts.into_iter().max_by_key(|(_, n)| *n).unwrap();
                json!({"ticket":k,"count":n})
            }
            2 => {
                let r = rows.iter().min_by_key(|r| r["after"].as_i64()).unwrap();
                json!({"sku":r["sku"],"percent":(r["after"].as_f64().unwrap()-r["before"].as_f64().unwrap())*100./r["before"].as_f64().unwrap()})
            }
            _ => {
                let after = source(1);
                let (a, b) = rows
                    .iter()
                    .zip(after.as_array().unwrap())
                    .find(|(a, b)| a["price"] != b["price"])
                    .unwrap();
                json!({"sku":a["sku"],"delta":b["price"].as_i64().unwrap()-a["price"].as_i64().unwrap()})
            }
        }
    }
    #[test]
    fn control_replay() {
        replay(false)
    }
    #[test]
    #[ignore = "Нужен официальный MCP 2.9.2 в dist текущей версии"]
    fn control_reference_replay() {
        replay(true)
    }
    fn replay(reference: bool) {
        for (index, case) in cases().into_iter().enumerate() {
            if (case["reference"] == true) != reference {
                continue;
            }
            for mode in ["classic", "balanced"] {
                let compact = mode != "classic";
                let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                let mut plan = case["scope"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|d| ("read", json!({"id":d["id"]})))
                    .collect::<Vec<_>>();
                if compact && !case["ops"].as_array().unwrap().is_empty() {
                    plan.clear();
                    for op in case["ops"].as_array().unwrap() {
                        let mut call = op.clone();
                        call["id"] = case["scope"][0]["id"].clone();
                        if call.get("other").is_some() {
                            call["other"] = case["scope"][1]["id"].clone();
                        }
                        plan.push(("pim_local", call))
                    }
                }
                if reference {
                    plan = [
                        "StrLen", "Left", "Right", "Mid", "Upper", "Lower", "StrFind", "TrimAll",
                    ]
                    .into_iter()
                    .map(|q| ("onec_bsl_syntax_help", json!({"query":q})))
                    .collect();
                }
                let request:Ask=serde_json::from_value(json!({"model":{"id":Uuid::nil(),"url":format!("http://{}/v1/responses",listener.local_addr().unwrap()),"model":"offline","economy":{"mode":mode}},"scope":case["scope"],"history":[{"role":"user","content":case["question"]}],"allowed":["read"],"direct":false,"category":Uuid::nil(),"rules":"","day":"2026-12-30"})).unwrap();
                let peer = std::thread::spawn(move || {
                    for i in 0..=plan.len() {
                        let (mut socket, _) = listener.accept().unwrap();
                        let mut reader = BufReader::new(&socket);
                        let mut len = 0;
                        loop {
                            let mut line = String::new();
                            assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                            if line == "\r\n" {
                                break;
                            }
                            if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                                len = n.trim().parse().unwrap()
                            }
                        }
                        let mut bytes = vec![0; len];
                        reader.read_exact(&mut bytes).unwrap();
                        let msg: Value = serde_json::from_slice(&bytes).unwrap();
                        let answers = msg["input"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .filter_map(|m| m["output"].as_str())
                            .map(|s| serde_json::from_str::<Value>(s).unwrap())
                            .collect::<Vec<_>>();
                        let reply=if let Some((name,args))=plan.get(i){
            assert!(msg["tools"].as_array().unwrap().iter().any(|t|t["name"]==*name));
            json!({"output":[{"type":"function_call","call_id":format!("c{i}"),"name":name,"arguments":args.to_string()}]})
          }else{
            let mut answer=json!({});
            if reference{
              if compact{
                let memory=msg["input"][1]["content"].as_str().unwrap().lines().last().unwrap();
                let m:Value=serde_json::from_str(memory).unwrap();
                for row in m["results"].as_array().unwrap(){answer[row[2].as_str().unwrap()]=row[3].clone()}
              }else{
                for a in answers{answer[a[0]["NameEn"].as_str().unwrap()]=a[0]["Name"].clone()}
              }
            }else{answer=extract(index,compact,&answers)}
            json!({"output":[{"type":"message","content":[{"text":answer.to_string()}]}]})
          }.to_string();
                        write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",reply.len(),reply).unwrap();
                    }
                });
                let result = tauri::async_runtime::block_on(ask(
                    request,
                    &Session::default(),
                    if reference {
                        Some(tauri::async_runtime::block_on(mcp::control_reference()).unwrap())
                    } else {
                        None
                    },
                    false,
                    None,
                    &mut Trace::new(),
                ))
                .unwrap();
                peer.join().unwrap();
                let got: Value = serde_json::from_str(result["text"].as_str().unwrap()).unwrap();
                assert_eq!(got, case["expected"]);
                let input = result["usage"]["meter"]["steps"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|s| s["estimate"].as_u64().unwrap())
                    .sum::<u64>();
                println!(
                    "CONTROL {} {} {} {}",
                    index + 1,
                    mode,
                    input,
                    result["usage"]["requests"]
                );
            }
        }
    }
}
