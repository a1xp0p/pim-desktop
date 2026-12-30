//! Запускаем только проверенный EXE. Клиент и модель не выбирают программу.
use super::*;
use sha2::{Digest, Sha256};
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
};

pub(crate) struct Client {
    process: Mutex<Pipe>,
    pub catalog: Vec<Value>,
    pub skills: Vec<Value>,
}
struct Pipe {
    _child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    id: u64,
    seconds: u64,
}
impl Pipe {
    // Ожидание ограничено и для зависшего сервиса. При отмене запроса kill_on_drop закрывает процесс.
    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        let duration = std::time::Duration::from_secs(self.seconds);
        tokio::time::timeout(duration, async {
            self.id += 1;
            let line = json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params})
                .to_string()
                + "\n";
            self.input.write_all(line.as_bytes()).await.map_err(io)?;
            let mut buf = Vec::new();
            (&mut self.output)
                .take(4 * 1024 * 1024)
                .read_until(b'\n', &mut buf)
                .await
                .map_err(io)?;
            if buf.last() != Some(&b'\n') {
                return Err(
                    "MCP завершился или ответ больше 4 МиБ. Проверьте адрес и каталог XML".into(),
                );
            }
            let mut v: Value = serde_json::from_slice(&buf).map_err(|_| "Неверный ответ MCP")?;
            if v["id"] != self.id || v.get("result").is_none() {
                return Err("MCP отклонил запрос".into());
            }
            Ok(v["result"].take())
        })
        .await
        .map_err(|_| "Истекло время ожидания MCP. Перед повтором проверьте результат операции")?
    }
}
impl Client {
    pub(super) async fn start(plan: &Plan) -> Result<Self> {
        #[cfg(test)]
        let path = PathBuf::from("dist")
            .join(env!("CARGO_PKG_VERSION"))
            .join("mcp-1c-rust.exe")
            .canonicalize()
            .map_err(io)?;
        #[cfg(not(test))]
        let path = std::env::current_exe()
            .map_err(io)?
            .with_file_name("mcp-1c-rust.exe");
        let bytes =
            std::fs::read(&path).map_err(|_| "Установите mcp-1c-rust.exe 2.9.0 рядом с pim.exe")?;
        if files::checksum(Sha256::new().chain_update(bytes))
            != "580cd01ce955e8868f6407ccde18f950900dc7927a7fa990a86b7c6089a3370d"
        {
            return Err("Для PIM нужен официальный mcp-1c-rust.exe 2.9.0 из комплекта".into());
        }
        let mut cmd = Command::new(path);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.arg("--stdio").args(&plan.args).env_clear();
        for key in [
            "SystemRoot",
            "TEMP",
            "TMP",
            "LOCALAPPDATA",
            "USERPROFILE",
            "APPDATA",
        ]
        .into_iter()
        .chain(plan.env.iter().map(String::as_str))
        {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        let mut child = cmd
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(io)?;
        let mut p = Pipe {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            _child: child,
            id: 0,
            seconds: plan.timeout.clamp(10, 3600) + 10,
        };
        p.rpc("initialize",json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"PIM","version":env!("CARGO_PKG_VERSION")}})).await?;
        p.input
            .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n")
            .await
            .map_err(io)?;
        let mut catalog = p.rpc("tools/list", json!({})).await?["tools"]
            .as_array()
            .ok_or("Нет списка команд")?
            .clone();
        catalog.retain(|t| match t["name"].as_str() {
            None | Some("execute_bsl" | "job_run" | "job_cancel") => false,
            Some(n) => plan.full_access || !is_mutation(n),
        });
        let skills = p.rpc("resources/list", json!({})).await?["resources"]
            .as_array()
            .ok_or("Нет навыков")?
            .clone();
        Ok(Self {
            process: Mutex::new(p),
            catalog,
            skills,
        })
    }
    pub async fn call(&self, name: &str, args: Value) -> Result<Value> {
        if !self.catalog.iter().any(|t| t["name"] == name) {
            return Err("Команда отсутствует в tools/list".into());
        }
        let r = self
            .process
            .lock()
            .await
            .rpc("tools/call", json!({"name":name,"arguments":args}))
            .await?;
        let text = r["content"][0]["text"].as_str().ok_or("Пустой ответ MCP")?;
        if r["isError"] == true {
            return Err(text.chars().take(500).collect());
        }
        // Для оптимизированного диалога локальный снимок может быть больше порции для модели.
        if text.len() > 64000 && is_mutation(name) {
            return Err("Ответ 1С больше 64 КБ. Уточните отбор или уменьшите страницу".into());
        }
        serde_json::from_str(text).map_err(|_| "Неверный JSON от MCP".into())
    }
    // Справочник приходит только от проверенного исполняемого файла.
    pub async fn skill_text(&self, name: &str) -> Result<String> {
        let skill = self
            .skills
            .iter()
            .find(|r| r["name"] == name)
            .ok_or("Неизвестный навык MCP")?;
        let v = self
            .process
            .lock()
            .await
            .rpc("resources/read", json!({"uri":skill["uri"]}))
            .await?;
        Ok(v["contents"][0]["text"]
            .as_str()
            .ok_or("Нет текста навыка")?
            .to_owned())
    }
    // Навыки выбираются только из проверенного по контрольной сумме комплекта. Данные 1С сюда не попадают.
    pub async fn instructions(
        &self,
        choice: &str,
        question: &str,
        previous: &[String],
    ) -> Result<(String, Vec<String>)> {
        let mut names = vec!["mcp-1c".to_owned()];
        if choice == "auto" {
            let q = question.to_lowercase();
            for (suffix, keys) in [
                ("rights", "прав доступа|права|ролей|роль|rls|доступа к"),
                ("skd", "скд|компоновк"),
                ("performance", "медлен|производитель|оптимиз|тормоз"),
                ("debug", "ошиб|отлад|журнал|исключен"),
                ("review", "ревью|аудит|проверь код"),
                ("extensions", "расширен|cfe"),
                ("external", "внешн|epf|erf"),
                ("forms", "формы|форму|форме|форма |реквизит форм"),
                ("upgrade", "обновлен|обновить|сравни конфигурац"),
                ("testing", "тест|сценари"),
                ("query", "запрос|выбрать |соединени"),
                ("bsl", "код|bsl|процедур|функци|модул"),
                ("metadata", "метадан|реквизит|структур"),
                ("data", "данны|остат|продаж|документ|запис|товар|справочник"),
                ("analysis", "анализ|зависим|влияни|где использ"),
            ] {
                if keys.split('|').any(|k| q.contains(k)) {
                    names.push(format!("mcp-1c-{suffix}"));
                    if names.len() == 3 {
                        break;
                    }
                }
            }
            // Продолжаем тему только для короткого уточнения без собственного предмета.
            if names.len() == 1
                && q.split_whitespace().count() <= 12
                && [
                    "подроб",
                    "дальше",
                    "ещё",
                    "еще",
                    "продолж",
                    "уточни",
                    "почему",
                    "пример",
                    "теперь",
                    "поясни",
                    "повтори",
                    "а если",
                ]
                .iter()
                .any(|k| q.contains(k))
            {
                for n in previous
                    .iter()
                    .filter(|n| {
                        n.starts_with("mcp-1c-") && self.skills.iter().any(|r| r["name"] == **n)
                    })
                    .take(2)
                {
                    names.push(n.clone())
                }
            }
        } else if choice != "mcp-1c" {
            names.push(choice.to_owned())
        }
        let mut text = String::new();
        for name in &names {
            text.push('\n');
            text.push_str(&self.skill_text(name).await?);
        }
        Ok((text, names))
    }
}
#[test]
#[ignore = "Требуется официальный mcp-1c-rust.exe в dist текущей версии"]
fn real_stdio() {
    tauri::async_runtime::block_on(async {
        let client = Client::start(&Plan::reference()).await.unwrap();
        assert_eq!(client.skills.len(), 16);
        let (text, names) = client
            .instructions("auto", "Оптимизируй запрос", &[])
            .await
            .unwrap();
        assert_eq!(names, ["mcp-1c", "mcp-1c-performance", "mcp-1c-query"]);
        assert!(text.contains("environment_passport"));
        assert_eq!(
            client
                .instructions("auto", "А теперь подробнее", &names)
                .await
                .unwrap()
                .1,
            names
        );
        assert_eq!(
            client
                .instructions("auto", "Проверь роли и права", &names)
                .await
                .unwrap()
                .1,
            ["mcp-1c", "mcp-1c-rights"]
        );
        assert!(client.instructions("file:///bad", "", &[]).await.is_err());
        client
            .call("bsl_syntax_help", json!({"query":"StrLen"}))
            .await
            .unwrap();
        for full_access in [false, true] {
            let cfg = json!({"mode":"single","active":0,"bases":[{"name":"Тест","base":"https://example.org/demo/hs/mcp-1c","access":if full_access {"full"} else {""}}]});
            let plan = Plan::parse(cfg, Path::new(".")).unwrap();
            let client = Client::start(&plan).await.unwrap();
            assert_eq!(
                client.catalog.iter().any(|t| t["name"] == "create_record"),
                full_access
            );
            assert!(!client.catalog.iter().any(|t| t["name"] == "execute_bsl"));
        }
    })
}
