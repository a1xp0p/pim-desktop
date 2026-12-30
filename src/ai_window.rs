//! Окно диалога. Сохраняем системное сообщение, текущий вопрос и целостность протокола вызовов.
use super::*;
use std::collections::VecDeque;

// Разные модели используют разные словари. Это оценка до отправки, фактическое потребление приходит в usage.
pub(super) fn estimate(v: &Value) -> usize {
    match v {
        Value::String(s)
            if s.starts_with("data:")
                && s.get(..s.len().min(160))
                    .is_some_and(|p| p.contains(";base64,")) =>
        {
            2048
        }
        Value::String(s) => {
            s.chars()
                .map(|c| if c.is_ascii() { 1 } else { 2 })
                .sum::<usize>()
                .div_ceil(3)
                + 2
        }
        Value::Array(a) => a.iter().map(estimate).sum::<usize>() + 2,
        Value::Object(o) => {
            o.iter()
                .map(|(k, v)| k.len().div_ceil(3) + 3 + estimate(v))
                .sum::<usize>()
                + 4
        }
        _ => 2,
    }
}
pub(super) struct Window {
    pub budget: usize,
    pub pairs: usize,
    pub rounds: VecDeque<usize>,
    pub removed: usize,
    pub dropped: usize,
    pub peak: usize,
}
impl Window {
    pub fn new(size: usize, history: usize) -> Result<Self> {
        if !(4096..=2_000_000).contains(&size) {
            return Err("Размер контекста от 4096 до 2 000 000 токенов".into());
        }
        Ok(Self {
            budget: size - (size / 5).clamp(1024, 8192),
            pairs: history / 2,
            rounds: VecDeque::new(),
            removed: 0,
            dropped: 0,
            peak: 0,
        })
    }
    // Старые пары и целые раунды удаляются только из копии. Нельзя оставлять tool_call без результата.
    pub fn fit(&mut self, input: &mut Vec<Value>, overhead: usize) -> Result<usize> {
        let mut used = overhead + input.iter().map(estimate).sum::<usize>();
        while used > self.budget {
            let range = if self.pairs > 0 {
                self.pairs -= 1;
                self.removed += 1;
                1..3
            } else if self.rounds.len() > 1 {
                self.dropped += 1;
                2..2 + self.rounds.pop_front().unwrap()
            } else {
                return Err(format!(
                    "Для текущего вопроса нужно примерно {used} входных токенов, доступно {}. Сократите материалы или проверьте размер контекста модели.",
                    self.budget
                ));
            };
            used -= input.drain(range).map(|v| estimate(&v)).sum::<usize>();
        }
        self.peak = self.peak.max(used);
        Ok(used)
    }
}

// Передаём модели только безопасную подсказку. В тексте ошибки сервиса могут быть адреса и данные базы.
pub(super) fn correction(error: &str) -> Option<Value> {
    let e = error.to_lowercase();
    if [
        "прав доступа",
        "запрещ",
        "разрешен",
        "авторизац",
        "401",
        "403",
        "таймаут",
        "время ожидания",
        "соединени",
        "завершился",
    ]
    .iter()
    .any(|k| e.contains(k))
    {
        return None;
    }
    let (code, hint) = if [
        "больше",
        "слишком большой",
        "превышен размер",
        "превышает лимит",
        "уменьш",
    ]
    .iter()
    .any(|k| e.contains(k))
    {
        (
            "page_too_large",
            "Уменьши страницу или сузь отбор. Используй только параметры из схемы.",
        )
    } else if [
        "параметр",
        "аргумент",
        "укажите",
        "обязательн",
        "неизвестное поле",
        "проверьте поле",
        "не найден",
    ]
    .iter()
    .any(|k| e.contains(k))
    {
        (
            "check_arguments",
            "Сверь поля и типы со схемой, уточни имя через поиск. Если данных мало, спроси пользователя.",
        )
    } else {
        return None;
    };
    Some(json!({"error":code,"hint":hint,"success":false}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drop_whole_turns() {
        let mut w = Window::new(4096, 2).unwrap();
        let big = json!("а".repeat(3000));
        let mut input = vec![
            json!("system"),
            big.clone(),
            json!("answer"),
            json!("current"),
            big.clone(),
            json!("result"),
            json!("call"),
            big,
        ];
        w.rounds.extend([2, 2]);
        assert!(w.fit(&mut input, 100).is_ok());
        assert_eq!((w.removed, w.dropped, input.len()), (1, 1, 4));
        assert_eq!(input[1], "current");
        assert_eq!(input[2], "call");
        assert!(w.fit(&mut input, 5000).is_err());
    }
    #[test]
    fn private_errors() {
        assert!(correction("403 неверный параметр").is_none());
        assert!(correction("Истекло время ожидания").is_none());
        assert_eq!(
            correction("Ответ больше 64 КБ").unwrap()["error"],
            "page_too_large"
        );
        assert!(
            !correction("Проверьте параметры secret")
                .unwrap()
                .to_string()
                .contains("secret")
        );
    }
}
