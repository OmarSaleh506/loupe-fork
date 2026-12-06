//! Development builds never touch the installed Loupe's data. A debug build runs only inside a sandbox the developer
//! names explicitly, and checks it at startup (app and MCP bridge) and again at the two boundaries that matter:
//! the app-data directory (settings::*, history, MCP, dashboards all live under it) and every Keychain call.
//!
//! - `LOUPE_DEV_HOME`: an existing directory that is neither the user's real home, nor inside its `~/Library`, nor
//!   an ancestor of it. `HOME` and `CFFIXED_USER_HOME` must both be exactly this directory, so Tauri's app-data path,
//!   WebKit storage, user defaults and agent config files all resolve inside it.
//! - `LOUPE_DEV_KEYCHAIN`: an existing keychain file inside `LOUPE_DEV_HOME` (not a `login` keychain). Credentials are
//!   read and written in that file only, by path, never through the user's keychain search list.
//!
//! Anything missing or wrong: the build refuses to start. There is no fallback. `dev/sandbox.sh` sets this up.
//! Release builds skip all of it. Unit tests keep credentials in memory and never reach a Keychain.

use std::path::PathBuf;
#[cfg(debug_assertions)]
use std::path::Path;

#[cfg(all(debug_assertions, not(test)))]
pub struct Sandbox {
    pub root: PathBuf,
    pub keychain: PathBuf,
}

/// The user's real home directory, from the account database: `HOME` is exactly what a sandbox overrides.
#[cfg(all(debug_assertions, not(test)))]
fn real_home() -> Result<PathBuf, String> {
    // SAFETY: getpwuid returns a pointer into static storage, read once here before any other thread asks.
    unsafe {
        let pw = libc::getpwuid(libc::getuid());
        if pw.is_null() || (*pw).pw_dir.is_null() {
            return Err("cannot read the account's home directory".into());
        }
        let dir = std::ffi::CStr::from_ptr((*pw).pw_dir).to_string_lossy().into_owned();
        PathBuf::from(dir).canonicalize().map_err(|e| format!("cannot resolve the account's home directory: {e}"))
    }
}

#[cfg(all(debug_assertions, not(test)))]
fn var_path(name: &str) -> Result<PathBuf, String> {
    let v = std::env::var_os(name).filter(|v| !v.is_empty()).ok_or_else(|| format!("{name} is not set"))?;
    let p = PathBuf::from(&v);
    if !p.is_absolute() {
        return Err(format!("{name} must be an absolute path"));
    }
    p.canonicalize().map_err(|e| format!("{name} ({}) does not exist: {e}", p.display()))
}

/// The checks, given the real home (separate so they can be tested without touching the environment of the process).
#[cfg(debug_assertions)]
pub fn verify(home: &Path, root: &Path, home_env: &Path, cf_env: &Path, keychain: &Path) -> Result<(), String> {
    if root == home || home.starts_with(root) {
        return Err(format!("LOUPE_DEV_HOME ({}) is the real home directory or contains it", root.display()));
    }
    if root.starts_with(home.join("Library")) {
        return Err(format!("LOUPE_DEV_HOME ({}) is inside the real ~/Library", root.display()));
    }
    if !root.is_dir() {
        return Err(format!("LOUPE_DEV_HOME ({}) is not a directory", root.display()));
    }
    if home_env != root || cf_env != root {
        return Err(format!("HOME ({}) and CFFIXED_USER_HOME ({}) must both be LOUPE_DEV_HOME ({})", home_env.display(), cf_env.display(), root.display()));
    }
    let name = keychain.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !keychain.starts_with(root) || name.starts_with("login") || !keychain.is_file() {
        return Err(format!("LOUPE_DEV_KEYCHAIN ({}) must be an existing keychain file inside LOUPE_DEV_HOME, not a login keychain", keychain.display()));
    }
    // A keychain file starts with "kych"; opening one by path validates nothing, so an empty or stray file would pass.
    let mut magic = [0u8; 4];
    let read = std::fs::File::open(keychain).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut magic));
    if read.is_err() || &magic != b"kych" {
        return Err(format!("LOUPE_DEV_KEYCHAIN ({}) is not a keychain file", keychain.display()));
    }
    Ok(())
}

#[cfg(all(debug_assertions, not(test)))]
fn check() -> Result<Sandbox, String> {
    let home = real_home()?;
    let root = var_path("LOUPE_DEV_HOME")?;
    let keychain = var_path("LOUPE_DEV_KEYCHAIN")?;
    verify(&home, &root, &var_path("HOME")?, &var_path("CFFIXED_USER_HOME")?, &keychain)?;
    // The keychain must open as one, by path (opening never creates it).
    security_framework::os::macos::keychain::SecKeychain::open(&keychain).map_err(|e| format!("LOUPE_DEV_KEYCHAIN cannot be opened: {e}"))?;
    Ok(Sandbox { root, keychain })
}

/// The sandbox this debug build runs in. Checked once; every later call gets the same answer.
#[cfg(all(debug_assertions, not(test)))]
pub fn sandbox() -> Result<&'static Sandbox, String> {
    static S: std::sync::LazyLock<Result<Sandbox, String>> = std::sync::LazyLock::new(check);
    S.as_ref().map_err(|e| format!("Development build refused: {e}. Run it through dev/sandbox.sh."))
}

/// At startup, before anything opens a window, a file or the Keychain: a debug build outside a sandbox exits.
pub fn enforce() {
    #[cfg(all(debug_assertions, not(test)))]
    if let Err(e) = sandbox() {
        eprintln!("{e}");
        std::process::exit(78);
    }
}

/// The app-data directory Tauri resolved, accepted only inside the sandbox in a debug build.
pub fn data_dir(dir: PathBuf) -> Result<PathBuf, String> {
    #[cfg(all(debug_assertions, not(test)))]
    {
        let s = sandbox()?;
        let resolved = dir.canonicalize().unwrap_or_else(|_| dir.clone());
        if !resolved.starts_with(&s.root) && !dir.starts_with(&s.root) {
            return Err(format!("Development build refused: app data at {} is outside LOUPE_DEV_HOME", dir.display()));
        }
    }
    Ok(dir)
}

// `verify` exists only in debug builds (release builds have no sandbox to check), and so do its tests.
#[cfg(all(test, debug_assertions))]
mod tests {
    use super::verify;
    use std::path::Path;

    #[test]
    fn refuses_anything_but_a_separate_sandbox() {
        let dir = std::env::temp_dir().join(format!("loupe-guard-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.canonicalize().unwrap();
        let kc = root.join("sandbox.keychain-db");
        std::fs::write(&kc, b"kych\0\x01\0\0").unwrap();
        let home = Path::new("/Users/someone");
        assert!(verify(home, &root, &root, &root, &kc).is_ok());
        // The real home, an ancestor of it, or its Library.
        assert!(verify(home, home, home, home, &home.join("x.keychain-db")).is_err());
        assert!(verify(home, Path::new("/Users"), Path::new("/Users"), Path::new("/Users"), &kc).is_err());
        assert!(verify(home, &home.join("Library/Loupe"), &home.join("Library/Loupe"), &home.join("Library/Loupe"), &kc).is_err());
        // HOME or CFFIXED_USER_HOME left pointing elsewhere.
        assert!(verify(home, &root, home, &root, &kc).is_err());
        assert!(verify(home, &root, &root, home, &kc).is_err());
        // A keychain outside the sandbox, a login keychain, or none.
        assert!(verify(home, &root, &root, &root, &home.join("Library/Keychains/login.keychain-db")).is_err());
        let login = root.join("login.keychain-db");
        std::fs::write(&login, b"kych\0\x01\0\0").unwrap();
        assert!(verify(home, &root, &root, &root, &login).is_err());
        assert!(verify(home, &root, &root, &root, &root.join("missing.keychain-db")).is_err());
        // A file that is not a keychain.
        let stray = root.join("stray.keychain-db");
        std::fs::write(&stray, b"").unwrap();
        assert!(verify(home, &root, &root, &root, &stray).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
