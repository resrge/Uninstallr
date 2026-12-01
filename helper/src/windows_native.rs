//! Native Windows plumbing. All unsafe calls are narrowly scoped and handle-owned.
use super::{is_one, join_path, local_absolute, normalize_path, ARP_KEY, INVENTORY_LIMIT};
use crate::models::{Command, HelperError, Record, Result};
use crate::vendor_launch::{run_vendor, VendorLauncher};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Command as ProcessCommand, Stdio};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_ELEVATION_REQUIRED, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA,
    ERROR_NO_MORE_ITEMS, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS, HANDLE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE,
};
use windows_sys::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
    HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY, REG_DWORD, REG_EXPAND_SZ,
    REG_QWORD, REG_SZ,
};
use windows_sys::Win32::System::SystemInformation::GetWindowsDirectoryW;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, GetExitCodeProcess, WaitForSingleObject, CREATE_NEW_CONSOLE, CREATE_NO_WINDOW,
    INFINITE, PROCESS_INFORMATION, STARTUPINFOW,
};
use windows_sys::Win32::UI::Shell::{
    ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
    SHELLEXECUTEINFOW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}
fn last_error() -> io::Error {
    io::Error::last_os_error()
}
fn io_failure(code: u32) -> io::Error {
    io::Error::from_raw_os_error(code as i32)
}

struct OwnedHandle(HANDLE);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // SAFETY: this owns a valid handle returned by a successful native call.
        unsafe {
            CloseHandle(self.0);
        }
    }
}
struct RegKey(HKEY);
impl Drop for RegKey {
    fn drop(&mut self) {
        // SAFETY: only keys opened by RegOpenKeyExW are wrapped; predefined roots
        // are never owned or closed here.
        unsafe {
            RegCloseKey(self.0);
        }
    }
}

pub(super) fn windows_directory() -> Result<String> {
    let mut buffer = vec![0_u16; 32768];
    // SAFETY: the buffer is writable for the supplied number of UTF-16 units.
    let length = unsafe { GetWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if length == 0 || length >= buffer.len() {
        return Err(HelperError::new(
            "SYSTEM_DIRECTORY",
            "Unable to resolve the Windows installation directory.",
        ));
    }
    let directory = String::from_utf16(&buffer[..length]).map_err(|_| {
        HelperError::new(
            "SYSTEM_DIRECTORY",
            "The Windows installation directory is not readable.",
        )
    })?;
    if !local_absolute(&directory) {
        return Err(HelperError::new(
            "SYSTEM_DIRECTORY",
            "The Windows installation directory is not a plain local path.",
        ));
    }
    Ok(directory)
}
fn open_arp_key(hive: &str, view: u32, key: Option<&str>) -> io::Result<Option<RegKey>> {
    let root = match hive {
        "HKCU" => HKEY_CURRENT_USER,
        "HKLM" => HKEY_LOCAL_MACHINE,
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid registry hive",
            ))
        }
    };
    let flag = match view {
        64 => KEY_WOW64_64KEY,
        32 => KEY_WOW64_32KEY,
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid registry view",
            ))
        }
    };
    if key.is_some_and(|k| k.is_empty() || k.contains(['\0', '\\'])) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid registry entry identity",
        ));
    }
    let path = wide(
        &key.map(|key| format!("{ARP_KEY}\\{key}"))
            .unwrap_or_else(|| ARP_KEY.to_owned()),
    );
    let mut handle = std::ptr::null_mut();
    // SAFETY: root is a predefined valid hive, path is NUL terminated, and the
    // output points to an initialized handle slot. Access is exclusively read-only.
    let status = unsafe { RegOpenKeyExW(root, path.as_ptr(), 0, KEY_READ | flag, &mut handle) };
    if status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND {
        return Ok(None);
    }
    if status != ERROR_SUCCESS {
        return Err(io_failure(status));
    }
    Ok(Some(RegKey(handle)))
}
pub(super) fn arp_keys(hive: &str, view: u32) -> io::Result<Option<Vec<String>>> {
    let Some(root) = open_arp_key(hive, view, None)? else {
        return Ok(None);
    };
    let mut result = vec![];
    // Registry key names have a bounded length; a generous fixed buffer avoids
    // truncating an identity if an entry changes while it is enumerated.
    let mut buffer = vec![0_u16; 32768];
    for index in 0..100_000 {
        let mut length = buffer.len() as u32;
        // SAFETY: root remains alive, buffer is writable, and unused optional
        // output parameters are null as required by RegEnumKeyExW.
        let status = unsafe {
            RegEnumKeyExW(
                root.0,
                index,
                buffer.as_mut_ptr(),
                &mut length,
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if status == ERROR_NO_MORE_ITEMS {
            return Ok(Some(result));
        }
        if status != ERROR_SUCCESS {
            return Err(io_failure(status));
        }
        let name = String::from_utf16(&buffer[..length as usize]).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "Registry key identity is not valid UTF-16",
            )
        })?;
        result.push(name);
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "Registry inventory exceeds the entry limit",
    ))
}
fn query_value(key: &RegKey, name: &str) -> io::Result<Option<Value>> {
    let name = wide(name);
    for _ in 0..3 {
        let mut kind = 0;
        let mut length = 0;
        // SAFETY: the first query requests the size only. Key and name remain valid.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                std::ptr::null(),
                &mut kind,
                std::ptr::null_mut(),
                &mut length,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS && status != ERROR_MORE_DATA {
            return Err(io_failure(status));
        }
        if ![REG_SZ, REG_EXPAND_SZ, REG_DWORD, REG_QWORD].contains(&kind) {
            return Ok(None);
        }
        if length > 1024 * 1024 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Registry value exceeds the inventory limit",
            ));
        }
        let mut data = vec![0_u8; length as usize];
        // SAFETY: data has the exact requested capacity, length is passed in/out,
        // and a concurrent resize is retried rather than using a partial value.
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                std::ptr::null(),
                &mut kind,
                data.as_mut_ptr(),
                &mut length,
            )
        };
        if status == ERROR_MORE_DATA {
            continue;
        }
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(io_failure(status));
        }
        if length as usize > data.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Registry value changed while reading",
            ));
        }
        data.truncate(length as usize);
        return match kind {
            REG_SZ | REG_EXPAND_SZ => {
                if data.len() % 2 != 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "Registry text is not valid UTF-16",
                    ));
                }
                let mut units: Vec<u16> = data
                    .chunks_exact(2)
                    .map(|v| u16::from_le_bytes([v[0], v[1]]))
                    .collect();
                // Remove the terminator, but retain embedded NULs so unsafe raw
                // uninstall strings are rejected rather than repaired.
                if units.last() == Some(&0) {
                    units.pop();
                }
                let value = String::from_utf16(&units).map_err(|_| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "Registry text is not valid UTF-16",
                    )
                })?;
                Ok(Some(json!(value)))
            }
            REG_DWORD if data.len() == 4 => {
                Ok(Some(json!(u32::from_le_bytes(data.try_into().unwrap()))))
            }
            REG_QWORD if data.len() == 8 => {
                Ok(Some(json!(u64::from_le_bytes(data.try_into().unwrap()))))
            }
            REG_DWORD | REG_QWORD => Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Registry integer has an invalid size",
            )),
            _ => Ok(None),
        };
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "Registry value kept changing while reading",
    ))
}
pub(super) fn arp_values(hive: &str, view: u32, key: &str) -> io::Result<Option<Value>> {
    let Some(entry) = open_arp_key(hive, view, Some(key))? else {
        return Ok(None);
    };
    let mut values = Map::new();
    for name in [
        "DisplayName",
        "DisplayVersion",
        "Publisher",
        "InstallLocation",
        "EstimatedSize",
        "InstallDate",
        "UninstallString",
        "QuietUninstallString",
        "WindowsInstaller",
        "SystemComponent",
        "NoRemove",
        "ParentKeyName",
        "ReleaseType",
    ] {
        if let Some(value) = query_value(&entry, name)? {
            values.insert(name.to_owned(), value);
        }
    }
    Ok(Some(Value::Object(values)))
}

fn make_command(argv: &[String]) -> Result<ProcessCommand> {
    let executable = argv
        .first()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| HelperError::new("LAUNCH_FAILED", "The executable identity is missing."))?;
    if argv.iter().any(|a| a.contains('\0')) {
        return Err(HelperError::new(
            "LAUNCH_FAILED",
            "A process argument contains an invalid NUL character.",
        ));
    }
    let mut process = ProcessCommand::new(executable);
    process
        .args(&argv[1..])
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    Ok(process)
}
fn capture_file() -> Result<File> {
    tempfile::tempfile()
        .map_err(|_| HelperError::new("LAUNCH_FAILED", "Cannot create a temporary output file."))
}
fn output_tail(file: &mut File, limit: usize) -> io::Result<String> {
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(limit as u64)))?;
    let mut bytes = vec![];
    file.take(limit as u64).read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
}
pub(super) fn read_process(argv: &[String], timeout_secs: u64) -> Result<String> {
    let mut stdout = capture_file()?;
    let mut stderr = capture_file()?;
    let mut process = make_command(argv)?;
    process
        .stdout(
            stdout
                .try_clone()
                .map_err(|e| HelperError::new("DISCOVERY_FAILED", e.to_string()))?,
        )
        .stderr(
            stderr
                .try_clone()
                .map_err(|e| HelperError::new("DISCOVERY_FAILED", e.to_string()))?,
        );
    let mut child = process.spawn().map_err(|e| {
        HelperError::new("DISCOVERY_FAILED", format!("Cannot start discovery: {e}"))
    })?;
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(e) => {
                // This function only launches read-only discovery, never removal.
                let _ = child.kill();
                let _ = child.wait();
                return Err(HelperError::new(
                    "DISCOVERY_FAILED",
                    format!("Cannot observe discovery: {e}"),
                ));
            }
        }
        let too_large = stdout
            .metadata()
            .map(|m| m.len() > INVENTORY_LIMIT)
            .unwrap_or(true)
            || stderr
                .metadata()
                .map(|m| m.len() > 1024 * 1024)
                .unwrap_or(true);
        if too_large || started.elapsed() >= Duration::from_secs(timeout_secs) {
            // Read-only discovery may be stopped. Uninstaller execution below
            // deliberately has no timeout and never calls kill.
            let _ = child.kill();
            let _ = child.wait();
            return Err(if too_large {
                HelperError::new(
                    "DISCOVERY_TOO_LARGE",
                    "The source returned more data than the inventory limit.",
                )
            } else {
                HelperError::new(
                    "DISCOVERY_TIMEOUT",
                    "Read-only discovery timed out; the source was not treated as complete.",
                )
            });
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    if !status.success() {
        let detail = output_tail(&mut stderr, 900).unwrap_or_default();
        return Err(HelperError::new(
            "DISCOVERY_FAILED",
            format!(
                "Discovery exited with code {}. {detail}",
                status.code().unwrap_or(-1)
            )
            .trim()
            .to_owned(),
        ));
    }
    if stdout
        .metadata()
        .map_err(|e| HelperError::new("DISCOVERY_FAILED", e.to_string()))?
        .len()
        > INVENTORY_LIMIT
    {
        return Err(HelperError::new(
            "DISCOVERY_TOO_LARGE",
            "The source returned more data than the inventory limit.",
        ));
    }
    stdout
        .seek(SeekFrom::Start(0))
        .map_err(|e| HelperError::new("DISCOVERY_FAILED", e.to_string()))?;
    let mut bytes = vec![];
    stdout
        .take(INVENTORY_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| HelperError::new("DISCOVERY_FAILED", e.to_string()))?;
    if bytes.len() as u64 > INVENTORY_LIMIT {
        return Err(HelperError::new(
            "DISCOVERY_TOO_LARGE",
            "The source returned more data than the inventory limit.",
        ));
    }
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    String::from_utf8(bytes.to_vec()).map_err(|_| {
        HelperError::new(
            "DISCOVERY_FAILED",
            "The source inventory was not valid UTF-8.",
        )
    })
}
fn file_identity(file: &File) -> io::Result<Value> {
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: File owns the valid handle throughout this call and info points to
    // a correctly aligned, writable native structure.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(last_error());
    }
    let index = ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64;
    let size = ((info.nFileSizeHigh as u64) << 32) | info.nFileSizeLow as u64;
    let modified = ((info.ftLastWriteTime.dwHighDateTime as u64) << 32)
        | info.ftLastWriteTime.dwLowDateTime as u64;
    Ok(json!([info.dwVolumeSerialNumber, index, size, modified]))
}
pub(super) fn fingerprint(record: &Record, command: &Command) -> Result<Value> {
    let executable = command.argv.first().ok_or_else(|| {
        HelperError::new(
            "MISSING_BINARY",
            "The planned executable identity is missing.",
        )
    })?;
    let vendor = record.public["source"] == "win32"
        && !is_one(&record.private["values"]["WindowsInstaller"]);
    let failure = |_| {
        HelperError::new(
            "MISSING_BINARY",
            "The planned executable cannot be read. Refresh the inventory.",
        )
    };
    let (identity, content_hash) = if vendor {
        // Deny writes/deletes while the binary is being hashed. The next execute
        // revalidation independently opens and fingerprints it again.
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(executable)
            .map_err(failure)?;
        let identity = file_identity(&file).map_err(failure)?;
        const LIMIT: u64 = 512 * 1024 * 1024;
        if identity[2].as_u64().unwrap_or(u64::MAX) > LIMIT {
            return Err(HelperError::new(
                "UNSUPPORTED_COMMAND",
                "This vendor uninstaller is too large for this alpha's identity check.",
            ));
        }
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; 1024 * 1024];
        let mut read_total = 0_u64;
        loop {
            let count = file.read(&mut buffer).map_err(failure)?;
            if count == 0 {
                break;
            }
            read_total += count as u64;
            if read_total > LIMIT {
                return Err(HelperError::new(
                    "UNSUPPORTED_COMMAND",
                    "This vendor uninstaller is too large for this alpha's identity check.",
                ));
            }
            hasher.update(&buffer[..count]);
        }
        if identity != file_identity(&file).map_err(failure)? {
            return Err(HelperError::new(
                "MISSING_BINARY",
                "The planned executable changed while being read. Refresh the inventory.",
            ));
        }
        (identity, Some(format!("{:x}", hasher.finalize())))
    } else {
        // WinGet's app execution alias is a reparse point. Opening its metadata
        // without following the alias preserves a stable identity without running it.
        let file = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(executable)
            .map_err(failure)?;
        (file_identity(&file).map_err(failure)?, None)
    };
    Ok(
        json!({"public":record.public,"private":record.private,"argv":command.argv,"raw":command.raw_commandline,"env":command.env,"file":identity,"sha256":content_hash}),
    )
}
fn launch_error(error: io::Error) -> HelperError {
    if error.raw_os_error() == Some(ERROR_ELEVATION_REQUIRED as i32) {
        HelperError::new("ELEVATION_REQUIRED","Windows requires administrator permission for this command. It was not started; use Windows Settings or the application's own uninstaller.")
    } else {
        HelperError::new(
            "LAUNCH_FAILED",
            format!("The uninstaller could not start or be observed: {error}"),
        )
    }
}
// COM initialization and teardown happen on this one synchronous helper thread.
// The !Send/!Sync marker prevents this apartment guard from crossing threads.
struct ComApartment(std::marker::PhantomData<std::rc::Rc<()>>);
impl ComApartment {
    fn initialize() -> io::Result<Self> {
        // SAFETY: no reserved pointer is supplied, and the matching guard owns
        // the successful initialization count, including the S_FALSE case.
        let result = unsafe {
            CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            )
        };
        if result < 0 {
            return Err(io::Error::other(format!(
                "Windows could not initialize the administrator permission request (HRESULT 0x{:08X}).",
                result as u32
            )));
        }
        Ok(Self(std::marker::PhantomData))
    }
}
impl Drop for ComApartment {
    fn drop(&mut self) {
        // SAFETY: this balances one successful CoInitializeEx on this thread.
        unsafe { CoUninitialize() };
    }
}

fn launch_vendor_direct(executable: &str, raw: &str) -> io::Result<OwnedHandle> {
    let executable = wide(executable);
    let mut command_line = wide(raw);
    let mut startup: STARTUPINFOW = unsafe { std::mem::zeroed() };
    startup.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
    let mut info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: explicit applicationName prevents ambiguous executable resolution;
    // the mutable command buffer preserves the validated original argument tail.
    // FALSE handle inheritance and no STARTF_USESTDHANDLES keep helper JSONL pipes
    // private. CREATE_NEW_CONSOLE gives console vendor prompts their own window.
    let success = unsafe {
        CreateProcessW(
            executable.as_ptr(),
            command_line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            CREATE_NEW_CONSOLE,
            std::ptr::null(),
            std::ptr::null(),
            &startup,
            &mut info,
        )
    };
    if success == 0 {
        // Capture the Windows failure before any handle or COM cleanup. Only
        // ERROR_ELEVATION_REQUIRED is eligible for the policy's one UAC attempt.
        return Err(last_error());
    }
    let process = OwnedHandle(info.hProcess);
    let thread = OwnedHandle(info.hThread);
    drop(thread);
    Ok(process)
}

fn launch_vendor_elevated(executable: &str, parameters: &str) -> io::Result<Option<OwnedHandle>> {
    // Hold the image against writes/deletes while the consent dialog is open.
    // Release it on return, before waiting for exit, so a vendor may remove its
    // own executable. Engine fingerprint revalidation already preceded launch;
    // this lock narrows the additional consent delay, not the earlier open gap.
    let image_guard = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(executable)?;
    let _apartment = ComApartment::initialize()?;
    let verb = wide("runas");
    let executable = wide(executable);
    let parameters = wide(parameters);
    let mut info = SHELLEXECUTEINFOW::default();
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    // This thread has no message loop: NOASYNC makes launch initialization
    // finish before return. NOCLOSEPROCESS requests a handle for the unbounded
    // wait. NO_UI hides routine error dialogs; Windows security prompts remain.
    // NO_CONSOLE, ASYNCOK, INVOKEIDLIST and NOZONECHECKS are deliberately absent.
    info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    info.lpVerb = verb.as_ptr();
    info.lpFile = executable.as_ptr();
    info.lpParameters = parameters.as_ptr();
    info.nShow = SW_SHOWNORMAL;
    // SAFETY: the fixed verb, explicit validated executable and unchanged
    // parameter tail are NUL-terminated buffers alive for the synchronous call.
    // No command interpreter, caller-supplied verb or file-association target is
    // accepted. No helper protocol handles or custom environment are supplied.
    let success = unsafe { ShellExecuteExW(&mut info) };
    let error = if success == 0 {
        Some(last_error())
    } else {
        None
    };
    // Release before COM teardown as well as before the later process wait.
    // CoUninitialize may dispatch pending COM messages during cleanup.
    drop(image_guard);
    let process = if info.hProcess.is_null() {
        None
    } else {
        Some(OwnedHandle(info.hProcess))
    };
    if let Some(error) = error {
        if process.is_some() {
            // The documented success contract was not satisfied, but a handle
            // may mean a process started. Do not report cancellation/no launch,
            // and never retry. The owned handle closes without killing it.
            return Err(io::Error::other(format!(
                "Windows returned an uninstaller process while reporting a launch error ({error}). It may still be running; check Windows before retrying."
            )));
        }
        return Err(error);
    }
    // TRUE does not guarantee a process handle. The policy treats None as an
    // unobserved launch and stops, without re-launching or claiming removal.
    Ok(process)
}

fn wait_for_vendor(process: OwnedHandle) -> io::Result<i32> {
    // SAFETY: the process handle is valid for the entire wait. Removal has no
    // timeout and is never force-killed, including when cancellation is requested.
    if unsafe { WaitForSingleObject(process.0, INFINITE) } != WAIT_OBJECT_0 {
        return Err(last_error());
    }
    let mut code = 0_u32;
    // SAFETY: process is still owned and code is a writable output parameter.
    if unsafe { GetExitCodeProcess(process.0, &mut code) } == 0 {
        return Err(last_error());
    }
    Ok(code as i32)
}

struct NativeVendorLauncher;
impl VendorLauncher for NativeVendorLauncher {
    type Process = OwnedHandle;

    fn launch_direct(&mut self, executable: &str, raw: &str) -> io::Result<Self::Process> {
        launch_vendor_direct(executable, raw)
    }

    fn launch_elevated(
        &mut self,
        executable: &str,
        parameters: &str,
    ) -> io::Result<Option<Self::Process>> {
        launch_vendor_elevated(executable, parameters)
    }

    fn wait(&mut self, process: Self::Process) -> io::Result<i32> {
        wait_for_vendor(process)
    }
}

fn run_raw_vendor(command: &Command, raw: &str) -> Result<(i32, String)> {
    // The portable policy validates the command/parameter boundary and permits
    // one elevation attempt only after CreateProcess reports error740.
    run_vendor(command, raw, &mut NativeVendorLauncher)
}
pub(super) fn run(command: &Command) -> Result<(i32, String)> {
    if let Some(raw) = &command.raw_commandline {
        return run_raw_vendor(command, raw);
    }
    let mut stdout = capture_file()?;
    let mut stderr = capture_file()?;
    let mut process = make_command(&command.argv)?;
    process
        .envs(command.env.iter().map(|(k, v)| (k, v)))
        .stdout(stdout.try_clone().map_err(launch_error)?)
        .stderr(stderr.try_clone().map_err(launch_error)?);
    // Deliberately unbounded wait: stopping a running installer can corrupt an
    // installation. Engine cancellation only takes effect before the next item.
    let status = process.status().map_err(launch_error)?;
    let ansi = regex::Regex::new(r"\x1b\[[0-9;]*[A-Za-z]").expect("Static ANSI expression");
    let mut details = vec![];
    for file in [&mut stderr, &mut stdout] {
        if let Ok(detail) = output_tail(file, 1800) {
            if !detail.is_empty() {
                details.push(ansi.replace_all(&detail, "").into_owned());
            }
        }
    }
    Ok((
        status.code().unwrap_or(-1),
        details.join("\n").chars().take(2400).collect(),
    ))
}

pub(super) enum DirectoryState {
    Present,
    Missing,
    Reparse,
}
pub(super) fn inspect_directory(path: &str) -> io::Result<DirectoryState> {
    let normalized = normalize_path(path);
    let mut current = format!("{}\\", &normalized[..2]);
    for part in normalized[2..].split('\\').filter(|p| !p.is_empty()) {
        current = join_path(&current, part);
        let metadata = match std::fs::symlink_metadata(&current) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(DirectoryState::Missing)
            }
            Err(error) => return Err(error),
        };
        if metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0 {
            return Ok(DirectoryState::Reparse);
        }
        if !metadata.is_dir() {
            return Ok(DirectoryState::Missing);
        }
    }
    Ok(DirectoryState::Present)
}
