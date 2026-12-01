//! Conservative Windows providers: read-only discovery and exact, revalidated removal.
//! This module never writes the registry, invokes a command shell, or deletes leftovers.
use crate::models::{app_record, Backend, Command, HelperError, Record, Result};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;

const ARP_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
const SELF_ARP_KEY: &str = "{C2ABE5C0-ED02-4E2E-A0A4-92E6C24D4753}_is1";
const SELF_REMOVE_REASON: &str = "Close Uninstallr, then remove it through Windows Settings. It cannot uninstall itself while running.";
const SCRIPT_HOSTS: &[&str] = &[
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "cscript.exe",
    "wscript.exe",
    "rundll32.exe",
    "regsvr32.exe",
    "mshta.exe",
    "msiexec.exe",
    "explorer.exe",
    "reg.exe",
    "python.exe",
    "pythonw.exe",
    "node.exe",
    "wsl.exe",
    "bash.exe",
];
const CRITICAL_APPX: &[&str] = &[
    "microsoft.windowsstore",
    "microsoft.desktopappinstaller",
    "microsoftwindows.client",
    "microsoft.windows.shellexperiencehost",
    "microsoft.windows.startmenuexperiencehost",
    "microsoft.aad.brokerplugin",
    "microsoft.accountscontrol",
    "microsoft.sechealthui",
    "microsoft.windows.cloudexperiencehost",
    "microsoft.windows.oobenetwork",
];
const RUNTIME_WORDS: &[&str] = &[
    "redistributable",
    ".net runtime",
    ".net host",
    ".net framework",
    "windows desktop runtime",
    "webview2 runtime",
    "windows app runtime",
    "windows sdk",
    "windows software development kit",
];
const PROTECTED_WINGET: &[&str] = &[
    "microsoft.vcredist",
    "microsoft.dotnet",
    "microsoft.windowsappruntime",
    "microsoft.windowssdk",
    "microsoft.windows.sdk",
    "microsoft.edgewebview2runtime",
    "microsoft.webview2",
    "microsoft.appinstaller",
    "microsoft.desktopappinstaller",
    "microsoft.vclibs",
    "microsoft.ui.xaml",
];
const INVENTORY_LIMIT: u64 = 16 * 1024 * 1024;
const APPX_DISCOVER: &str = r#"$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);
$p = @(Get-AppxPackage -PackageTypeFilter Main,Bundle -ErrorAction Stop |
  Select-Object Name,@{Name='Version';Expression={$_.Version.ToString()}},Publisher,
    PackageFullName,PackageFamilyName,InstallLocation,IsFramework,IsResourcePackage,
    NonRemovable,@{Name='SignatureKind';Expression={$_.SignatureKind.ToString()}},IsBundle);
ConvertTo-Json -InputObject $p -Compress -Depth 4
"#;
const APPX_REMOVE: &str = r#"$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);
$full = $env:UNINSTALLR_PACKAGE_ID;
$p = @(Get-AppxPackage -PackageTypeFilter Main,Bundle -ErrorAction Stop |
  Where-Object { $_.PackageFullName -ceq $full });
if ($p.Count -ne 1) { throw 'The exact package is no longer uniquely installed.' };
if ($p[0].IsFramework -or $p[0].IsResourcePackage -or $p[0].NonRemovable -or
    $p[0].SignatureKind.ToString() -eq 'System') { throw 'Protected Windows package.' };
Remove-AppxPackage -Package $full -ErrorAction Stop
"#;

#[cfg(not(windows))]
fn windows_required() -> HelperError {
    HelperError::new(
        "WINDOWS_REQUIRED",
        "Live discovery requires Windows. Start with --demo to explore sample data.",
    )
}
fn clean(value: &Value, limit: usize) -> String {
    let text = match value {
        Value::Null => String::new(),
        Value::String(value) => value.clone(),
        other => other.to_string(),
    };
    text.replace('\0', "").trim().chars().take(limit).collect()
}
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64().is_some_and(|n| n != 0.0),
        Value::String(value) => !value.is_empty(),
        Value::Array(value) => !value.is_empty(),
        Value::Object(value) => !value.is_empty(),
    }
}
fn is_one(value: &Value) -> bool {
    value.as_i64() == Some(1) || value.as_bool() == Some(true)
}
fn field<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().unwrap_or("")
}
fn optional_text(value: &Value, limit: usize) -> Value {
    let value = clean(value, limit);
    if value.is_empty() {
        Value::Null
    } else {
        json!(value)
    }
}

/// Reject UNC/device paths, drive-relative paths, traversal, and alternate streams.
fn local_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
        && !path
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '<' | '>' | '|' | '?' | '*'))
        && !path[2..].contains(':')
        && !path
            .split(['\\', '/'])
            .any(|part| part == ".." || (part != "." && part.ends_with([' ', '.'])))
}
fn normalize_path(path: &str) -> String {
    let replaced = path.replace('/', "\\");
    // Keep this total even when called with malformed registry data. Callers
    // still require local_absolute before using the result as a filesystem path.
    if !local_absolute(path) {
        return replaced;
    }
    let drive = &replaced[..2];
    let parts: Vec<&str> = replaced[2..]
        .split('\\')
        .filter(|p| !p.is_empty() && *p != ".")
        .collect();
    format!("{drive}\\{}", parts.join("\\"))
}
fn join_path(base: &str, name: &str) -> String {
    format!("{}\\{}", base.trim_end_matches(['\\', '/']), name)
}
fn same_or_below(path: &str, base: &str) -> bool {
    path == base || path.starts_with(&format!("{}\\", base.trim_end_matches('\\')))
}

// Environment expansion is performed before splitting the executable, as Windows
// registry commands commonly contain %ProgramFiles%. Unknown variables stay literal.
fn expand_vars(command: &str) -> String {
    let vars: Vec<(String, String)> = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .collect();
    expand_vars_with(command, |key| {
        vars.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.clone())
    })
}
fn expand_vars_with(command: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let chars: Vec<char> = command.chars().collect();
    let mut result = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\'' {
            result.push(chars[i]);
            i += 1;
            while i < chars.len() {
                let c = chars[i];
                result.push(c);
                i += 1;
                if c == '\'' {
                    break;
                }
            }
            continue;
        }
        if chars[i] == '%' {
            if i + 1 < chars.len() && chars[i + 1] == '%' {
                result.push('%');
                i += 2;
                continue;
            }
            if let Some(end) = (i + 1..chars.len()).find(|&j| chars[j] == '%') {
                let key: String = chars[i + 1..end].iter().collect();
                if let Some(value) = lookup(&key) {
                    result.push_str(&value);
                } else {
                    result.extend(chars[i..=end].iter());
                }
                i = end + 1;
                continue;
            }
        }
        if chars[i] == '$' && i + 1 < chars.len() {
            if chars[i + 1] == '$' {
                result.push('$');
                i += 2;
                continue;
            }
            if chars[i + 1] == '{' {
                if let Some(end) = (i + 2..chars.len()).find(|&j| chars[j] == '}') {
                    let key: String = chars[i + 2..end].iter().collect();
                    if let Some(value) = lookup(&key) {
                        result.push_str(&value);
                    } else {
                        result.extend(chars[i..=end].iter());
                    }
                    i = end + 1;
                    continue;
                }
            } else {
                let mut end = i + 1;
                while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_')
                {
                    end += 1;
                }
                if end > i + 1 {
                    let key: String = chars[i + 1..end].iter().collect();
                    if let Some(value) = lookup(&key) {
                        result.push_str(&value);
                    } else {
                        result.extend(chars[i..end].iter());
                    }
                    i = end;
                    continue;
                }
            }
        }
        result.push(chars[i]);
        i += 1;
    }
    result
}
fn executable_and_tail(command: &str) -> Result<(String, String)> {
    let expanded = expand_vars(command);
    literal_executable_and_tail(expanded.trim())
}

/// Split a command that has already been expanded and reviewed. Do not expand
/// environment variables again when forwarding its opaque argument tail to UAC.
pub(crate) fn literal_executable_and_tail(command: &str) -> Result<(String, String)> {
    if command.is_empty() || command.contains(['\0', '\r', '\n']) {
        return Err(HelperError::new(
            "UNSUPPORTED_COMMAND",
            "The registered uninstall command is missing or invalid.",
        ));
    }
    let (executable, tail) = if let Some(quoted) = command.strip_prefix('"') {
        let end = quoted.find('"').ok_or_else(|| {
            HelperError::new(
                "UNSUPPORTED_COMMAND",
                "The registered executable has an unmatched quote.",
            )
        })?;
        let (exe, tail) = (&quoted[..end], &quoted[end + 1..]);
        if !tail.is_empty() && !tail.starts_with(char::is_whitespace) {
            return Err(HelperError::new(
                "UNSUPPORTED_COMMAND",
                "The executable and its arguments are not separated.",
            ));
        }
        (exe, tail)
    } else {
        let end = command.find(char::is_whitespace).unwrap_or(command.len());
        (&command[..end], &command[end..])
    };
    if !local_absolute(executable) || !executable.to_ascii_lowercase().ends_with(".exe") {
        return Err(HelperError::new("UNSUPPORTED_COMMAND", "This command needs manual review: its executable path is not an unambiguous local .exe. Paths containing spaces must be quoted."));
    }
    let normalized = normalize_path(executable);
    let basename = normalized
        .rsplit('\\')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if SCRIPT_HOSTS.contains(&basename.as_str()) {
        return Err(HelperError::new("UNSUPPORTED_COMMAND", "This uninstall entry uses a command or script host. Use Windows Settings or its vendor uninstaller."));
    }
    Ok((normalized, tail.to_string()))
}
/// Windows CRT quoting for previews and the executable portion only. Vendor
/// arguments are deliberately never split or requoted.
fn quote_arg(value: &str) -> String {
    if !value.is_empty() && !value.contains('"') && !value.chars().any(char::is_whitespace) {
        return value.to_owned();
    }
    let mut out = String::from("\"");
    let mut slashes = 0;
    for c in value.chars() {
        if c == '\\' {
            slashes += 1;
            continue;
        }
        if c == '"' {
            out.push_str(&"\\".repeat(slashes * 2 + 1));
        } else {
            out.push_str(&"\\".repeat(slashes));
        }
        slashes = 0;
        out.push(c);
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
}
fn command_line(argv: &[String]) -> String {
    argv.iter()
        .map(|a| quote_arg(a))
        .collect::<Vec<_>>()
        .join(" ")
}
fn valid_guid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 38
        && bytes[0] == b'{'
        && bytes[37] == b'}'
        && bytes[1..37].iter().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                *b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
fn valid_package_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
}
fn valid_appx_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._~-".contains(&c))
}
fn blocked_arp(values: &Value, key: &str) -> Option<String> {
    let name = clean(&values["DisplayName"], 2048).to_lowercase();
    let reason = if name == "uninstallr" || key.eq_ignore_ascii_case(SELF_ARP_KEY) {
        SELF_REMOVE_REASON
    } else if is_one(&values["SystemComponent"]) || is_one(&values["NoRemove"]) {
        "Windows or the installer marks this entry as hidden, protected, or non-removable."
    } else if truthy(&values["ParentKeyName"])
        || ["update", "hotfix", "security update", "service pack"]
            .contains(&clean(&values["ReleaseType"], 2048).to_lowercase().as_str())
    {
        "This is an update or child component. Manage it through Windows or the parent product."
    } else if RUNTIME_WORDS.iter().any(|word| name.contains(word)) {
        "Shared runtime or development component. Removal is disabled in this alpha because other applications may depend on it."
    } else {
        return None;
    };
    Some(reason.to_owned())
}
fn arp_record(hive: &str, view: u32, key: &str, values: Value, system_dir: &str) -> Record {
    let identity = format!("{hive}\\{ARP_KEY}\\{key} [{view}-bit view]");
    let mut record = app_record("win32", &identity, &clean(&values["DisplayName"], 256));
    record.public["version"] = json!(clean(&values["DisplayVersion"], 128));
    record.public["publisher"] = json!(clean(&values["Publisher"], 256));
    record.public["scope"] = json!(if hive == "HKCU" { "user" } else { "machine" });
    record.public["installLocation"] = optional_text(&values["InstallLocation"], 2048);
    record.public["sizeBytes"] = values["EstimatedSize"]
        .as_u64()
        .filter(|v| *v <= 1_u64 << 50)
        .map(|v| json!(v * 1024))
        .unwrap_or(Value::Null);
    let date = clean(&values["InstallDate"], 32);
    record.public["installedAt"] = if date.len() == 8 && date.bytes().all(|c| c.is_ascii_digit()) {
        json!(format!("{}-{}-{}", &date[..4], &date[4..6], &date[6..]))
    } else {
        Value::Null
    };
    record.public["tags"] = json!([format!("{view}-bit registry")]);
    record.private = json!({"hive":hive,"view":view,"key":key,"values":values});
    let reason = blocked_arp(&record.private["values"], key).or_else(|| {
        arp_command(&record, system_dir, false, false)
            .err()
            .map(|e| e.message)
    });
    record.public["canUninstall"] = json!(reason.is_none());
    record.public["reason"] = json!(reason);
    if !record.public["reason"].is_null() {
        record.public["tags"]
            .as_array_mut()
            .unwrap()
            .push(json!("Review required"));
    }
    record
}
fn arp_command(
    record: &Record,
    system_dir: &str,
    silent: bool,
    require_exists: bool,
) -> Result<Command> {
    let values = &record.private["values"];
    let key = field(&record.private, "key");
    if let Some(reason) = blocked_arp(values, key) {
        return Err(HelperError::new("PROTECTED", reason));
    }
    let elevation = record.public["scope"] == "machine";
    if is_one(&values["WindowsInstaller"]) {
        if !valid_guid(key) {
            return Err(HelperError::new(
                "UNSUPPORTED_COMMAND",
                "Windows Installer entry has no exact product-code GUID.",
            ));
        }
        let executable = join_path(system_dir, "msiexec.exe");
        if require_exists && !Path::new(&executable).is_file() {
            return Err(HelperError::new(
                "MISSING_BINARY",
                "Windows Installer could not be found in the Windows system directory.",
            ));
        }
        let mut argv = vec![
            executable,
            "/x".to_owned(),
            key.to_owned(),
            "/norestart".to_owned(),
        ];
        if silent {
            argv.push("/quiet".to_owned());
        }
        return Ok(Command {
            preview: command_line(&argv),
            argv,
            requires_elevation: elevation,
            warnings: vec![
                "Windows Installer controls removal. A system elevation prompt may appear."
                    .to_owned(),
            ],
            env: vec![],
            raw_commandline: None,
        });
    }
    let mut warnings = vec![];
    let raw = if silent && truthy(&values["QuietUninstallString"]) {
        &values["QuietUninstallString"]
    } else {
        if silent {
            warnings.push("No registered quiet command exists; the vendor's normal uninstall interface will open.".to_owned());
        }
        &values["UninstallString"]
    };
    let raw = raw.as_str().filter(|s| s.encode_utf16().count() < 32767 && !s.contains('\0')).ok_or_else(|| HelperError::new("UNSUPPORTED_COMMAND", "The registered uninstall command is invalid or exceeds the Windows command-line limit."))?;
    let (executable, tail) = executable_and_tail(raw)?;
    if require_exists && !Path::new(&executable).is_file() {
        return Err(HelperError::new("MISSING_BINARY", "The registered vendor uninstaller no longer exists. No substitute executable will be launched."));
    }
    let raw_line = quote_arg(&executable) + &tail;
    if raw_line.encode_utf16().count() >= 32767 {
        return Err(HelperError::new(
            "UNSUPPORTED_COMMAND",
            "The expanded uninstall command exceeds the Windows command-line limit.",
        ));
    }
    warnings
        .push("The vendor uninstaller controls its own prompts and restart behavior.".to_owned());
    warnings.push("If Windows requires administrator permission, a UAC prompt will appear for this uninstaller. Declining it cancels this operation and stops the batch.".to_owned());
    Ok(Command {
        argv: vec![executable],
        preview: raw_line.clone(),
        requires_elevation: elevation,
        warnings,
        env: vec![],
        raw_commandline: Some(raw_line),
    })
}
fn appx_records(rows: Value) -> Result<Vec<Record>> {
    let rows = match rows {
        Value::Object(_) => vec![rows],
        Value::Array(rows) => rows,
        _ => {
            return Err(HelperError::new(
                "INVALID_APPX_DATA",
                "Windows returned an unexpected package inventory.",
            ))
        }
    };
    let pairs: HashSet<String> = rows
        .iter()
        .filter(|r| truthy(&r["IsBundle"]))
        .map(|r| json!([r["PackageFamilyName"], r["Version"]]).to_string())
        .collect();
    let mut seen = HashSet::new();
    let mut records = vec![];
    for row in rows {
        if !row.is_object() {
            continue;
        }
        // Package identities are never truncated or repaired into a different identity.
        let full = field(&row, "PackageFullName");
        if !valid_appx_id(full) || seen.contains(full) {
            continue;
        }
        if !truthy(&row["IsBundle"])
            && pairs.contains(&json!([row["PackageFamilyName"], row["Version"]]).to_string())
        {
            continue;
        }
        seen.insert(full.to_owned());
        let name = clean(&row["Name"], 256);
        let signature = clean(&row["SignatureKind"], 64).to_lowercase();
        let protected = ["IsFramework", "IsResourcePackage", "NonRemovable"]
            .iter()
            .any(|key| truthy(&row[*key]))
            || ["system", "4"].contains(&signature.as_str())
            || CRITICAL_APPX
                .iter()
                .any(|prefix| name.to_lowercase().starts_with(prefix));
        let mut record = app_record("store", full, &name);
        record.public["version"] = json!(clean(&row["Version"], 128));
        record.public["publisher"] = json!(clean(&row["Publisher"], 512));
        record.public["scope"] = json!("user");
        record.public["installLocation"] = optional_text(&row["InstallLocation"], 2048);
        record.public["canUninstall"] = json!(!protected);
        record.public["reason"] = if protected {
            json!("Protected Windows, Store infrastructure, framework, or resource package.")
        } else {
            Value::Null
        };
        record.public["tags"] = if protected {
            json!(["Current user", "Protected"])
        } else {
            json!(["Current user"])
        };
        record.private = json!({"package":full,"family":row["PackageFamilyName"],"protected":protected,"name":name,"version":row["Version"]});
        records.push(record);
    }
    Ok(records)
}
fn is_self_winget(identifier: &str) -> bool {
    let id = identifier.to_ascii_lowercase();
    id == "uninstallr" || id.ends_with(".uninstallr")
}
fn winget_records(document: Value) -> Result<Vec<Record>> {
    let sources = document["Sources"].as_array().ok_or_else(|| {
        HelperError::new(
            "INVALID_WINGET_DATA",
            "WinGet returned an unexpected export format.",
        )
    })?;
    let mut records = vec![];
    let mut seen = HashSet::new();
    for source in sources {
        if source["SourceDetails"]["Name"] != "winget" {
            continue;
        }
        let Some(packages) = source["Packages"].as_array() else {
            continue;
        };
        for package in packages {
            let identifier = field(package, "PackageIdentifier");
            if !valid_package_id(identifier) {
                continue;
            }
            let version = clean(&package["Version"], 128);
            let identity = format!("winget:{identifier}@{version}");
            if !seen.insert(identity.clone()) {
                continue;
            }
            let reason = if is_self_winget(identifier) {
                Some(SELF_REMOVE_REASON)
            } else if PROTECTED_WINGET
                .iter()
                .any(|p| identifier.to_ascii_lowercase().starts_with(p))
            {
                Some("Known shared runtime or Windows infrastructure package. Removal is disabled in this alpha.")
            } else {
                None
            };
            let mut record = app_record("winget", &identity, identifier);
            record.public["version"] = json!(version);
            record.public["publisher"] = json!("WinGet catalog");
            record.public["canUninstall"] = json!(reason.is_none());
            record.public["reason"] = json!(reason);
            record.public["tags"] = if reason.is_some() {
                json!(["Alternate record", "Size unknown", "Protected"])
            } else {
                json!(["Alternate record", "Size unknown"])
            };
            record.private = json!({"package":identifier,"version":version,"source":"winget"});
            records.push(record);
        }
    }
    Ok(records)
}
fn safe_leftover_path(
    path: &str,
    name: &str,
    publisher: &str,
    active_locations: &[String],
    protected_paths: &[String],
) -> (bool, String) {
    let fail = |reason: &str| (false, reason.to_owned());
    if !local_absolute(path) {
        return fail("The registered location is not a plain local absolute path.");
    }
    let normalized = normalize_path(path).to_lowercase();
    let parts: Vec<&str> = normalized[2..]
        .split('\\')
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() < 2 {
        return fail("Drive roots and top-level directories are not leftover candidates.");
    }
    for base in protected_paths
        .iter()
        .filter(|p| local_absolute(p))
        .map(|p| normalize_path(p).to_lowercase())
    {
        if same_or_below(&base, &normalized) {
            return fail("This location is a shared or system directory.");
        }
    }
    for other in active_locations
        .iter()
        .filter(|p| local_absolute(p))
        .map(|p| normalize_path(p).to_lowercase())
    {
        if same_or_below(&other, &normalized) || same_or_below(&normalized, &other) {
            return fail(
                "Another installed application uses this directory or a parent/child directory.",
            );
        }
    }
    let normalize_name = |value: &str| {
        value
            .to_ascii_lowercase()
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .collect::<String>()
    };
    let leaf = normalize_name(parts.last().unwrap());
    if leaf.len() < 3
        || [
            "bin",
            "data",
            "programs",
            "commonfiles",
            "shared",
            "appdata",
            "local",
            "roaming",
            "temp",
        ]
        .contains(&leaf.as_str())
    {
        return fail("The directory name is too broad to establish application ownership.");
    }
    if leaf == normalize_name(publisher) || !normalize_name(name).contains(&leaf) {
        return fail(
            "The registered directory cannot be associated confidently with this application name.",
        );
    }
    (true,"Registered install directory remains after confirmed removal. Review its contents; it may contain personal data.".to_owned())
}

#[cfg(windows)]
#[path = "windows_native.rs"]
mod native;

pub struct WindowsBackend {
    windows_dir: String,
    system_dir: String,
    powershell: String,
    winget: Option<String>,
}
impl WindowsBackend {
    pub fn new() -> Result<Self> {
        #[cfg(not(windows))]
        {
            Err(windows_required())
        }
        #[cfg(windows)]
        {
            let windows_dir = native::windows_directory()?;
            let sysnative = join_path(&windows_dir, "Sysnative");
            let system_dir = if Path::new(&sysnative).is_dir() {
                sysnative
            } else {
                join_path(&windows_dir, "System32")
            };
            let powershell = join_path(&system_dir, r"WindowsPowerShell\v1.0\powershell.exe");
            let winget = std::env::var("LOCALAPPDATA")
                .ok()
                .filter(|p| local_absolute(p))
                .map(|p| join_path(&p, r"Microsoft\WindowsApps\winget.exe"));
            Ok(Self {
                windows_dir,
                system_dir,
                powershell,
                winget,
            })
        }
    }
    fn powershell_argv(&self, script: &str) -> Result<Vec<String>> {
        use base64::Engine;
        if !Path::new(&self.powershell).is_file() {
            return Err(HelperError::new(
                "POWERSHELL_UNAVAILABLE",
                "Windows PowerShell is unavailable in the Windows system directory.",
            ));
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(
            script
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        Ok(vec![
            self.powershell.clone(),
            "-NoLogo".to_owned(),
            "-NoProfile".to_owned(),
            "-NonInteractive".to_owned(),
            "-EncodedCommand".to_owned(),
            encoded,
        ])
    }
    fn read_process(&self, argv: &[String], timeout_secs: u64) -> Result<String> {
        #[cfg(windows)]
        {
            native::read_process(argv, timeout_secs)
        }
        #[cfg(not(windows))]
        {
            let _ = (argv, timeout_secs);
            Err(windows_required())
        }
    }
    fn arp_values(&self, hive: &str, view: u32, key: &str) -> std::io::Result<Option<Value>> {
        #[cfg(windows)]
        {
            native::arp_values(hive, view, key)
        }
        #[cfg(not(windows))]
        {
            let _ = (hive, view, key);
            Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "Windows registry is unavailable",
            ))
        }
    }
    fn arp(&self) -> Result<(Vec<Record>, usize)> {
        #[cfg(not(windows))]
        {
            Err(windows_required())
        }
        #[cfg(windows)]
        {
            let mut records = vec![];
            let mut skipped = 0;
            let mut aliases = HashSet::new();
            for hive in ["HKCU", "HKLM"] {
                for view in [64, 32] {
                    let keys = match native::arp_keys(hive, view) {
                        Ok(Some(keys)) => keys,
                        Ok(None) => continue,
                        Err(_) => {
                            skipped += 1;
                            continue;
                        }
                    };
                    for key in keys {
                        let values = match self.arp_values(hive, view, &key) {
                            Ok(Some(values)) => values,
                            Ok(None) => continue,
                            Err(_) => {
                                skipped += 1;
                                continue;
                            }
                        };
                        if clean(&values["DisplayName"], 2048).is_empty() {
                            continue;
                        }
                        let alias = (hive.to_owned(), key.to_lowercase(), values.to_string());
                        if !aliases.insert(alias) {
                            continue;
                        }
                        let mut record = arp_record(hive, view, &key, values, &self.system_dir);
                        if record.public["canUninstall"] == true {
                            if let Err(error) = arp_command(&record, &self.system_dir, false, true)
                            {
                                record.public["canUninstall"] = json!(false);
                                record.public["reason"] = json!(error.message);
                            }
                        }
                        records.push(record);
                    }
                }
            }
            Ok((records, skipped))
        }
    }
    fn appx(&self) -> Result<Vec<Record>> {
        let stdout = self.read_process(&self.powershell_argv(APPX_DISCOVER)?, 60)?;
        let document = serde_json::from_str(&stdout).map_err(|_| {
            HelperError::new(
                "INVALID_APPX_DATA",
                "Windows returned an unreadable package inventory.",
            )
        })?;
        appx_records(document)
    }
    fn winget(&self) -> Result<Vec<Record>> {
        // Inspect the alias itself; following an AppExecLink as an ordinary file
        // can fail even though Windows can launch the registered alias.
        let winget = self.winget.as_ref().filter(|p| std::fs::symlink_metadata(p).is_ok()).ok_or_else(|| HelperError::new("WINGET_UNAVAILABLE", "WinGet is unavailable. Install or enable Microsoft's App Installer to use this alternate view."))?;
        let folder = tempfile::Builder::new()
            .prefix("uninstallr-inventory-")
            .tempdir()
            .map_err(|_| {
                HelperError::new(
                    "DISCOVERY_FAILED",
                    "Cannot create the temporary inventory directory.",
                )
            })?;
        let output = folder.path().join("inventory.json");
        let argv = vec![
            winget.clone(),
            "export".to_owned(),
            "--output".to_owned(),
            output.to_string_lossy().into_owned(),
            "--source".to_owned(),
            "winget".to_owned(),
            "--include-versions".to_owned(),
            "--disable-interactivity".to_owned(),
        ];
        self.read_process(&argv, 90)?;
        let metadata = std::fs::metadata(&output).map_err(|_| {
            HelperError::new(
                "INVALID_WINGET_DATA",
                "WinGet did not provide a readable JSON inventory.",
            )
        })?;
        if metadata.len() > INVENTORY_LIMIT {
            return Err(HelperError::new(
                "DISCOVERY_TOO_LARGE",
                "The WinGet export exceeds the inventory limit.",
            ));
        }
        use std::io::Read;
        let file = std::fs::File::open(&output).map_err(|_| {
            HelperError::new(
                "INVALID_WINGET_DATA",
                "WinGet did not provide a readable JSON inventory.",
            )
        })?;
        let mut bytes = vec![];
        file.take(INVENTORY_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| {
                HelperError::new(
                    "INVALID_WINGET_DATA",
                    "WinGet did not provide a readable JSON inventory.",
                )
            })?;
        if bytes.len() as u64 > INVENTORY_LIMIT {
            return Err(HelperError::new(
                "DISCOVERY_TOO_LARGE",
                "The WinGet export exceeds the inventory limit.",
            ));
        }
        let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
        let document = serde_json::from_slice(bytes).map_err(|_| {
            HelperError::new(
                "INVALID_WINGET_DATA",
                "WinGet did not provide a readable JSON inventory.",
            )
        })?;
        winget_records(document)
    }
}
impl Backend for WindowsBackend {
    fn platform(&self) -> &str {
        "win32"
    }
    fn demo(&self) -> bool {
        false
    }
    fn discover(&mut self, include_winget: bool) -> Result<(Vec<Record>, Vec<Value>)> {
        let mut records = vec![];
        let mut sources = vec![];
        for (source, label) in [
            ("win32", "Desktop programs"),
            ("store", "Microsoft Store"),
            ("winget", "WinGet"),
        ] {
            if source == "winget" && !include_winget {
                sources.push(json!({"id":source,"label":label,"status":"skipped","count":0,"message":"Optional catalog view is off. It may duplicate desktop programs."}));
                continue;
            }
            let found = match source {
                "win32" => self.arp(),
                "store" => self.appx().map(|r| (r, 0)),
                _ => self.winget().map(|r| (r, 0)),
            };
            match found {
                Ok((found, skipped)) => {
                    let message = if skipped > 0 {
                        format!("Partial registry scan: {skipped} inaccessible entries or views were skipped.")
                    } else if source == "store" {
                        "Current user's packages only.".to_owned()
                    } else if source == "winget" {
                        "Catalog matches only; not proof an app was originally installed by WinGet. May duplicate desktop entries.".to_owned()
                    } else {
                        String::new()
                    };
                    sources.push(json!({"id":source,"label":label,"status":if skipped > 0 {"error"} else {"ready"},"count":found.len(),"message":message}));
                    records.extend(found);
                }
                Err(error) => {
                    let status = if error.code.ends_with("UNAVAILABLE") {
                        "unavailable"
                    } else {
                        "error"
                    };
                    let message = if source == "winget" {
                        format!("{} Open a terminal and run winget list to review any source agreements, then retry.",error.message)
                    } else {
                        error.message
                    };
                    sources.push(json!({"id":source,"label":label,"status":status,"count":0,"message":message}));
                }
            }
        }
        Ok((records, sources))
    }
    fn refresh(&mut self, record: &Record) -> Result<Option<Record>> {
        match field(&record.public, "source") {
            "win32" => {
                let hive = field(&record.private, "hive");
                let view = record.private["view"].as_u64().unwrap_or(0) as u32;
                let key = field(&record.private, "key");
                let Some(values) = self.arp_values(hive, view, key).map_err(|_| {
                    HelperError::new(
                        "REVALIDATION_FAILED",
                        "The installed entry is no longer readable. Refresh before trying again.",
                    )
                })?
                else {
                    return Ok(None);
                };
                if clean(&values["DisplayName"], 2048).is_empty() {
                    return Ok(None);
                }
                Ok(Some(arp_record(hive, view, key, values, &self.system_dir)))
            }
            "store" => Ok(self
                .appx()?
                .into_iter()
                .find(|r| r.public["id"] == record.public["id"])),
            "winget" => Ok(self
                .winget()?
                .into_iter()
                .find(|r| r.public["id"] == record.public["id"])),
            _ => Err(HelperError::new(
                "INVALID_SOURCE",
                "The installed source is not supported.",
            )),
        }
    }
    fn command(&self, record: &Record, silent: bool) -> Result<Command> {
        if record.public["canUninstall"] != true {
            return Err(HelperError::new(
                "PROTECTED",
                record.public["reason"]
                    .as_str()
                    .unwrap_or("This entry cannot be removed by this alpha."),
            ));
        }
        if record.public["source"] == "win32" {
            return arp_command(record, &self.system_dir, silent, true);
        }
        let identifier = field(&record.private, "package");
        if record.public["source"] == "store" {
            if !valid_appx_id(identifier) || truthy(&record.private["protected"]) {
                return Err(HelperError::new(
                    "PROTECTED",
                    "This package identity is invalid or protected.",
                ));
            }
            return Ok(Command {argv:self.powershell_argv(APPX_REMOVE)?,preview:format!("Remove-AppxPackage -Package \"{identifier}\" (current user only)"),requires_elevation:false,warnings:vec!["Removes this package for the current user. App data may be removed by Windows.".to_owned()],env:vec![("UNINSTALLR_PACKAGE_ID".to_owned(),identifier.to_owned())],raw_commandline:None});
        }
        if record.public["source"] != "winget" {
            return Err(HelperError::new(
                "INVALID_SOURCE",
                "The installed source is not supported.",
            ));
        }
        if !valid_package_id(identifier) {
            return Err(HelperError::new(
                "INVALID_PACKAGE_ID",
                "The WinGet package identifier is invalid.",
            ));
        }
        if is_self_winget(identifier) {
            return Err(HelperError::new("PROTECTED", SELF_REMOVE_REASON));
        }
        if PROTECTED_WINGET
            .iter()
            .any(|p| identifier.to_ascii_lowercase().starts_with(p))
        {
            return Err(HelperError::new(
                "PROTECTED",
                "Known shared runtime or Windows infrastructure package.",
            ));
        }
        let executable = self
            .winget
            .as_ref()
            .ok_or_else(|| HelperError::new("WINGET_UNAVAILABLE", "WinGet is unavailable."))?;
        let mut argv = vec![
            executable.clone(),
            "uninstall".to_owned(),
            "--id".to_owned(),
            identifier.to_owned(),
            "--exact".to_owned(),
            "--source".to_owned(),
            "winget".to_owned(),
            "--disable-interactivity".to_owned(),
        ];
        let version = field(&record.private, "version");
        if !version.is_empty() && !version.eq_ignore_ascii_case("unknown") {
            if version.starts_with('-') || version.chars().any(char::is_control) {
                return Err(HelperError::new(
                    "INVALID_PACKAGE_ID",
                    "The exported WinGet version is not a safe exact version value.",
                ));
            }
            argv.extend(["--version".to_owned(), version.to_owned()]);
        }
        argv.push(if silent { "--silent" } else { "--interactive" }.to_owned());
        Ok(Command {preview:command_line(&argv),argv,requires_elevation:true,warnings:vec!["WinGet must resolve exactly one installed match. Source agreements are never accepted automatically.".to_owned(),"WinGet records may refer to the same applications as the desktop inventory.".to_owned()],env:vec![],raw_commandline:None})
    }
    fn fingerprint(&self, record: &Record, command: &Command) -> Result<Value> {
        #[cfg(windows)]
        {
            native::fingerprint(record, command)
        }
        #[cfg(not(windows))]
        {
            let _ = (record, command);
            Err(windows_required())
        }
    }
    fn run(&mut self, _record: &Record, command: &Command) -> Result<(i32, String)> {
        #[cfg(windows)]
        {
            native::run(command)
        }
        #[cfg(not(windows))]
        {
            let _ = command;
            Err(windows_required())
        }
    }
    fn verify_absent(&mut self, record: &Record) -> Result<(bool, String)> {
        if record.public["source"] == "winget" {
            return Ok((false,"WinGet completed, but its catalog export cannot prove physical removal. Refresh and inspect Windows Installed apps before continuing.".to_owned()));
        }
        match self.refresh(record) {
            Ok(current) => Ok((
                current.is_none(),
                "The source entry was checked again after the uninstaller returned.".to_owned(),
            )),
            Err(error) => Ok((
                false,
                format!("Removal could not be verified: {}", error.message),
            )),
        }
    }
    fn leftovers(
        &mut self,
        record: &Record,
        _active_records: &[Record],
    ) -> Result<(Vec<Value>, Vec<String>)> {
        let label = field(&record.public, "name");
        let skipped = |reason: &str| Ok((vec![], vec![format!("{label}: {reason}")]));
        if record.public["source"] != "win32" {
            return skipped("this alpha reports only registered desktop install directories, not Store containers or guessed catalog paths.");
        }
        if !self.verify_absent(record)?.0 {
            return skipped("removal is not confirmed; no leftover directory will be reported.");
        }
        let path = field(&record.public, "installLocation");
        if path.is_empty() {
            return skipped("no registered install location is available; no path was guessed.");
        }
        if !local_absolute(path) {
            return skipped("The registered location is not a plain local absolute path.");
        }
        let windows = normalize_path(&self.windows_dir).to_lowercase();
        let candidate = normalize_path(path).to_lowercase();
        if same_or_below(&candidate, &windows) {
            return skipped("Windows directories are excluded.");
        }
        let mut protected = vec![self.windows_dir.clone()];
        for name in [
            "USERPROFILE",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramData",
            "APPDATA",
            "LOCALAPPDATA",
            "PUBLIC",
        ] {
            if let Ok(value) = std::env::var(name) {
                protected.push(value);
            }
        }
        let refreshed = match self.arp() {
            Ok((records,0)) => records,
            Ok(_) => return skipped("the current desktop inventory is incomplete, so shared directory ownership cannot be checked."),
            Err(_) => return skipped("the current desktop inventory could not be refreshed; ownership was not guessed."),
        };
        let active: Vec<String> = refreshed
            .iter()
            .filter(|r| r.public["id"] != record.public["id"])
            .map(|r| field(&r.public, "installLocation").to_owned())
            .collect();
        let (safe, reason) = safe_leftover_path(
            path,
            label,
            field(&record.public, "publisher"),
            &active,
            &protected,
        );
        if !safe {
            return skipped(&reason);
        }
        #[cfg(not(windows))]
        {
            skipped("the directory could not be inspected safely.")
        }
        #[cfg(windows)]
        {
            match native::inspect_directory(path) {
                Ok(native::DirectoryState::Present) => Ok((
                    vec![
                        json!({"appId":record.public["id"],"appName":label,"path":path,"kind":"directory","confidence":"Review required","reason":reason,"exists":true}),
                    ],
                    vec![],
                )),
                Ok(native::DirectoryState::Reparse) => {
                    skipped("a junction or reparse point was skipped.")
                }
                Ok(native::DirectoryState::Missing) => {
                    skipped("the registered install directory no longer exists.")
                }
                Err(_) => skipped("the directory could not be inspected safely."),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SYSTEM: &str = r"C:\Windows\System32";
    fn desktop(name: &str, key: &str, command: &str) -> Record {
        arp_record(
            "HKCU",
            64,
            key,
            json!({"DisplayName":name,"UninstallString":command}),
            SYSTEM,
        )
    }
    fn backend() -> WindowsBackend {
        WindowsBackend {
            windows_dir: r"C:\Windows".to_owned(),
            system_dir: SYSTEM.to_owned(),
            powershell: join_path(SYSTEM, r"WindowsPowerShell\v1.0\powershell.exe"),
            winget: Some(
                r"C:\Users\Person\AppData\Local\Microsoft\WindowsApps\winget.exe".to_owned(),
            ),
        }
    }
    #[test]
    fn unsafe_or_ambiguous_executables_are_rejected() {
        for command in [
            r"C:\Program Files\Acme\uninstall.exe /S",
            r"\\server\share\uninstall.exe /S",
            r".\uninstall.exe /S",
            r"C:uninstall.exe /S",
            r"C:\Tools\..\uninstall.exe /S",
            r"C:\Tools\uninstall.exe:stream.exe /S",
            r#""C:\Tools\uninstall.exe"/bad"#,
            r#""C:\Tools\uninstall.exe /S"#,
            "C:\\Tools\\uninstall.exe /S\nextra",
            "C:\\Tools\\uninstall.exe /S\0extra",
        ] {
            assert!(
                executable_and_tail(command).is_err(),
                "accepted {command:?}"
            );
        }
        for host in SCRIPT_HOSTS {
            assert!(
                executable_and_tail(&format!(r"C:\Windows\System32\{host} /c something")).is_err()
            );
            assert!(executable_and_tail(&format!(
                r"C:\Windows\System32\{} /c something",
                host.to_ascii_uppercase()
            ))
            .is_err());
        }
    }
    #[test]
    fn vendor_arguments_are_literal_and_not_requoted() {
        let input = r#""C:\Program Files\Acme\uninstall.exe" /S _?=C:\Program Files\Acme --flag="a b" & literal"#;
        let (executable, tail) = executable_and_tail(input).unwrap();
        assert_eq!(executable, r"C:\Program Files\Acme\uninstall.exe");
        assert_eq!(
            tail,
            r#" /S _?=C:\Program Files\Acme --flag="a b" & literal"#
        );
        let record = desktop("Acme", "acme", input);
        let command = arp_command(&record, SYSTEM, false, false).unwrap();
        assert_eq!(command.argv, vec![executable]);
        assert_eq!(command.raw_commandline.as_deref(), Some(input));
        assert!(command.env.is_empty());
        assert!(!command.preview.contains("cmd.exe"));
    }
    #[test]
    fn vendor_review_explains_conditional_uac_for_user_and_machine_entries() {
        for hive in ["HKCU", "HKLM"] {
            let record = arp_record(
                hive,
                64,
                "canon-test",
                json!({
                    "DisplayName": "Canon IJ Scan Utility",
                    "UninstallString": r#""C:\Program Files\Canon\uninstall.exe" /uninstall"#
                }),
                SYSTEM,
            );
            let command = arp_command(&record, SYSTEM, false, false).unwrap();
            assert!(command.warnings.iter().any(
                |warning| warning.contains("UAC prompt") && warning.contains("stops the batch")
            ));
            assert_eq!(command.requires_elevation, hive == "HKLM");
        }
    }

    #[test]
    fn reviewed_unicode_whitespace_executable_survives_the_launch_boundary() {
        use crate::vendor_launch::{run_vendor, VendorLauncher};
        struct Launcher(String);
        impl VendorLauncher for Launcher {
            type Process = ();
            fn launch_direct(&mut self, exe: &str, _raw: &str) -> std::io::Result<()> {
                assert_eq!(exe, self.0);
                Err(std::io::Error::from_raw_os_error(740))
            }
            fn launch_elevated(&mut self, exe: &str, tail: &str) -> std::io::Result<Option<()>> {
                assert_eq!(exe, self.0);
                assert_eq!(tail, " /uninstall");
                Ok(Some(()))
            }
            fn wait(&mut self, _process: ()) -> std::io::Result<i32> {
                Ok(0)
            }
        }
        for whitespace in ['\u{00a0}', '\u{2003}'] {
            let exe = format!("C:\\Apps\\Canon{whitespace}Tools\\uninstall.exe");
            let input = format!("\"{exe}\" /uninstall");
            let record = desktop("Canon test", "canon-test", &input);
            let command = arp_command(&record, SYSTEM, false, false).unwrap();
            let raw = command.raw_commandline.as_deref().unwrap();
            assert_eq!(raw, input);
            assert_eq!(run_vendor(&command, raw, &mut Launcher(exe)).unwrap().0, 0);
        }
    }

    #[test]
    fn environment_expansion_preserves_unknowns_and_quoted_values() {
        let lookup = |key: &str| {
            if key.eq_ignore_ascii_case("ProgramFiles") {
                Some(r"C:\Program Files".to_owned())
            } else {
                None
            }
        };
        assert_eq!(
            expand_vars_with(r#""%ProgramFiles%\Acme\uninstall.exe" /S"#, lookup),
            r#""C:\Program Files\Acme\uninstall.exe" /S"#
        );
        assert_eq!(
            expand_vars_with(
                "%UNKNOWN% ${ProgramFiles} $ProgramFiles %% $$ '%ProgramFiles%'",
                lookup
            ),
            "%UNKNOWN% C:\\Program Files C:\\Program Files % $ '%ProgramFiles%'"
        );
    }
    #[test]
    fn vendor_commands_are_never_truncated_or_nul_repaired() {
        for input in [
            format!(r#""C:\Tools\uninstall.exe" {}"#, "x".repeat(32768)),
            String::from("C:\\Tools\\uninstall.exe\0 /S"),
        ] {
            let record = desktop("Acme", "acme", &input);
            assert_eq!(record.public["canUninstall"], false);
            assert!(arp_command(&record, SYSTEM, false, false).is_err());
        }
        let raw = format!(r"C:\Tools\uninstall.exe {}", "🦀".repeat(17000));
        assert!(arp_command(&desktop("Acme", "acme", &raw), SYSTEM, false, false).is_err());
    }
    #[test]
    fn quiet_commands_are_exact_and_fallback_warns() {
        let mut record = desktop("Acme", "acme", r"C:\Tools\uninstall.exe /normal");
        let fallback = arp_command(&record, SYSTEM, true, false).unwrap();
        assert_eq!(
            fallback.raw_commandline.as_deref(),
            Some(r"C:\Tools\uninstall.exe /normal")
        );
        assert!(fallback
            .warnings
            .iter()
            .any(|w| w.contains("No registered quiet")));
        record.private["values"]["QuietUninstallString"] =
            json!(r"C:\Tools\uninstall.exe /exact-quiet");
        let quiet = arp_command(&record, SYSTEM, true, false).unwrap();
        assert_eq!(
            quiet.raw_commandline.as_deref(),
            Some(r"C:\Tools\uninstall.exe /exact-quiet")
        );
        assert!(!quiet
            .warnings
            .iter()
            .any(|w| w.contains("No registered quiet")));
    }
    #[test]
    fn msi_uses_exact_product_code_and_explicit_system_binary() {
        let guid = "{12345678-1234-1234-1234-123456789ABC}";
        let record = arp_record(
            "HKLM",
            32,
            guid,
            json!({"DisplayName":"Example","WindowsInstaller":1,"UninstallString":"msiexec /I attacker-controlled"}),
            SYSTEM,
        );
        let command = arp_command(&record, SYSTEM, true, false).unwrap();
        assert_eq!(
            command.argv,
            vec![
                r"C:\Windows\System32\msiexec.exe",
                "/x",
                guid,
                "/norestart",
                "/quiet"
            ]
        );
        assert!(command.requires_elevation);
        assert!(command.raw_commandline.is_none());
        for invalid in [
            "not-a-guid",
            "{12345678-1234-1234-1234-123456789ABG}",
            "{12345678-1234-1234-1234-123456789ABC} /quiet",
        ] {
            let record = arp_record(
                "HKLM",
                64,
                invalid,
                json!({"DisplayName":"Example","WindowsInstaller":1}),
                SYSTEM,
            );
            assert!(!record.public["canUninstall"].as_bool().unwrap());
            assert_eq!(
                arp_command(&record, SYSTEM, false, false).unwrap_err().code,
                "UNSUPPORTED_COMMAND"
            );
        }
    }
    #[test]
    fn registry_record_preserves_hive_view_and_private_identity() {
        let values = json!({"DisplayName":"Example","DisplayVersion":"1.2","Publisher":"Maker","EstimatedSize":12,"InstallDate":"20261130","InstallLocation":r"C:\Apps\Example","UninstallString":r"C:\Apps\Example\uninstall.exe"});
        let record = arp_record("HKLM", 32, "product", values.clone(), SYSTEM);
        assert_eq!(
            record.public["identity"],
            format!("HKLM\\{ARP_KEY}\\product [32-bit view]")
        );
        assert_eq!(record.public["sizeBytes"], 12 * 1024);
        assert_eq!(record.public["installedAt"], "2026-11-30");
        assert_eq!(record.public["scope"], "machine");
        assert_eq!(record.private["values"], values);
        assert_eq!(record.private["view"], 32);
        let other = arp_record("HKCU", 64, "product", values, SYSTEM);
        assert_ne!(record.public["id"], other.public["id"]);
    }
    #[test]
    fn protected_registry_entries_cannot_be_reenabled_by_ui_flag() {
        for (name, key, flags) in [
            ("Uninstallr", "other", json!({})),
            ("uNiNsTaLlR", "other", json!({})),
            ("Renamed application", SELF_ARP_KEY, json!({})),
            ("Example", "other", json!({"SystemComponent":1})),
            ("Example", "other", json!({"NoRemove":1})),
            ("Example", "other", json!({"ParentKeyName":"parent"})),
            ("Example", "other", json!({"ReleaseType":"Security Update"})),
            ("Microsoft Visual C++ Redistributable", "other", json!({})),
            ("Microsoft .NET Runtime 9", "other", json!({})),
        ] {
            let mut values =
                json!({"DisplayName":name,"UninstallString":r"C:\Tools\uninstall.exe"});
            values
                .as_object_mut()
                .unwrap()
                .extend(flags.as_object().unwrap().clone());
            let mut record = arp_record("HKCU", 64, key, values, SYSTEM);
            assert_eq!(record.public["canUninstall"], false, "{name}");
            record.public["canUninstall"] = json!(true);
            assert_eq!(
                arp_command(&record, SYSTEM, false, false).unwrap_err().code,
                "PROTECTED"
            );
        }
        for name in ["Uninstallr Tools", "NotUninstallr"] {
            assert_eq!(
                desktop(name, "other", r"C:\Tools\uninstall.exe").public["canUninstall"],
                true
            );
        }
        assert_eq!(
            desktop(
                "Other product",
                &format!("{SELF_ARP_KEY}-extra"),
                r"C:\Tools\uninstall.exe"
            )
            .public["canUninstall"],
            true
        );
    }
    #[test]
    fn appx_bundles_win_without_losing_tilde_identity() {
        let records = appx_records(json!([
            {"Name":"Example","PackageFullName":"Example_1_x64__abc","PackageFamilyName":"Example_abc","Version":"1","IsBundle":false},
            {"Name":"Example","PackageFullName":"Example_1_neutral_~_abc","PackageFamilyName":"Example_abc","Version":"1","IsBundle":true},
            {"Name":"Microsoft.WindowsStore","PackageFullName":"Microsoft.WindowsStore_1_x64__abc"},
            {"Name":"SystemPackage","PackageFullName":"SystemPackage_1_x64__abc","SignatureKind":4},
            {"Name":"Framework","PackageFullName":"Framework_1_x64__abc","IsFramework":true},
            {"Name":"Malformed","PackageFullName":"bad;command"}
        ])).unwrap();
        assert_eq!(records.len(), 4);
        assert_eq!(records[0].private["package"], "Example_1_neutral_~_abc");
        assert_eq!(records[0].public["canUninstall"], true);
        for record in &records[1..] {
            assert_eq!(record.public["canUninstall"], false);
        }
        assert!(appx_records(json!("unexpected")).is_err());
        let overlong = format!("A{}", "a".repeat(512));
        assert!(appx_records(json!({"PackageFullName":overlong}))
            .unwrap()
            .is_empty());
    }
    #[test]
    fn appx_removal_script_is_fixed_and_uses_exact_environment_identity() {
        assert!(APPX_REMOVE.contains("$full = $env:UNINSTALLR_PACKAGE_ID"));
        assert!(APPX_REMOVE.contains("$_.PackageFullName -ceq $full"));
        assert!(APPX_REMOVE.contains("$p.Count -ne 1"));
        assert!(!APPX_REMOVE.contains("-AllUsers"));
        assert!(!valid_appx_id("Package; Remove-Item C:\\"));
        let mut record = appx_records(
            json!({"Name":"Framework","PackageFullName":"Framework_1_x64__abc","IsFramework":true}),
        )
        .unwrap()
        .remove(0);
        record.public["canUninstall"] = json!(true);
        assert_eq!(
            backend().command(&record, false).unwrap_err().code,
            "PROTECTED"
        );
    }
    fn catalog(ids: &[&str]) -> Vec<Record> {
        winget_records(json!({"Sources":[{"SourceDetails":{"Name":"winget"},"Packages":ids.iter().map(|id| json!({"PackageIdentifier":id,"Version":"1.0"})).collect::<Vec<_>>()}]})).unwrap()
    }
    #[test]
    fn winget_only_accepts_valid_exact_ids_from_known_source() {
        let records = winget_records(json!({"Sources":[
            {"SourceDetails":{"Name":"untrusted"},"Packages":[{"PackageIdentifier":"Bad.Source"}]},
            {"SourceDetails":{"Name":"winget"},"Packages":[
                {"PackageIdentifier":"Acme.Editor+","Version":"1.2"},
                {"PackageIdentifier":"Acme.Editor+","Version":"1.2"},
                {"PackageIdentifier":"Microsoft.VCRedist.2015+.x64"},
                {"PackageIdentifier":"bad;cmd"},
                {"PackageIdentifier":"--override"}
            ]}
        ]}))
        .unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].public["canUninstall"], true);
        assert_eq!(records[1].public["canUninstall"], false);
        assert!(winget_records(json!({"Sources":"invalid"})).is_err());
        let command = backend().command(&records[0], true).unwrap();
        assert_eq!(
            &command.argv[1..],
            &[
                "uninstall",
                "--id",
                "Acme.Editor+",
                "--exact",
                "--source",
                "winget",
                "--disable-interactivity",
                "--version",
                "1.2",
                "--silent"
            ]
        );
        assert!(!command
            .argv
            .iter()
            .any(|v| v.contains("accept") || v == "--force"));
        assert!(command.raw_commandline.is_none());
    }
    #[test]
    fn winget_self_and_runtime_protection_is_independent_of_ui_flags() {
        for mut record in catalog(&[
            "Uninstallr",
            "Example.Uninstallr",
            "Example.Product.UNINSTALLR",
            "Microsoft.DotNet.Runtime.9",
            "Microsoft.VCRedist.2015+.x64",
        ]) {
            assert_eq!(record.public["canUninstall"], false);
            record.public["canUninstall"] = json!(true);
            assert_eq!(
                backend().command(&record, false).unwrap_err().code,
                "PROTECTED"
            );
        }
        for record in catalog(&[
            "Uninstallr.Tools",
            "Example.NotUninstallr",
            "Example.UninstallrBeta",
            "NotUninstallr",
        ]) {
            assert_eq!(record.public["canUninstall"], true);
        }
        let mut record = catalog(&["Acme.Editor"]).remove(0);
        record.private["version"] = json!("--force");
        assert_eq!(
            backend().command(&record, false).unwrap_err().code,
            "INVALID_PACKAGE_ID"
        );
    }
    #[test]
    fn winget_export_omission_is_never_proof_of_removal() {
        let record = catalog(&["Acme.Editor"]).remove(0);
        let (absent, detail) = backend().verify_absent(&record).unwrap();
        assert!(!absent);
        assert!(detail.contains("cannot prove physical removal"));
    }
    #[test]
    fn leftovers_reject_roots_ancestors_shared_paths_and_broad_names() {
        let protected = vec![
            r"C:\Windows".to_owned(),
            r"C:\Program Files".to_owned(),
            r"C:\Users\Person\AppData".to_owned(),
        ];
        for candidate in [
            r"C:\",
            r"C:\Apps",
            r"C:\Program Files",
            r"C:\Users\Person",
            r"\\server\Apps\Example",
            r"C:\Apps\..\Example",
            r"C:\Apps\Shared",
            r"C:\Apps\Publisher",
            r"C:\Apps\Unrelated",
            r"C:\Apps\Example.",
            r"C:\Apps\Example ",
        ] {
            assert!(
                !safe_leftover_path(
                    candidate,
                    "Example Application",
                    "Publisher",
                    &[],
                    &protected
                )
                .0,
                "accepted {candidate}"
            );
        }
        for active in [
            r"C:\",
            r"C:\Apps\Example",
            r"C:\Apps",
            r"C:\Apps\Example\Plugin",
        ] {
            assert!(
                !safe_leftover_path(
                    r"C:\Apps\Example",
                    "Example",
                    "Maker",
                    &[active.to_owned()],
                    &protected
                )
                .0
            );
        }
        assert!(
            safe_leftover_path(
                r"C:\Apps\Example",
                "Example Application",
                "Maker",
                &[r"C:\Apps\Other".to_owned()],
                &protected
            )
            .0
        );
        assert!(
            safe_leftover_path(
                r"C:\Program Files\Example",
                "Example Application",
                "Maker",
                &[],
                &protected
            )
            .0
        );
    }
    #[test]
    fn malformed_unicode_locations_never_panic_or_become_local_paths() {
        for location in ["日", "日本語", "🦀", "é:/Example", "λ:\\Example"] {
            assert!(!local_absolute(location));
            assert!(!safe_leftover_path(location, "Example", "Maker", &[], &[]).0);
            assert_eq!(normalize_path(location), location.replace('/', "\\"));
            assert!(
                safe_leftover_path(
                    r"C:\Apps\Example",
                    "Example",
                    "Maker",
                    &[location.to_owned()],
                    &[location.to_owned()]
                )
                .0
            );
        }
    }
    #[test]
    fn source_and_missing_binary_failures_do_not_launch_substitutes() {
        let record = desktop(
            "Example",
            "product",
            r"Z:\NonexistentUninstallrTestFolder\uninstall.exe",
        );
        assert_eq!(
            arp_command(&record, SYSTEM, false, true).unwrap_err().code,
            "MISSING_BINARY"
        );
        #[cfg(not(windows))]
        assert_eq!(
            WindowsBackend::new().err().unwrap().code,
            "WINDOWS_REQUIRED"
        );
    }
}
