//! Uninstallr's native helper. The public interface is a bounded UTF-8 JSONL
//! stream; the renderer never supplies a command, registry key, or cleanup path.
pub mod demo;
pub mod engine;
pub mod lifetime;
pub mod models;
pub mod protocol;
pub mod vendor_launch;
pub mod windows;

pub const VERSION: &str = env!("UNINSTALLR_VERSION");
