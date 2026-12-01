//! Native executable entry point. Stdout is reserved for protocol responses.
use std::{
    io::{self, BufReader, BufWriter},
    process::ExitCode,
};
use uninstallr_helper::{
    demo::DemoBackend,
    engine::Engine,
    lifetime::HelperLifetime,
    models::{Backend, HelperError, Result},
    protocol, VERSION,
};

fn main() -> ExitCode {
    match run() {
        Ok(code) => ExitCode::from(code as u8),
        Err(error) => {
            eprintln!("{}: {}", error.code, error.message);
            ExitCode::from(2)
        }
    }
}

fn run() -> Result<i32> {
    let mut demo = false;
    for arg in std::env::args_os().skip(1) {
        match arg.to_str() {
            Some("--demo") => demo = true,
            Some("--version") => {
                println!("{VERSION}");
                return Ok(0);
            }
            Some("--help" | "-h") => {
                println!("Uninstallr local JSONL helper\n\nUsage: uninstallr-helper [--demo] [--version]\n\n  --demo     Use sample data; never inspect or modify the host.\n  --version  Print the compiled application version.\n  --help     Show this help.");
                return Ok(0);
            }
            _ => {
                return Err(HelperError::new(
                    "INVALID_ARGUMENT",
                    "Unknown helper argument. Use --help for supported options.",
                ))
            }
        }
    }
    // The guard remains alive until all serving work finishes, including errors.
    // Windows demo sessions hold the same installer activity marker as live ones.
    let _lifetime = HelperLifetime::acquire()?;
    let backend = make_backend(demo)?;
    let mut engine = Engine::new(backend);
    let stdin = io::stdin();
    let stdout = io::stdout();
    protocol::serve(
        BufReader::new(stdin.lock()),
        BufWriter::new(stdout.lock()),
        &mut engine,
    )
    .map_err(|error| {
        HelperError::new(
            "PROTOCOL_IO",
            format!("The local helper connection closed: {error}"),
        )
    })
}

fn make_backend(demo: bool) -> Result<Box<dyn Backend>> {
    if demo {
        return Ok(Box::new(DemoBackend::new()));
    }
    #[cfg(windows)]
    {
        Ok(Box::new(uninstallr_helper::windows::WindowsBackend::new()?))
    }
    #[cfg(not(windows))]
    {
        Err(HelperError::new("UNSUPPORTED_PLATFORM", "Live application discovery and uninstall are available only on Windows. Use --demo to preview sample data on this platform."))
    }
}
