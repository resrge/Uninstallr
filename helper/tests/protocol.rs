use serde_json::{json, Value};
use std::{
    io::{Cursor, Write},
    process::{Command, Stdio},
};
use uninstallr_helper::{
    demo::DemoBackend,
    engine::Engine,
    protocol::{serve, MAX_LINE_BYTES},
    VERSION,
};

fn run_stream(bytes: &[u8]) -> (i32, Vec<Value>) {
    let mut engine = Engine::new(Box::new(DemoBackend::new()));
    let mut output = Vec::new();
    let code = serve(Cursor::new(bytes), &mut output, &mut engine).unwrap();
    let text = String::from_utf8(output).unwrap();
    (
        code,
        text.lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect(),
    )
}

#[test]
fn malformed_json_does_not_desynchronize_the_following_requests() {
    let (code, responses) = run_stream(b"not json\n{\"id\":\"hello\",\"method\":\"hello\"}\n{\"id\":\"scan\",\"method\":\"inventory\",\"params\":{\"includeWinget\":false}}\n");
    assert_eq!(code, 0);
    assert_eq!(responses.len(), 3);
    assert_eq!(responses[0]["id"], Value::Null);
    assert_eq!(responses[0]["error"]["code"], "INVALID_JSON");
    assert_eq!(
        responses[1],
        json!({"id": "hello", "ok": true, "result": {"version": VERSION, "platform": "demo", "demo": true}})
    );
    assert_eq!(responses[2]["id"], "scan");
    assert_eq!(responses[2]["result"]["apps"].as_array().unwrap().len(), 13);
}

#[test]
fn invalid_utf8_is_rejected_without_lossy_decoding() {
    let (_, responses) = run_stream(
        b"{\"id\":\"\xff\",\"method\":\"hello\"}\n{\"id\":\"ok\",\"method\":\"hello\"}\n",
    );
    assert_eq!(responses.len(), 2);
    assert_eq!(responses[0]["error"]["code"], "INVALID_JSON");
    assert_eq!(responses[1]["ok"], true);
}

#[test]
fn object_id_method_and_params_validation_keep_the_protocol_shape() {
    let requests = [
        json!([]),
        json!(null),
        json!({"method": "hello"}),
        json!({"id": "", "method": "hello"}),
        json!({"id": 12, "method": "hello"}),
        json!({"id": "x".repeat(129), "method": "hello"}),
        json!({"id": "method-missing"}),
        json!({"id": "wrong-method", "method": 2}),
        json!({"id": "wrong-params", "method": "hello", "params": null}),
        json!({"id": "unknown", "method": "deleteDirectory", "params": {"path": "C:\\"}}),
    ];
    let input = requests
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    let (_, responses) = run_stream(input.as_bytes());
    for response in &responses[..6] {
        assert_eq!(response["id"], Value::Null);
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "INVALID_REQUEST");
    }
    assert_eq!(responses[6]["id"], "method-missing");
    assert_eq!(responses[7]["id"], "wrong-method");
    assert_eq!(responses[8]["error"]["code"], "INVALID_ARGUMENT");
    assert_eq!(responses[9]["error"]["code"], "UNKNOWN_METHOD");
}

#[test]
fn request_id_limit_counts_unicode_characters_and_preserves_them() {
    let id = "界".repeat(128);
    let input = json!({"id": id, "method": "hello"}).to_string() + "\n";
    let (code, responses) = run_stream(input.as_bytes());
    assert_eq!(code, 0);
    assert_eq!(responses[0]["id"], id);
    assert_eq!(responses[0]["ok"], true);
}

#[test]
fn exact_maximum_frame_is_accepted_and_eof_needs_no_trailing_newline() {
    let prefix = "{\"id\":\"max\",\"method\":\"hello\",\"padding\":\"";
    let suffix = "\"}\n";
    let input = format!(
        "{prefix}{}{suffix}",
        "x".repeat(MAX_LINE_BYTES - prefix.len() - suffix.len())
    );
    assert_eq!(input.len(), MAX_LINE_BYTES);
    let (code, responses) = run_stream(input.as_bytes());
    assert_eq!(code, 0);
    assert_eq!(responses[0]["ok"], true);
    let (code, responses) = run_stream(b"{\"id\":\"last\",\"method\":\"hello\"}");
    assert_eq!(code, 0);
    assert_eq!(responses[0]["id"], "last");
}

#[test]
fn oversized_line_closes_the_connection_without_parsing_a_fragment() {
    let mut input = vec![b'x'; MAX_LINE_BYTES + 30];
    input.extend_from_slice(b"\n{\"id\":\"never\",\"method\":\"hello\"}\n");
    let mut cursor = Cursor::new(input);
    let mut output = Vec::new();
    let mut engine = Engine::new(Box::new(DemoBackend::new()));
    assert_eq!(serve(&mut cursor, &mut output, &mut engine).unwrap(), 2);
    assert_eq!(cursor.position(), (MAX_LINE_BYTES + 1) as u64);
    let text = String::from_utf8(output).unwrap();
    let responses: Vec<Value> = text
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(responses.len(), 1);
    assert_eq!(responses[0]["id"], Value::Null);
    assert_eq!(responses[0]["error"]["code"], "REQUEST_TOO_LARGE");
}

#[test]
fn multibyte_requests_are_limited_by_bytes_before_decoding() {
    let input = json!({"id": "unicode", "method": "hello", "padding": "界".repeat(22_000)})
        .to_string()
        + "\n";
    assert!(input.chars().count() < MAX_LINE_BYTES);
    assert!(input.len() > MAX_LINE_BYTES);
    let (code, responses) = run_stream(input.as_bytes());
    assert_eq!(code, 2);
    assert_eq!(responses[0]["error"]["code"], "REQUEST_TOO_LARGE");
}

#[test]
fn native_demo_process_reserves_stdout_for_json_lines() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_uninstallr-helper"))
        .arg("--demo")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    input.write_all(b"broken\n{\"id\":\"one\",\"method\":\"hello\"}\n{\"id\":\"two\",\"method\":\"inventory\"}\n").unwrap();
    drop(input);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let text = String::from_utf8(output.stdout).unwrap();
    let responses: Vec<Value> = text
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(responses.len(), 3);
    assert_eq!(responses[0]["error"]["code"], "INVALID_JSON");
    assert_eq!(responses[1]["result"]["version"], VERSION);
    assert_eq!(responses[2]["result"]["demo"], true);
}

#[test]
fn native_version_prints_only_the_canonical_compiled_version() {
    let output = Command::new(env!("CARGO_BIN_EXE_uninstallr-helper"))
        .arg("--version")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim_end(),
        VERSION
    );
    assert!(output.stderr.is_empty());
}

#[test]
fn unknown_arguments_fail_without_starting_a_protocol_session() {
    let output = Command::new(env!("CARGO_BIN_EXE_uninstallr-helper"))
        .arg("--run-anything")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8(output.stderr)
        .unwrap()
        .contains("INVALID_ARGUMENT"));
}

#[cfg(not(windows))]
#[test]
fn non_windows_hosts_require_explicit_demo_mode() {
    let output = Command::new(env!("CARGO_BIN_EXE_uninstallr-helper"))
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8(output.stderr)
        .unwrap()
        .contains("UNSUPPORTED_PLATFORM"));
}
