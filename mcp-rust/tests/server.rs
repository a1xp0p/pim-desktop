use mcp_1c_rust::{Connection, Dump, Server};
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::PathBuf,
    process::{Command, Stdio},
};
use tokio::runtime::Runtime;

// У каждого теста свой каталог только с вымышленными данными.
struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "mcp-rust-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn put(&self, name: &str, text: &str) {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap()
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap()
    }
}
#[test]
fn stdio_protocol() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_mcp-1c-rust"))
        .arg("--stdio")
        .env_remove("MCP_1C_BASE_URL")
        .env_remove("MCP_1C_DUMP")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, "bad").unwrap();
    for msg in [
        json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        json!({"jsonrpc":"2.0","id":"a","method":"tools/list"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"bsl_syntax_help","arguments":{"query":"strlen"}}}),
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"execute_query"}}),
    ] {
        writeln!(stdin, "{msg}").unwrap()
    }
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let lines: Vec<Value> = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(lines.len(), 5);
    assert_eq!(lines[0]["error"]["code"], -32700);
    assert_eq!(lines[1]["result"]["protocolVersion"], "2025-03-26");
    assert_eq!(lines[2]["id"], "a");
    assert!(lines[3].to_string().contains("СтрДлина"));
    assert_eq!(lines[4]["result"]["isError"], true);
}
#[test]
fn http_contract() {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/hs/mcp-1c/", socket.local_addr().unwrap());
    let peer = std::thread::spawn(move || {
        for (endpoint, response) in [
            ("GET /hs/mcp-1c/configuration", r#"{"name":"Demo"}"#),
            (
                "POST /hs/mcp-1c/query",
                r#"{"rows":[[12345678901234567890.123]]}"#,
            ),
        ] {
            let (mut stream, _) = socket.accept().unwrap();
            let mut input = BufReader::new(&stream);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(input.read_line(&mut headers).unwrap() > 0)
            }
            assert!(headers.starts_with(endpoint));
            assert!(headers.to_lowercase().contains("authorization: basic "));
            if endpoint.starts_with("POST") {
                let n = headers
                    .to_lowercase()
                    .lines()
                    .find_map(|s| {
                        s.strip_prefix("content-length: ")
                            .map(|v| v.parse::<usize>().unwrap())
                    })
                    .unwrap();
                let mut bytes = vec![0; n];
                input.read_exact(&mut bytes).unwrap();
                let body: Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(body["limit"], 100);
                assert_eq!(body["parameters"]["x"], 5)
            }
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                response.len(),
                response
            )
            .unwrap()
        }
    });
    let rt = Runtime::new().unwrap();
    let server = Server {
        online: Some(Connection::new(&url, "demo".into(), "demo".into()).unwrap()),
        ..Default::default()
    };
    rt.block_on(async {
        assert_eq!(
            server
                .call("get_configuration_info", json!({}))
                .await
                .unwrap()["name"],
            "Demo"
        );
        let result = server
            .call(
                "execute_query",
                json!({"query":"ВЫБРАТЬ &x","parameters":{"x":5}}),
            )
            .await
            .unwrap();
        assert_eq!(result["rows"][0][0].to_string(), "12345678901234567890.123");
    });
    peer.join().unwrap()
}
#[test]
fn reject_unsafe_input() {
    for s in [
        "http://example.org",
        "https://user:pass@example.org",
        "https://example.org/?key=x",
        "file:///tmp",
    ] {
        assert!(Connection::endpoint(s).is_err())
    }
    let server = Server {
        online: Some(Connection::new("http://localhost:1", String::new(), String::new()).unwrap()),
        ..Default::default()
    };
    Runtime::new().unwrap().block_on(async {
        for args in [
            json!({"query":"DELETE"}),
            json!({"query":"SELECT 1; SELECT 2"}),
            json!({"query":"SELECT 1","limit":0}),
            json!({"query":"SELECT 1","url":"other"}),
        ] {
            assert!(
                !server
                    .call("execute_query", args)
                    .await
                    .unwrap_err()
                    .contains("недоступен")
            )
        }
    })
}
#[test]
fn xml_and_search() {
    let f = Folder::new("xml");
    f.put("Configuration.xml","<MetaDataObject><Configuration><Properties><Name>Demo</Name></Properties><ChildObjects><Catalog>Items</Catalog></ChildObjects></Configuration></MetaDataObject>");
    f.put("Catalogs/Items.xml","<MetaDataObject><Catalog><Properties><Name>Items</Name></Properties><ChildObjects><Attribute><Properties><Name>Price</Name></Properties></Attribute></ChildObjects></Catalog></MetaDataObject>");
    f.put(
        "Catalogs/Items/Forms/Card/Ext/Form.xml",
        r#"<Form><InputField name="Price"/></Form>"#,
    );
    f.put("Catalogs/Items/Ext/Module.bsl", "example\nпример\nПример");
    let server = Server {
        dump: Some(Dump::open(&f.0).unwrap()),
        ..Default::default()
    };
    Runtime::new().unwrap().block_on(async {
        assert_eq!(
            server.call("get_metadata_tree", json!({})).await.unwrap()["Catalog"],
            1
        );
        let args = json!({"object_type":"Catalog","object_name":"Items"});
        assert_eq!(
            server
                .call("get_object_structure", args.clone())
                .await
                .unwrap()["fields"][0]["name"],
            "Price"
        );
        assert_eq!(
            server.call("get_form_structure", args).await.unwrap()[0]["form"],
            "Card"
        );
        assert_eq!(
            server
                .call(
                    "search_code",
                    json!({"mode":"exact","query":"пример","offset":1})
                )
                .await
                .unwrap()[0]["line"],
            3
        );
        assert!(
            server
                .call("execute_query", json!({"query":"SELECT 1"}))
                .await
                .is_err()
        );
    })
}
#[cfg(feature = "project")]
#[test]
fn isolated_writes() {
    let f = Folder::new("project");
    f.put("a.xsd", "<schema/>");
    let server = Server {
        project: Some(mcp_1c_rust::project::Project::open(&f.0).unwrap()),
        ..Default::default()
    };
    Runtime::new().unwrap().block_on(async {
        let args = json!({"version":"1","manifest_path":"a.json","xsd_path":"a.xsd"});
        server.call("register_schema", args.clone()).await.unwrap();
        assert!(server.call("register_schema", args).await.is_err());
        assert!(
            server
                .call(
                    "register_schema",
                    json!({"version":"1","manifest_path":"../other.json","xsd_path":"a.xsd"})
                )
                .await
                .is_err()
        );
        image::RgbaImage::new(32, 32)
            .save(f.0.join("a.png"))
            .unwrap();
        server
            .call(
                "image_grid",
                json!({"input_path":"a.png","output_path":"grid.png","spacing":16}),
            )
            .await
            .unwrap();
        assert_eq!(
            image::image_dimensions(f.0.join("grid.png")).unwrap(),
            (80, 56)
        );
    })
}

#[cfg(feature = "project")]
#[test]
fn help_requires_matching_tree() {
    use sha2::{Digest, Sha256};
    let hash = |data: &str| {
        Sha256::digest(data.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    let f = Folder::new("help");
    let xml = "<MetaDataObject><ExternalReport/></MetaDataObject>";
    f.put("Demo.xml", xml);
    fs::create_dir(f.0.join("Demo")).unwrap();
    let server = Server {
        project: Some(mcp_1c_rust::project::Project::open(&f.0).unwrap()),
        ..Default::default()
    };
    Runtime::new().unwrap().block_on(async{
 let mut args=json!({"manifest_path":"Demo.xml","expected_source_sha256":"wrong","language":"ru","mode":"patch","content":"<demo>"});
 assert!(server.call("help_add",args.clone()).await.is_err());
 assert!(!f.0.join("Demo/Ext").exists());
 args["expected_source_sha256"]=json!(hash(&format!("Demo.xml\0{}\n",hash(xml))));
 server.call("help_add",args).await.unwrap();
 assert!(fs::read_to_string(f.0.join("Demo/Ext/Help/ru.html")).unwrap().contains("&lt;demo&gt;"));
 })
}
