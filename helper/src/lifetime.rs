//! Keep every helper visible to the installer until its last handle closes.
#[cfg(windows)]
use crate::models::HelperError;
use crate::models::Result;

pub const MUTEX_NAME: &str = "Local\\Uninstallr.DesktopRunning";

/// This is an existence marker, not an exclusive lock. Multiple helpers can
/// open it; nobody owns the mutex, so ReleaseMutex must never be called.
pub struct HelperLifetime {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

impl HelperLifetime {
    pub fn acquire() -> Result<Self> {
        #[cfg(windows)]
        {
            use windows_sys::Win32::{Foundation::GetLastError, System::Threading::CreateMutexW};
            let name: Vec<u16> = MUTEX_NAME
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            // SAFETY: name is a valid terminated UTF-16 buffer. No security
            // descriptor is supplied and initial ownership is explicitly false.
            let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
            if handle.is_null() {
                let code = unsafe { GetLastError() };
                return Err(HelperError::new("LIFETIME_MUTEX_FAILED", format!(
                    "The helper could not create its Windows installer activity marker (Windows error {code}). Close Uninstallr and start it again.")));
            }
            Ok(Self { handle })
        }
        #[cfg(not(windows))]
        {
            Ok(Self {})
        }
    }
}

#[cfg(windows)]
impl Drop for HelperLifetime {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            // SAFETY: this unique owner closes the successfully acquired handle
            // exactly once. It is not used after this point.
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.handle);
            }
            self.handle = std::ptr::null_mut();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn marker_contract_matches_installer() {
        assert_eq!(MUTEX_NAME, "Local\\Uninstallr.DesktopRunning");
    }
    #[cfg(not(windows))]
    #[test]
    fn non_windows_lifetime_is_a_noop() {
        let first = HelperLifetime::acquire().unwrap();
        let second = HelperLifetime::acquire().unwrap();
        drop(first);
        drop(second);
    }
    #[cfg(windows)]
    #[test]
    fn multiple_windows_helpers_can_hold_the_same_marker() {
        let first = HelperLifetime::acquire().unwrap();
        let second = HelperLifetime::acquire().unwrap();
        assert!(!first.handle.is_null());
        assert!(!second.handle.is_null());
        drop(first);
        drop(second);
    }
}
