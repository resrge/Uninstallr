//! Safety and behavioral parity tests. The backend below never starts a process
//! or inspects the host; it lets installations change between review and launch.
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeSet,
    rc::Rc,
    time::Duration,
};
use uninstallr_helper::{
    demo::DemoBackend,
    engine::Engine,
    models::{app_record, digest, stable_id, Backend, Command, HelperError, Record, Result},
    VERSION,
};

struct State {
    records: Vec<Record>,
    missing: BTreeSet<String>,
    runs: Vec<String>,
    leftovers: Vec<(String, Vec<String>)>,
    error_at: Option<&'static str>,
    exit_code: i32,
    details: String,
    verified_absent: bool,
    fingerprint_marker: String,
    command_marker: String,
    silent_requests: Vec<bool>,
    clock: Rc<Cell<u64>>,
    run_duration: u64,
}

struct FakeBackend(Rc<RefCell<State>>);

impl FakeBackend {
    fn error(&self, at: &str) -> Result<()> {
        if self.0.borrow().error_at == Some(at) {
            Err(HelperError::new(
                "TEST_BACKEND_ERROR",
                format!("Failure at {at}."),
            ))
        } else {
            Ok(())
        }
    }
}

impl Backend for FakeBackend {
    fn platform(&self) -> &str {
        "windows"
    }
    fn demo(&self) -> bool {
        false
    }
    fn discover(&mut self, include_winget: bool) -> Result<(Vec<Record>, Vec<Value>)> {
        self.error("discover")?;
        let state = self.0.borrow();
        Ok((
            state
                .records
                .iter()
                .filter(|record| {
                    !state.missing.contains(id(record))
                        && (include_winget || record.public["source"] != "winget")
                })
                .cloned()
                .collect(),
            vec![],
        ))
    }
    fn refresh(&mut self, record: &Record) -> Result<Option<Record>> {
        self.error("refresh")?;
        let state = self.0.borrow();
        Ok(state
            .records
            .iter()
            .find(|other| id(other) == id(record) && !state.missing.contains(id(record)))
            .cloned())
    }
    fn command(&self, record: &Record, silent: bool) -> Result<Command> {
        self.error("command")?;
        let mut state = self.0.borrow_mut();
        state.silent_requests.push(silent);
        Ok(Command {
            argv: vec![
                "REVIEWED_TEST_COMMAND".into(),
                id(record).into(),
                state.command_marker.clone(),
            ],
            preview: format!("Reviewed test command for {}", record.public["name"]),
            requires_elevation: record.public["scope"] == "machine",
            warnings: vec!["Test backend: no host changes.".into()],
            env: vec![],
            raw_commandline: None,
        })
    }
    fn fingerprint(&self, record: &Record, command: &Command) -> Result<Value> {
        self.error("fingerprint")?;
        Ok(
            json!({"public": record.public, "private": record.private, "argv": command.argv,
            "env": command.env, "raw": command.raw_commandline, "marker": self.0.borrow().fingerprint_marker}),
        )
    }
    fn run(&mut self, record: &Record, _command: &Command) -> Result<(i32, String)> {
        self.error("run")?;
        let mut state = self.0.borrow_mut();
        state.runs.push(id(record).into());
        state.clock.set(state.clock.get() + state.run_duration);
        Ok((state.exit_code, state.details.clone()))
    }
    fn verify_absent(&mut self, _record: &Record) -> Result<(bool, String)> {
        self.error("verify")?;
        Ok((
            self.0.borrow().verified_absent,
            "Exact registration checked.".into(),
        ))
    }
    fn leftovers(
        &mut self,
        record: &Record,
        active: &[Record],
    ) -> Result<(Vec<Value>, Vec<String>)> {
        self.error("leftovers")?;
        self.0.borrow_mut().leftovers.push((
            id(record).into(),
            active.iter().map(|other| id(other).into()).collect(),
        ));
        Ok((
            vec![json!({"appId": id(record), "path": "TEST_ONLY", "exists": true})],
            vec![],
        ))
    }
}

fn id(record: &Record) -> &str {
    record.public["id"].as_str().unwrap()
}

fn removable(source: &str, identity: &str) -> Record {
    let mut record = app_record(source, identity, identity);
    record.public["canUninstall"] = json!(true);
    record.public["scope"] = json!("user");
    record.public["version"] = json!("1.0");
    record
}

struct Fixture {
    engine: Engine,
    state: Rc<RefCell<State>>,
    clock: Rc<Cell<u64>>,
    desktop: String,
    store: String,
    winget: String,
}

impl Fixture {
    fn new() -> Self {
        let records = vec![
            removable("win32", "desktop"),
            removable("store", "store"),
            removable("winget", "winget"),
        ];
        let (desktop, store, winget) = (
            id(&records[0]).into(),
            id(&records[1]).into(),
            id(&records[2]).into(),
        );
        let clock = Rc::new(Cell::new(0));
        let state = Rc::new(RefCell::new(State {
            records,
            missing: BTreeSet::new(),
            runs: vec![],
            leftovers: vec![],
            error_at: None,
            exit_code: 0,
            details: "Vendor details.".into(),
            verified_absent: false,
            fingerprint_marker: "original-file-hash".into(),
            command_marker: "original-command".into(),
            silent_requests: vec![],
            clock: clock.clone(),
            run_duration: 0,
        }));
        let clock_copy = clock.clone();
        let engine = Engine::with_clock(Box::new(FakeBackend(state.clone())), move || {
            Duration::from_secs(clock_copy.get())
        });
        Self {
            engine,
            state,
            clock,
            desktop,
            store,
            winget,
        }
    }
    fn scan(&mut self) -> Value {
        self.engine
            .handle("inventory", &json!({"includeWinget": true}))
            .unwrap()
    }
    fn plan(&mut self, ids: &[String]) -> Value {
        self.engine
            .handle("plan", &json!({"appIds": ids, "silent": false}))
            .unwrap()
    }
    fn desktop_plan(&mut self) -> Value {
        self.plan(&[self.desktop.clone()])
    }
    fn execute(&mut self, plan: &Value, id: &str) -> Result<Value> {
        self.engine
            .handle("execute", &json!({"planId": plan["planId"], "appId": id}))
    }
    fn execute_desktop(&mut self, plan: &Value) -> Result<Value> {
        self.execute(plan, &self.desktop.clone())
    }
}

fn error_code(result: Result<Value>, expected: &str) {
    assert_eq!(result.unwrap_err().code, expected);
}

#[test]
fn stable_ids_and_default_record_schema_preserve_the_original_contract() {
    assert_eq!(stable_id("win32", "test"), "win32:9f86d081884c7d659a2feaa0");
    assert_ne!(stable_id("win32", "test"), stable_id("store", "test"));
    let record = app_record("win32", "test", "Example");
    assert_eq!(record.public.as_object().unwrap().len(), 13);
    assert_eq!(record.public["canUninstall"], false);
    assert_eq!(record.public["scope"], "unknown");
    assert!(record.public["sizeBytes"].is_null());
    assert_eq!(record.private, json!({}));
    assert_eq!(
        digest(&json!({"b": 2, "a": 1})),
        digest(&json!({"a": 1, "b": 2}))
    );
}

#[test]
fn demo_uses_the_existing_inventory_schema_without_inspecting_the_host() {
    let mut engine = Engine::new(Box::new(DemoBackend::new()));
    assert_eq!(
        engine.handle("hello", &json!({})).unwrap(),
        json!({"version": VERSION, "platform": "demo", "demo": true})
    );
    let base = engine.handle("inventory", &json!({})).unwrap();
    assert_eq!(base["apps"].as_array().unwrap().len(), 13);
    assert_eq!(base["sources"][2]["status"], "skipped");
    let inventory = engine
        .handle("inventory", &json!({"includeWinget": true}))
        .unwrap();
    assert_eq!(inventory["apps"].as_array().unwrap().len(), 15);
    assert_eq!(inventory["sources"][0]["count"], 10);
    assert_eq!(inventory["sources"][1]["count"], 3);
    assert_eq!(inventory["sources"][2]["count"], 2);
    let first = &inventory["apps"][0];
    assert_eq!(first["id"], stable_id("win32", "demo-blender"));
    assert_eq!(first["sizeBytes"], 1_380u64 * 1024 * 1024);
    assert_eq!(first["installLocation"], "C:\\Program Files\\Blender");
}

#[test]
fn demo_plan_is_single_use_and_updates_sample_leftovers() {
    let mut engine = Engine::new(Box::new(DemoBackend::new()));
    let inventory = engine.handle("inventory", &json!({})).unwrap();
    let id = inventory["apps"][0]["id"].clone();
    let plan = engine.handle("plan", &json!({"appIds": [id]})).unwrap();
    assert_eq!(plan["warnings"].as_array().unwrap().len(), 1);
    let args = json!({"planId": plan["planId"], "appId": id});
    assert_eq!(engine.handle("execute", &args).unwrap()["status"], "demo");
    error_code(engine.handle("execute", &args), "PLAN_USED");
    let refreshed = engine.handle("inventory", &json!({})).unwrap();
    assert!(!refreshed["apps"]
        .as_array()
        .unwrap()
        .iter()
        .any(|app| app["id"] == id));
    let leftovers = engine
        .handle("scanLeftovers", &json!({"appIds": [id]}))
        .unwrap();
    assert_eq!(leftovers["candidates"].as_array().unwrap().len(), 1);
    assert!(leftovers["candidates"][0]["reason"]
        .as_str()
        .unwrap()
        .contains("Simulated"));
}

#[test]
fn selection_requires_a_scan_known_ids_and_no_duplicate_entries() {
    let mut f = Fixture::new();
    error_code(
        f.engine.handle("plan", &json!({"appIds": [f.desktop]})),
        "SCAN_REQUIRED",
    );
    f.scan();
    error_code(
        f.engine
            .handle("plan", &json!({"appIds": ["C:\\arbitrary.exe"]})),
        "UNKNOWN_APP",
    );
    error_code(
        f.engine
            .handle("plan", &json!({"appIds": [f.desktop, f.desktop]})),
        "DUPLICATE_SELECTION",
    );
    assert!(f.state.borrow().runs.is_empty());
}

#[test]
fn invalid_params_are_rejected_before_backend_work() {
    let mut f = Fixture::new();
    for params in [Value::Null, json!([]), json!(true), json!("text")] {
        error_code(f.engine.handle("hello", &params), "INVALID_ARGUMENT");
    }
    for value in [json!("false"), json!(0), Value::Null, json!([])] {
        error_code(
            f.engine
                .handle("inventory", &json!({"includeWinget": value})),
            "INVALID_ARGUMENT",
        );
        error_code(
            f.engine
                .handle("plan", &json!({"appIds": [f.desktop], "silent": value})),
            "INVALID_ARGUMENT",
        );
    }
    for ids in [
        json!([]),
        json!(null),
        json!([12]),
        json!([""]),
        json!(["x".repeat(161)]),
        json!(vec!["x"; 51]),
    ] {
        error_code(
            f.engine.handle("plan", &json!({"appIds": ids})),
            "INVALID_ARGUMENT",
        );
    }
    error_code(
        f.engine
            .handle("execute", &json!({"planId": 5, "appId": f.desktop})),
        "INVALID_ARGUMENT",
    );
}

#[test]
fn protected_and_mixed_source_batches_never_get_commands() {
    let mut f = Fixture::new();
    f.state.borrow_mut().records[0].public["canUninstall"] = json!(false);
    f.state.borrow_mut().records[0].public["reason"] = json!("Shared component.");
    f.scan();
    let error = f
        .engine
        .handle("plan", &json!({"appIds": [f.desktop]}))
        .unwrap_err();
    assert_eq!(error.code, "PROTECTED");
    assert!(error.message.contains("Shared component."));
    error_code(
        f.engine
            .handle("plan", &json!({"appIds": [f.store, f.winget]})),
        "MIXED_SOURCE_BATCH",
    );
    assert!(f.state.borrow().silent_requests.is_empty());
}

#[test]
fn msi_product_context_ambiguity_is_case_insensitive_and_blocks_even_one_selection() {
    let mut f = Fixture::new();
    let mut second = removable("win32", "same-product-other-context");
    second.private =
        json!({"values": {"WindowsInstaller": 1}, "key": "{ABCDEF01-ABCD-1234-ABCD-123456789012}"});
    f.state.borrow_mut().records[0].private =
        json!({"values": {"WindowsInstaller": 1}, "key": "{abcdef01-abcd-1234-abcd-123456789012}"});
    let second_id = id(&second).to_owned();
    f.state.borrow_mut().records.push(second);
    f.scan();
    error_code(
        f.engine.handle("plan", &json!({"appIds": [f.desktop]})),
        "AMBIGUOUS_PRODUCT",
    );
    error_code(
        f.engine
            .handle("plan", &json!({"appIds": [f.desktop, second_id]})),
        "AMBIGUOUS_PRODUCT",
    );
    assert!(f.state.borrow().silent_requests.is_empty());
}

#[test]
fn native_batches_and_winget_only_batches_remain_available() {
    let mut f = Fixture::new();
    f.scan();
    let native = f.plan(&[f.desktop.clone(), f.store.clone()]);
    assert_eq!(native["items"].as_array().unwrap().len(), 2);
    assert_eq!(native["warnings"].as_array().unwrap().len(), 3);
    let winget = f.plan(&[f.winget.clone()]);
    assert!(winget["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|warning| warning.as_str().unwrap().contains("cannot verify")));
}

#[test]
fn expiry_is_exactly_ten_minutes_and_refresh_invalidates_reviews() {
    let mut f = Fixture::new();
    f.scan();
    let plan = f.desktop_plan();
    f.clock.set(600);
    error_code(f.execute_desktop(&plan), "PLAN_EXPIRED");
    assert!(f.state.borrow().runs.is_empty());
    let plan = f.desktop_plan();
    f.scan();
    error_code(f.execute_desktop(&plan), "PLAN_EXPIRED");
}

#[test]
fn expiry_never_kills_running_work_but_blocks_the_next_item() {
    let mut f = Fixture::new();
    f.scan();
    let plan = f.plan(&[f.desktop.clone(), f.store.clone()]);
    f.clock.set(599);
    f.state.borrow_mut().run_duration = 20;
    assert_eq!(f.execute_desktop(&plan).unwrap()["status"], "completed");
    assert_eq!(f.clock.get(), 619);
    error_code(f.execute(&plan, &f.store.clone()), "PLAN_EXPIRED");
    assert_eq!(f.state.borrow().runs.len(), 1);
}

#[test]
fn review_tokens_are_random_bounded_and_oldest_review_is_evicted() {
    let mut f = Fixture::new();
    f.scan();
    let first = f.desktop_plan();
    let mut ids = BTreeSet::new();
    ids.insert(first["planId"].as_str().unwrap().to_owned());
    for _ in 0..20 {
        let plan = f.desktop_plan();
        let token = plan["planId"].as_str().unwrap();
        assert_eq!(token.len(), 43);
        assert!(token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'));
        assert!(ids.insert(token.into()));
    }
    error_code(f.execute_desktop(&first), "PLAN_EXPIRED");
}

#[test]
fn only_the_selected_app_can_use_a_review_and_silent_mode_is_preserved() {
    let mut f = Fixture::new();
    f.scan();
    let plan = f
        .engine
        .handle("plan", &json!({"appIds": [f.desktop], "silent": true}))
        .unwrap();
    error_code(f.execute(&plan, &f.store.clone()), "UNKNOWN_APP");
    f.execute_desktop(&plan).unwrap();
    assert_eq!(f.state.borrow().silent_requests, vec![true, true]);
    error_code(f.execute_desktop(&plan), "PLAN_USED");
}

#[test]
fn changed_installation_command_or_executable_fingerprint_cannot_launch() {
    for change in ["record", "command", "fingerprint", "private"] {
        let mut f = Fixture::new();
        f.scan();
        let plan = f.desktop_plan();
        {
            let mut state = f.state.borrow_mut();
            match change {
                "record" => state.records[0].public["version"] = json!("changed"),
                "command" => state.command_marker = "new-command".into(),
                "private" => state.records[0].private["location"] = json!("new-location"),
                _ => state.fingerprint_marker = "replaced-executable".into(),
            }
        }
        let result = f.execute_desktop(&plan).unwrap();
        assert_eq!(result["status"], "failed", "{change}");
        assert!(result["message"]
            .as_str()
            .unwrap()
            .starts_with("STALE_PLAN:"));
        assert!(f.state.borrow().runs.is_empty());
        error_code(f.execute_desktop(&plan), "PLAN_USED");
    }
}

#[test]
fn missing_exact_registration_is_skipped_without_a_launch() {
    let mut f = Fixture::new();
    f.scan();
    let plan = f.desktop_plan();
    f.state.borrow_mut().missing.insert(f.desktop.clone());
    let result = f.execute_desktop(&plan).unwrap();
    assert_eq!(result["status"], "skipped");
    assert!(result["exitCode"].is_null());
    assert!(f.state.borrow().runs.is_empty());
    error_code(f.execute_desktop(&plan), "PLAN_USED");
}

#[test]
fn fingerprint_read_failure_fails_closed_at_review_and_execution() {
    let mut f = Fixture::new();
    f.scan();
    f.state.borrow_mut().error_at = Some("fingerprint");
    error_code(
        f.engine.handle("plan", &json!({"appIds": [f.desktop]})),
        "TEST_BACKEND_ERROR",
    );
    f.state.borrow_mut().error_at = None;
    let plan = f.desktop_plan();
    f.state.borrow_mut().error_at = Some("fingerprint");
    let result = f.execute_desktop(&plan).unwrap();
    assert_eq!(result["status"], "failed");
    assert!(result["message"].as_str().unwrap().contains("fingerprint"));
    assert!(f.state.borrow().runs.is_empty());
    error_code(f.execute_desktop(&plan), "PLAN_USED");
}

#[test]
fn every_backend_failure_consumes_the_attempt_and_has_a_finished_timestamp() {
    for failure in ["refresh", "command", "fingerprint", "run", "verify"] {
        let mut f = Fixture::new();
        f.scan();
        let plan = f.desktop_plan();
        f.state.borrow_mut().error_at = Some(failure);
        let result = f.execute_desktop(&plan).unwrap();
        assert_eq!(result["status"], "failed");
        assert!(result["message"]
            .as_str()
            .unwrap()
            .starts_with("TEST_BACKEND_ERROR:"));
        assert!(result["startedAt"].is_string());
        assert!(result["finishedAt"].is_string());
        error_code(f.execute_desktop(&plan), "PLAN_USED");
    }
}

#[test]
fn vendor_exit_statuses_require_positive_verification_before_claiming_removal() {
    for (code, absent, status, reboot) in [
        (0, false, "completed", false),
        (0, true, "removed", false),
        (3010, true, "removed", true),
        (1641, true, "removed", true),
        (3010, false, "completed", true),
        (1602, true, "cancelled", false),
        (1223, true, "cancelled", false),
        (7, true, "failed", false),
    ] {
        let mut f = Fixture::new();
        f.scan();
        let plan = f.desktop_plan();
        f.state.borrow_mut().exit_code = code;
        f.state.borrow_mut().verified_absent = absent;
        let result = f.execute_desktop(&plan).unwrap();
        assert_eq!(result["status"], status, "exit {code}, absent {absent}");
        assert_eq!(result["exitCode"], code);
        assert_eq!(result["rebootRequired"], reboot);
        let report = f
            .engine
            .handle("scanLeftovers", &json!({"appIds": [f.desktop]}))
            .unwrap();
        assert_eq!(
            !report["candidates"].as_array().unwrap().is_empty(),
            status == "removed"
        );
        if reboot {
            assert!(result["message"]
                .as_str()
                .unwrap()
                .contains("restart is required"));
        }
    }
}

#[test]
fn uac_cancellation_keeps_its_message_skips_verification_and_consumes_the_review() {
    let mut f = Fixture::new();
    f.scan();
    let plan = f.desktop_plan();
    {
        let mut state = f.state.borrow_mut();
        state.exit_code = 1223;
        state.details = "The Windows administrator permission request was declined or cancelled. The vendor uninstaller was not started.".into();
        // This would make execute fail if a cancelled launch tried verification.
        state.error_at = Some("verify");
        state.verified_absent = true;
    }
    let result = f.execute_desktop(&plan).unwrap();
    assert_eq!(result["status"], "cancelled");
    assert_eq!(result["exitCode"], 1223);
    assert_eq!(result["rebootRequired"], false);
    assert!(result["message"]
        .as_str()
        .unwrap()
        .contains("administrator permission"));
    assert!(result["message"].as_str().unwrap().contains("not started"));
    error_code(f.execute_desktop(&plan), "PLAN_USED");
    let report = f
        .engine
        .handle("scanLeftovers", &json!({"appIds": [f.desktop]}))
        .unwrap();
    assert!(report["candidates"].as_array().unwrap().is_empty());
    assert!(f.state.borrow().leftovers.is_empty());
    assert_eq!(f.state.borrow().runs.len(), 1);
}

#[test]
fn leftover_inspection_never_guesses_unknown_or_unconfirmed_installations() {
    let mut f = Fixture::new();
    f.scan();
    let report = f
        .engine
        .handle(
            "scanLeftovers",
            &json!({"appIds": [f.desktop, "unknown-id"]}),
        )
        .unwrap();
    assert_eq!(report["candidates"], json!([]));
    assert_eq!(report["warnings"].as_array().unwrap().len(), 2);
    assert!(f.state.borrow().leftovers.is_empty());
    let plan = f.desktop_plan();
    f.state.borrow_mut().verified_absent = true;
    f.execute_desktop(&plan).unwrap();
    f.engine
        .handle("scanLeftovers", &json!({"appIds": [f.desktop]}))
        .unwrap();
    let state = f.state.borrow();
    let (_, active_ids) = &state.leftovers[0];
    assert!(!active_ids.contains(&f.desktop));
    assert!(active_ids.contains(&f.store));
    assert!(active_ids.contains(&f.winget));
}

#[test]
fn arbitrary_deletion_and_process_methods_are_unavailable() {
    let mut f = Fixture::new();
    for method in ["deleteDirectory", "runCommand", "cleanup", "__proto__"] {
        error_code(
            f.engine
                .handle(method, &json!({"path": "C:\\", "command": "anything"})),
            "UNKNOWN_METHOD",
        );
    }
}
