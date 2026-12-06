// The person at the Mac proves they are there before agents may change data: macOS shows its own sheet (Touch ID, a
// paired watch, or the account password) with `reason`. Nothing stored on disk or in the Keychain can stand in for
// this answer. It does not stop code that can synthesize the user's own input (for example with Accessibility access).
use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSError, NSString};
use objc2_local_authentication::{LAContext, LAPolicy};

/// Blocks until the user answers. Err is why it was not allowed (cancelled, failed, unavailable).
pub fn confirm(reason: &str) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    let reply = RcBlock::new(move |ok: Bool, err: *mut NSError| {
        // SAFETY: LocalAuthentication passes either null or a valid NSError for the duration of the call.
        let why = (!ok.as_bool()).then(|| unsafe { err.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| "Authentication failed.".into()));
        let _ = tx.send(why);
    });
    // SAFETY: a fresh context; the reply block is 'static and only sends on a channel.
    unsafe { LAContext::new().evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthentication, &NSString::from_str(reason), &reply) };
    match rx.recv() {
        Ok(None) => Ok(()),
        Ok(Some(why)) => Err(why),
        Err(_) => Err("Authentication did not finish.".into()),
    }
}
