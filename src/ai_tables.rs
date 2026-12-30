//! Операции только над уже полученной выборкой. Здесь нет SQL, исполнения кода и обращения к базе.
use super::*;
use rust_decimal::Decimal;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn rows(v: &Value) -> Option<Vec<Value>> {
    // JSON из текстовой карточки разбираем только как массив или таблицу, без рекурсивных вложений.
    if let Some(raw) = v["text"]
        .as_str()
        .filter(|s| s.trim_start().starts_with(['[', '{']))
    {
        if let Ok(mut parsed) = serde_json::from_str::<Value>(raw) {
            if let Some(obj) = parsed.as_object_mut() {
                obj.remove("text");
            }
            if parsed.is_array() || parsed["rows"].is_array() {
                return rows(&parsed);
            }
        }
    }
    let data = v.as_array().or_else(|| v["rows"].as_array())?;
    if data.iter().all(Value::is_object) {
        return Some(data.clone());
    }
    let keys = v["columns"]
        .as_array()?
        .iter()
        .map(|k| k.as_str().or_else(|| k["name"].as_str()))
        .collect::<Option<Vec<_>>>()?;
    if keys.iter().collect::<BTreeSet<_>>().len() != keys.len() {
        return None;
    }
    data.iter()
        .map(|row| {
            let cells = row.as_array()?;
            if cells.len() != keys.len() {
                return None;
            }
            Some(Value::Object(
                keys.iter()
                    .zip(cells)
                    .map(|(k, x)| (k.to_string(), x.clone()))
                    .collect(),
            ))
        })
        .collect()
}

// Пропущенное поле отличается от явного null. Неоднородные объекты оставляем в исходном виде.
pub(super) fn compact(data: &[Value]) -> Value {
    let Some(first) = data.first().and_then(Value::as_object) else {
        return json!(data);
    };
    if first.is_empty()
        || !data.iter().all(|r| {
            r.as_object()
                .is_some_and(|o| o.len() == first.len() && first.keys().all(|k| o.contains_key(k)))
        })
    {
        return json!(data);
    }
    let matrix = data
        .iter()
        .map(|r| first.keys().map(|k| &r[k]).collect::<Vec<_>>())
        .collect::<Vec<_>>();
    json!({"columns":first.keys().collect::<Vec<_>>(),"rows":matrix})
}
fn decimal(v: &Value) -> Result<Decimal> {
    let raw = if v.is_number() {
        v.to_string()
    } else {
        v.as_str().ok_or("Требуется число")?.to_owned()
    };
    Decimal::from_str_exact(&raw).map_err(|_| "Нужно точное десятичное число".into())
}
fn key(row: &Value, k: &str) -> Result<String> {
    let v = row
        .get(k)
        .filter(|v| !v.is_null())
        .ok_or("Нет поля ключа или значение пусто")?;
    Ok(v.to_string())
}
fn number(x: Decimal) -> Result<Value> {
    serde_json::from_str(&x.normalize().to_string())
        .map_err(|_| "Ошибка представления числа".into())
}
fn diff(a: &Value, b: &Value) -> Result<Value> {
    let left = decimal(a)?;
    let right = decimal(b)?;
    let delta = right.checked_sub(left).ok_or("Переполнение разности")?;
    let pct = if left.is_zero() {
        Value::Null
    } else {
        number(
            delta
                .checked_div(left.abs())
                .and_then(|n| n.checked_mul(Decimal::from(100)))
                .ok_or("Переполнение процента")?
                .round_dp(6),
        )?
    };
    Ok(json!({"before":a,"after":b,"delta":number(delta)?,"percent":pct}))
}
pub(super) fn run(data: &Value, other: Option<&Value>, a: &Value) -> Result<Value> {
    let mut src = rows(data).ok_or("Нужна таблица объектов или columns/rows")?;
    let op = field(a, "op");
    let k = field(a, "key");
    let col = field(a, "column");
    if let Some(eq) = a.get("where") {
        let filters = eq.as_object().ok_or("where ожидает поля и значения")?;
        src.retain(|r| filters.iter().all(|(k, v)| r.get(k) == Some(v)));
    }
    let mut out = match op {
        "filter" => src,
        "group" | "duplicates" => {
            let mut groups = BTreeMap::<String, (Value, u64, Decimal)>::new();
            for row in src {
                let group = if k.is_empty() {
                    Value::Null
                } else {
                    key(&row, k)?;
                    row[k].clone()
                };
                let g = groups
                    .entry(group.to_string())
                    .or_insert((group, 0, Decimal::ZERO));
                g.1 += 1;
                if !col.is_empty() {
                    g.2 =
                        g.2.checked_add(decimal(&row[col])?)
                            .ok_or("Переполнение суммы")?;
                }
            }
            groups.into_values().filter(|(_,count,_)|op!="duplicates"||*count>1).map(|(group,count,total)|{
    Ok(json!({"key":group,"count":count,"sum":if col.is_empty(){Value::Null}else{number(total)?}}))
   }).collect::<Result<Vec<_>>>()?
        }
        "compare" | "join" => {
            let mut right = BTreeMap::new();
            for row in other.and_then(rows).ok_or("Нужна вторая таблица other")? {
                if right.insert(key(&row, k)?, row).is_some() {
                    return Err("Повтор ключа справа. Сначала сгруппируй строки".into());
                }
            }
            let mut result = Vec::new();
            let mut seen = BTreeSet::new();
            for row in src {
                let id = key(&row, k)?;
                if !seen.insert(id.clone()) {
                    return Err("Повтор ключа слева. Сначала сгруппируй строки".into());
                }
                let paired = right.remove(&id);
                if op == "join" {
                    result.push(json!({"key":row[k],"left":row,"right":paired}));
                    continue;
                }
                if let Some(r) = paired {
                    if !col.is_empty() {
                        let mut v = diff(&row[col], &r[col])?;
                        v["key"] = row[k].clone();
                        result.push(v)
                    } else if row != r {
                        let keys = row
                            .as_object()
                            .unwrap()
                            .keys()
                            .chain(r.as_object().unwrap().keys())
                            .filter(|key| row.get(*key) != r.get(*key))
                            .collect::<BTreeSet<_>>();
                        let mut changes = json!({});
                        for key in keys {
                            changes[key] = json!({"before":row.get(key),"after":r.get(key),"added":row.get(key).is_none(),"removed":r.get(key).is_none()})
                        }
                        result.push(json!({"key":row[k],"changes":changes}))
                    }
                } else {
                    result.push(json!({"key":row[k],"removed":row}))
                }
            }
            for row in right.into_values() {
                result.push(if op == "join" {
                    json!({"key":row[k],"left":null,"right":row})
                } else {
                    json!({"key":row[k],"added":row})
                })
            }
            result
        }
        "percent" => {
            let base = field(a, "base_column");
            src.iter()
                .map(|r| {
                    let mut v = diff(&r[base], &r[col])?;
                    v["key"] = r[k].clone();
                    Ok(v)
                })
                .collect::<Result<Vec<_>>>()?
        }
        _ => return Err("Неизвестная операция таблицы".into()),
    };
    let sort = field(a, "sort");
    if !sort.is_empty() {
        if out.iter().any(|r| r.get(sort).is_none()) {
            return Err("Нет поля сортировки".into());
        }
        if out.iter().all(|r| decimal(&r[sort]).is_ok()) {
            out.sort_by_cached_key(|r| decimal(&r[sort]).unwrap());
        } else if out.iter().all(|r| r[sort].is_string()) {
            out.sort_by(|x, y| x[sort].as_str().cmp(&y[sort].as_str()))
        } else {
            return Err("Сортировка требует однотипных значений без null".into());
        }
        if a["desc"] == true {
            out.reverse()
        }
    }
    Ok(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn table_math() {
        let a = json!([{"x":"a","v":0.1},{"x":"a","v":0.2},{"x":"b","v":5}]);
        assert_eq!(
            rows(&compact(a.as_array().unwrap())).unwrap(),
            *a.as_array().unwrap()
        );
        let totals = run(
            &a,
            None,
            &json!({"op":"group","key":"x","column":"v","sort":"sum","desc":true}),
        )
        .unwrap();
        assert_eq!(totals[1]["sum"], 0.3);
        assert_eq!(
            run(&a, None, &json!({"op":"duplicates","key":"x"})).unwrap()[0]["count"],
            2
        );
        assert!(run(&a, Some(&a), &json!({"op":"join","key":"x"})).is_err());
        let b = json!([{"key":"a","sum":0.6}]);
        let v = run(
            &totals,
            Some(&b),
            &json!({"op":"compare","key":"key","column":"sum"}),
        )
        .unwrap();
        assert_eq!(v[1]["percent"], 100);
        assert_eq!(diff(&json!(0), &json!(3)).unwrap()["percent"], Value::Null);
        assert!(run(&a, None, &json!({"op":"group","column":"missing"})).is_err());
    }
}
