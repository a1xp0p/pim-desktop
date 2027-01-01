use super::*;
use std::{collections::VecDeque, time::Instant};

// Журнал можно передавать для разбора ошибки. Даже имя команды приходит от модели,
// поэтому берём только имена из встроенного каталога. Текст исключений не копируем.
pub(super) struct Trace {
    start: Instant,
    names: Vec<String>,
    pub rows: VecDeque<String>,
    pub local: VecDeque<Value>,
    pub dropped: usize,
    pub issues: usize,
    pub position: (usize, usize),
    pub tool: String,
}

impl Trace {
    pub fn new() -> Self {
        Self {
            start: Instant::now(),
            names: ai_tools()
                .iter()
                .map(|t| field(t, "name").to_owned())
                .collect(),
            rows: VecDeque::new(),
            local: VecDeque::new(),
            dropped: 0,
            issues: 0,
            position: (0, 0),
            tool: String::new(),
        }
    }

    pub fn begin(&mut self, name: &str) {
        self.tool = if matches!(
            name,
            "request_read_file" | "mail_sort" | "mail_groups" | "message_search" | "pim_select"
        ) || self.names.iter().any(|n| n == name)
        {
            name.into()
        } else if name.starts_with("onec_") {
            "1С".into()
        } else {
            "неизвестная команда".into()
        };
        self.push("начало вызова");
    }

    pub fn push(&mut self, status: &str) {
        if self.rows.len() >= 512 {
            self.rows.pop_front();
            self.dropped += 1;
        }
        let (stage, step) = self.position;
        let ms = self.start.elapsed().as_millis();
        self.rows.push_back(format!(
            "+{ms} мс · {stage}.{step} · {} · {status}",
            self.tool
        ));
    }

    // Ссылка на письмо остаётся только в локальной части. Не сохраняем параметры целиком.
    pub fn tool_issue(&mut self, error: &str, args: &Value) {
        self.issue(error);
        let mut detail =
            json!({"where":self.rows.back(),"reason":error.chars().take(500).collect::<String>()});
        if self.tool == "mail_read_attachment" || self.tool == "mail_analyze_image" {
            for key in ["id", "part"] {
                detail[key] = json!(Uuid::parse_str(field(args, key)).ok());
            }
        }
        if self.local.len() >= 32 {
            self.local.pop_front();
        }
        self.local.push_back(detail);
    }

    // Сохраняем способ чтения из закрытого списка, без имён файлов и содержимого ячеек.
    pub fn reading(&mut self, data: &Value, args: &Value) {
        let method = match field(data, "method") {
            "ocr" => "локальный OCR",
            "pdf_ocr" => "PDF и локальный OCR",
            "pdf" => "текст PDF",
            "docx" => "текст DOCX",
            "zip" => "состав ZIP",
            "range" => "диапазон таблицы",
            "sheets" => "список листов",
            "table" => "таблица",
            "text" => "текст",
            _ => return,
        };
        if data["member"].is_number() {
            self.push("чтение элемента ZIP")
        }
        self.push(method);
        if let Some(warnings) = data["warnings"].as_array() {
            for w in warnings {
                self.tool_issue(field(w, "error"), args)
            }
        }
    }

    pub fn issue(&mut self, error: &str) {
        self.issues += 1;
        let reason = match error {
            e if crate::reader::known_error(e) => e.to_owned(),
            "Инструмент отключён"
            | "Неизвестный инструмент"
            | "Неверные параметры инструмента"
            | "Вложение недоступно"
            | "Письмо недоступно в выбранном ящике"
            | "Ящик недоступен"
            | "Выберите почтовый ящик"
            | "Вложение больше 25 МиБ"
            | "Нужен PNG или JPEG"
            | "Превышено время ожидания модели"
            | "Нет соединения с API. Проверьте адрес и TLS."
            | "Ожидался JSON от модели"
            | "Ответ API прерван"
            | "Запрос остановлен"
            | "Неверный формат ответа"
            | "Неверный JSON параметров"
            | "Слишком много вызовов за один шаг"
            | "Исчерпан общий бюджет запроса"
            | "Нет нового результата этапа"
            | "Модель не вернула читаемый итог"
            | "Не удалось передать страницу в контекст"
            | "Повторите поиск"
            | "Состав почты изменился. Повторите поиск"
            | "У письма уже есть задача"
            | "Выберите архив или папку этого ящика"
            | "Для правила нужны условие и действие"
            | "Не удалось извлечь текст. Проверьте формат и защиту документа." => {
                error.to_owned()
            }
            _ if error.starts_with("API вернул HTTP ") => error
                .split_whitespace()
                .nth(3)
                .and_then(|v| v.trim_end_matches('.').parse::<u16>().ok())
                .map(|code| format!("HTTP {code}"))
                .unwrap_or_else(|| "HTTP".into()),
            _ if error.starts_with("Извлечение текста не поддерживается (") =>
            {
                let kind = error
                    .split_once('(')
                    .and_then(|(_, s)| s.split_once(')'))
                    .map(|(k, _)| k)
                    .unwrap_or("");
                format!(
                    "не поддерживается извлечение текста ({})",
                    crate::reader::safe_kind(kind)
                )
            }
            _ => "подробности доступны только локально".into(),
        };
        self.push(&format!("Ошибка · {reason}"));
    }
}

#[test]
fn trace_excludes_untrusted_strings() {
    let mut trace = Trace::new();
    trace.begin("mail_search");
    trace.issue("API вернул HTTP 429. secret");
    trace.begin("mail_secret");
    trace.issue("Извлечение текста не поддерживается (secret)");
    trace.issue("secret@example.org");
    let text = json!(trace.rows).to_string();
    assert!(text.contains("mail_search") && text.contains("429") && !text.contains("secret"));
}
