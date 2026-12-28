// Модели компилируются отдельно, чтобы Cargo не обрабатывал десятки мегабайт
// при каждом изменении интерфейса и для каждого тестового исполняемого файла.
pub static ASR: &[u8] = include_bytes!("../../vendor/tinyasr/models/en-ru-uk.tzf.gz");
pub static VAD: &[u8] = include_bytes!("../../vendor/tinyasr/models/silero_vad.onnx.gz");
