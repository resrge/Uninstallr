//! Vendor-launch policy shared by the native Windows adapter and portable tests.
//! A reviewed EXE is tried normally first. Only Windows error 740 permits one
//! runas request; no failed or unobserved running process is ever launched again.
use crate::models::{Command, HelperError, Result};
use crate::windows::literal_executable_and_tail;
use std::io;

const ELEVATION_REQUIRED: i32 = 740;
const CANCELLED: i32 = 1223;
const MAX_COMMAND_UNITS: usize = 32767; // Includes the terminating UTF-16 NUL.

/// Platform operations are deliberately limited to the already validated EXE.
/// Implementations own process handles and must wait without killing a process.
pub trait VendorLauncher {
    type Process;
    fn launch_direct(&mut self, executable: &str, raw: &str) -> io::Result<Self::Process>;
    fn launch_elevated(
        &mut self,
        executable: &str,
        tail: &str,
    ) -> io::Result<Option<Self::Process>>;
    fn wait(&mut self, process: Self::Process) -> io::Result<i32>;
}

pub fn run_vendor<L: VendorLauncher>(
    command: &Command,
    raw: &str,
    launcher: &mut L,
) -> Result<(i32, String)> {
    if command.argv.len() != 1
        || !command.env.is_empty()
        || command.raw_commandline.as_deref() != Some(raw)
        || raw.chars().any(|c| c.is_control() && c != '\t')
        || raw.encode_utf16().count() >= MAX_COMMAND_UNITS
    {
        return Err(HelperError::new(
            "UNSUPPORTED_COMMAND",
            "The vendor executable or reviewed command line is invalid.",
        ));
    }
    let (executable, tail) = literal_executable_and_tail(raw)?;
    if executable != command.argv[0] {
        return Err(HelperError::new(
            "UNSUPPORTED_COMMAND",
            "The reviewed command does not match the selected executable.",
        ));
    }
    let process = match launcher.launch_direct(&executable, raw) {
        Ok(process) => process,
        Err(error) if error.raw_os_error() == Some(ELEVATION_REQUIRED) => {
            // Shell execution adds an executable/argument separator. Allow for
            // quotes around lpFile, that separator, the untouched parameter tail,
            // and the NUL. Never trim or truncate parameters to make them fit.
            let elevated_units =
                executable.encode_utf16().count() + 2 + 1 + tail.encode_utf16().count() + 1;
            if elevated_units > MAX_COMMAND_UNITS {
                return Err(HelperError::new(
                    "UNSUPPORTED_COMMAND",
                    "The reviewed command is too long for an elevated Windows launch. No arguments were changed or truncated.",
                ));
            }
            match launcher.launch_elevated(&executable, &tail) {
                Ok(Some(process)) => process,
                Ok(None) => {
                    return Err(HelperError::new(
                        "UNINSTALL_UNOBSERVED",
                        "Windows accepted the elevated uninstaller request but did not return a process handle. The uninstaller may still be open. The batch stopped; check its window before reviewing another attempt.",
                    ));
                }
                Err(error) if error.raw_os_error() == Some(CANCELLED) => {
                    return Ok((
                        CANCELLED,
                        "The Windows administrator permission request was declined or cancelled. The vendor uninstaller was not started.".to_owned(),
                    ));
                }
                Err(error) => {
                    return Err(HelperError::new(
                        "LAUNCH_FAILED",
                        format!("Windows could not complete the elevated uninstaller launch: {error}. The request was not retried."),
                    ));
                }
            }
        }
        Err(error) => {
            return Err(HelperError::new(
                "LAUNCH_FAILED",
                format!("The vendor uninstaller could not start: {error}"),
            ));
        }
    };
    let code = launcher.wait(process).map_err(|error| {
        HelperError::new(
            "OBSERVATION_FAILED",
            format!("The uninstaller started, but its completion could not be observed: {error}. It may still be running. Check its window before reviewing another attempt."),
        )
    })?;
    Ok((
        code,
        "Vendor messages are shown in its own window.".to_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeLauncher {
        direct: Option<io::Result<&'static str>>,
        elevated: Option<io::Result<Option<&'static str>>>,
        exit: Option<io::Result<i32>>,
        calls: Vec<String>,
        elevated_command: Option<(String, String)>,
    }

    impl FakeLauncher {
        fn uac(exit: i32) -> Self {
            Self {
                direct: Some(Err(io::Error::from_raw_os_error(ELEVATION_REQUIRED))),
                elevated: Some(Ok(Some("elevated"))),
                exit: Some(Ok(exit)),
                calls: vec![],
                elevated_command: None,
            }
        }
    }

    impl VendorLauncher for FakeLauncher {
        type Process = &'static str;
        fn launch_direct(&mut self, _exe: &str, _raw: &str) -> io::Result<Self::Process> {
            self.calls.push("direct".into());
            self.direct
                .take()
                .expect("Direct launch was called more than once")
        }
        fn launch_elevated(&mut self, exe: &str, tail: &str) -> io::Result<Option<Self::Process>> {
            self.calls.push("runas".into());
            self.elevated_command = Some((exe.into(), tail.into()));
            self.elevated.take().expect("UAC was called more than once")
        }
        fn wait(&mut self, process: Self::Process) -> io::Result<i32> {
            self.calls.push(format!("wait:{process}"));
            self.exit.take().expect("Wait was called more than once")
        }
    }

    fn command(exe: &str, tail: &str) -> Command {
        let raw = format!("\"{exe}\"{tail}");
        Command {
            argv: vec![exe.into()],
            preview: raw.clone(),
            requires_elevation: true,
            warnings: vec![],
            env: vec![],
            raw_commandline: Some(raw),
        }
    }
    fn run(command: &Command, launcher: &mut FakeLauncher) -> Result<(i32, String)> {
        run_vendor(
            command,
            command.raw_commandline.as_deref().unwrap(),
            launcher,
        )
    }

    #[test]
    fn successful_direct_launch_does_not_request_uac_even_for_machine_scope() {
        let mut launcher = FakeLauncher::uac(0);
        launcher.direct = Some(Ok("ordinary"));
        assert_eq!(
            run(&command(r"C:\Apps\uninstall.exe", " /S"), &mut launcher)
                .unwrap()
                .0,
            0
        );
        assert_eq!(launcher.calls, ["direct", "wait:ordinary"]);
    }

    #[test]
    fn only_error_740_requests_uac_and_only_once() {
        let command = command(r"C:\Program Files\Canon\uninstall.exe", " /uninstall");
        for code in [2, 5, 193, 32] {
            let mut launcher = FakeLauncher::uac(0);
            launcher.direct = Some(Err(io::Error::from_raw_os_error(code)));
            assert_eq!(
                run(&command, &mut launcher).unwrap_err().code,
                "LAUNCH_FAILED"
            );
            assert_eq!(launcher.calls, ["direct"]);
        }
        let mut launcher = FakeLauncher::uac(0);
        let mut command = command;
        // A per-user registry entry can also reference an administrator-only
        // vendor EXE. The actual Windows error controls fallback, not scope.
        command.requires_elevation = false;
        assert_eq!(run(&command, &mut launcher).unwrap().0, 0);
        assert_eq!(launcher.calls, ["direct", "runas", "wait:elevated"]);
    }

    #[test]
    fn uac_decline_returns_native_cancellation_without_wait_or_retry() {
        let mut launcher = FakeLauncher::uac(0);
        launcher.elevated = Some(Err(io::Error::from_raw_os_error(CANCELLED)));
        let (code, details) = run(&command(r"C:\Apps\uninstall.exe", ""), &mut launcher).unwrap();
        assert_eq!(code, CANCELLED);
        assert!(details.contains("administrator permission"));
        assert!(details.contains("not started"));
        assert_eq!(launcher.calls, ["direct", "runas"]);
    }

    #[test]
    fn rejected_elevation_is_not_retried_or_reported_as_cancellation() {
        for code in [2, 5, 740] {
            let mut launcher = FakeLauncher::uac(0);
            launcher.elevated = Some(Err(io::Error::from_raw_os_error(code)));
            assert_eq!(
                run(&command(r"C:\Apps\uninstall.exe", ""), &mut launcher)
                    .unwrap_err()
                    .code,
                "LAUNCH_FAILED"
            );
            assert_eq!(launcher.calls, ["direct", "runas"]);
        }
    }

    #[test]
    fn missing_process_handle_never_becomes_success_or_a_second_launch() {
        let mut launcher = FakeLauncher::uac(0);
        launcher.elevated = Some(Ok(None));
        let error = run(&command(r"C:\Apps\uninstall.exe", ""), &mut launcher).unwrap_err();
        assert_eq!(error.code, "UNINSTALL_UNOBSERVED");
        assert!(error.message.contains("may still be open"));
        assert_eq!(launcher.calls, ["direct", "runas"]);
    }

    #[test]
    fn observation_errors_never_relaunch_or_claim_removal() {
        for direct in [true, false] {
            let mut launcher = FakeLauncher::uac(0);
            if direct {
                launcher.direct = Some(Ok("ordinary"));
            }
            launcher.exit = Some(Err(io::Error::from_raw_os_error(ELEVATION_REQUIRED)));
            assert_eq!(
                run(&command(r"C:\Apps\uninstall.exe", ""), &mut launcher)
                    .unwrap_err()
                    .code,
                "OBSERVATION_FAILED"
            );
            assert_eq!(launcher.calls.len(), if direct { 2 } else { 3 });
        }
    }

    #[test]
    fn elevated_exit_codes_are_preserved_for_engine_verification_and_reboot_rules() {
        for code in [0, 1602, 1223, 3010, 1641, 7] {
            let mut launcher = FakeLauncher::uac(code);
            assert_eq!(
                run(&command(r"C:\Apps\uninstall.exe", ""), &mut launcher)
                    .unwrap()
                    .0,
                code
            );
            assert_eq!(launcher.calls, ["direct", "runas", "wait:elevated"]);
        }
    }

    #[test]
    fn elevated_parameters_preserve_quotes_spacing_unicode_and_literal_variables() {
        let exe = r"C:\Program Files\製品🦀\uninstall.exe";
        for tail in [
            "",
            "\t /S  ",
            r#" /S _?=C:\Program Files\製品 --flag="a b" & literal"#,
            r#" /D="C:\A B\\" %SystemRoot% $HOME ${TEMP}"#,
        ] {
            let mut launcher = FakeLauncher::uac(0);
            run(&command(exe, tail), &mut launcher).unwrap();
            assert_eq!(launcher.elevated_command, Some((exe.into(), tail.into())));
        }
    }

    #[test]
    fn invalid_commands_are_rejected_before_any_launch() {
        let base = command(r"C:\Apps\uninstall.exe", " /S");
        let mut cases = vec![];
        let mut mismatch = base.clone();
        mismatch.argv[0] = r"C:\Apps\other.exe".into();
        cases.push(mismatch);
        let mut env = base.clone();
        env.env.push(("EXTRA".into(), "value".into()));
        cases.push(env);
        let mut argv = base.clone();
        argv.argv.push("unexpected".into());
        cases.push(argv);
        for raw in [
            r#""C:\Windows\System32\cmd.exe" /c uninstall"#,
            "\"C:\\Apps\\uninstall.exe\" /S\nextra",
            "\"C:\\Apps\\uninstall.exe\" /S\0extra",
            "\"C:\\Apps\\uninstall.exe\" /S\u{7f}",
        ] {
            let mut bad = base.clone();
            bad.raw_commandline = Some(raw.into());
            cases.push(bad);
        }
        let mut too_long = base.clone();
        too_long.raw_commandline = Some(format!(
            "\"C:\\Apps\\uninstall.exe\" {}",
            "🦀".repeat(17000)
        ));
        cases.push(too_long);
        for command in cases {
            let mut launcher = FakeLauncher::uac(0);
            assert!(run(&command, &mut launcher).is_err());
            assert!(launcher.calls.is_empty());
        }
        let mut launcher = FakeLauncher::uac(0);
        assert!(run_vendor(&base, r"C:\Other\uninstall.exe", &mut launcher).is_err());
        assert!(launcher.calls.is_empty());
    }

    #[test]
    fn elevated_length_accounts_for_shell_separator_without_truncation() {
        let exe = r"C:\Apps\uninstall.exe";
        let mut launcher = FakeLauncher::uac(0);
        let tail = format!(" {}", "x".repeat(MAX_COMMAND_UNITS - exe.len() - 5));
        let exact = command(exe, &tail);
        run(&exact, &mut launcher).unwrap();
        assert_eq!(launcher.elevated_command, Some((exe.into(), tail.clone())));
        let mut launcher = FakeLauncher::uac(0);
        let over = command(exe, &(tail + "x"));
        assert_eq!(
            run(&over, &mut launcher).unwrap_err().code,
            "UNSUPPORTED_COMMAND"
        );
        assert_eq!(launcher.calls, ["direct"]);
    }
}
