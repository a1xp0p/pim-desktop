//! Диктовка обрабатывается в памяти. В профиль и журнал звук не попадает.
use flate2::read::GzDecoder;
use std::io::Read;
#[cfg(not(target_os = "android"))]
use tauri::ipc::{InvokeBody, Request};
use tinyasr::{Files, Models, Transcription};

const LIMIT: usize = 120 * 16_000 * 2;

fn unpack(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    GzDecoder::new(data)
        .read_to_end(&mut bytes)
        .map_err(|_| "Ошибка распаковки модели речи")?;
    Ok(bytes)
}

// Web Audio передаёт один канал PCM16 LE, 16 кГц. Модели освобождаем после
// диктовки, чтобы не занимать память всё время работы органайзера.
pub(crate) fn recognize(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() || bytes.len() > LIMIT || !bytes.len().is_multiple_of(2) {
        return Err("Пустая или повреждённая запись".into());
    }
    let mut models = Models::load(Files {
        asr: &unpack(pim_speech_model::ASR)?,
        vad: &unpack(pim_speech_model::VAD)?,
    })?;
    models.set_threads(2);
    let mut pass = Transcription::new(&models, "ru", tinyasr::DEFAULT_BEAM)?;
    let pcm: Vec<_> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| i16::from_le_bytes(*pair) as f32 / 32768.0)
        .collect();
    pass.push(&pcm);
    pass.finish();
    let mut text = String::new();
    for word in pass.flatten() {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
    Ok(text)
}

// Распознавание не должно блокировать окно и обработку сообщений.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn dictate(request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Ожидалась аудиозапись".into());
    };
    if data.len() > LIMIT {
        return Err("Запись длиннее двух минут".into());
    }
    let data = data.clone();
    tauri::async_runtime::spawn_blocking(move || recognize(&data))
        .await
        .map_err(|_| "Сбой распознавания речи".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_pcm() {
        assert!(recognize(&[]).is_err());
        assert!(recognize(&[1]).is_err());
        assert!(recognize(&vec![0; LIMIT + 2]).is_err());
    }
    #[test]
    fn silence_is_not_a_message() {
        assert_eq!(recognize(&[0; 32000]).unwrap(), "");
    }
    #[test]
    #[ignore = "Нужен образец русской речи PCM16 LE 16 кГц в PIM_TEST_PCM"]
    fn speech_sample() {
        let bytes = std::fs::read(std::env::var_os("PIM_TEST_PCM").unwrap()).unwrap();
        let text = recognize(&bytes).unwrap();
        println!("{text}");
        assert!(text.to_lowercase().contains("привет"));
    }
}
