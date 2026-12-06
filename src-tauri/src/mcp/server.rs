// The local endpoint agents reach: a Unix socket in Loupe's app data directory (mode 0600, no network), and the
// bridge that agents launch to speak to it. Before any MCP message is read, Loupe checks who is on the other end:
//   1. the peer runs as this user (getpeereid);
//   2. the peer is this very executable (the bundled bridge), by its path on disk;
//   3. it names a client Loupe set up and presents that client's secret, which only the Keychain holds;
//   4. the program that launched the bridge is not a different agent than the one the client was set up for.
// The audit names the client from (3) and the launcher from (4), never from anything the agent says about itself.
use super::{audit, label, now_ms, tools, AgentSession, Mcp};
use crate::error::{DbError, Res};
use crate::{identity, settings};
use rmcp::ServiceExt;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use tokio_util::sync::CancellationToken;

pub fn socket_path(dir: &Path) -> PathBuf {
    dir.join("mcp.sock")
}

/// The Keychain account holding a client's secret.
pub fn secret_account(client_id: &str) -> String {
    format!("mcp-client.{client_id}")
}

#[derive(Serialize, Deserialize)]
struct Hello {
    client: String,
    secret: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Reply {
    #[serde(skip_serializing_if = "Option::is_none")]
    ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

pub async fn listen(m: Mcp, ct: CancellationToken) -> Res<()> {
    let path = m.socket();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| DbError::input(format!("Cannot create {}: {e}", dir.display())))?;
    }
    // A socket left by a Loupe that did not quit cleanly; a live one belongs to another Loupe of this user.
    if UnixStream::connect(&path).await.is_ok() {
        return Err(DbError::input("Another Loupe is already serving agents for this account."));
    }
    let _ = std::fs::remove_file(&path);
    let listener = UnixListener::bind(&path).map_err(|e| DbError::input(format!("Cannot listen on {}: {e}", path.display())))?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).map_err(|e| DbError::input(format!("Cannot restrict {}: {e}", path.display())))?;
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = ct.cancelled() => break,
                a = listener.accept() => match a {
                    Ok((stream, _)) => {
                        let m = m.clone();
                        tokio::spawn(async move { accept(m, stream).await });
                    }
                    Err(e) => {
                        eprintln!("Loupe MCP: accept failed: {e}");
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                },
            }
        }
    });
    Ok(())
}

async fn reply(stream: &mut UnixStream, r: &Reply) {
    let mut line = serde_json::to_vec(r).unwrap_or_default();
    line.push(b'\n');
    let _ = stream.write_all(&line).await;
}

/// One line, byte by byte so nothing after it is consumed: the MCP messages that follow belong to rmcp.
async fn hello_line(stream: &mut UnixStream) -> Option<String> {
    let mut buf = Vec::with_capacity(256);
    let read = async {
        loop {
            let b = stream.read_u8().await.ok()?;
            if b == b'\n' {
                return Some(());
            }
            buf.push(b);
            if buf.len() > 4096 {
                return None;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), read).await.ok()??;
    String::from_utf8(buf).ok()
}

async fn accept(m: Mcp, mut stream: UnixStream) {
    let Ok(cred) = stream.peer_cred() else { return };
    // SAFETY: getuid has no preconditions.
    if cred.uid() != unsafe { libc::getuid() } {
        return;
    }
    let pid = cred.pid().unwrap_or(0);
    let Some(line) = hello_line(&mut stream).await else { return };
    let Ok(hello) = serde_json::from_str::<Hello>(&line) else { return };
    let client = m.policy().clients.into_iter().find(|c| c.id == hello.client);
    let kind = client.as_ref().map(|c| c.kind.clone()).unwrap_or_default();
    let (launcher_kind, launcher) = launcher(pid);
    // Until the peer and the secret check out, the client is only what the caller claims.
    let mut verified = false;
    let verdict: Result<(), String> = (|| {
        if !same_executable(pid) {
            return Err("Only Loupe's own bridge may connect.".into());
        }
        let Some(c) = &client else {
            return Err("This client is not set up in Loupe, or was revoked. Set it up again in Loupe → Settings → AI Access.".into());
        };
        if !secret_matches(&m, &c.id, &hello.secret) {
            return Err("This client's authorization does not match. Set it up again in Loupe → Settings → AI Access.".into());
        }
        verified = true;
        if let Some(k) = launcher_kind.filter(|k| *k != c.kind) {
            return Err(format!("This Loupe client is set up for {}, but {} started it. Set up {} in Loupe → Settings → AI Access.", label(&c.kind), label(k), label(k)));
        }
        Ok(())
    })();
    if let Err(message) = verdict {
        reply(&mut stream, &Reply { error: Some(message.clone()), ..Default::default() }).await;
        let peer = exe_of(pid).and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).unwrap_or_default();
        let client_name = if verified { label(&kind).to_string() } else { format!("Unverified ({peer})") };
        m.record(audit::Entry { at: now_ms(), client_id: hello.client, client_name, session_id: String::new(), tool: "connect".into(), operation: "connect".into(), status: "blocked", message: Some(message), ..Default::default() }).await;
        return;
    }
    reply(&mut stream, &Reply { ok: Some(true), ..Default::default() }).await;
    let ct = CancellationToken::new();
    let sid = uuid::Uuid::new_v4().to_string();
    m.sessions.lock().unwrap().insert(sid.clone(), AgentSession { id: sid.clone(), client_id: hello.client.clone(), kind: kind.clone(), launcher, pid, started: now_ms(), ct: ct.clone() });
    m.changed();
    let agent = tools::Agent { m: m.clone(), session_id: sid.clone(), client_id: hello.client, kind };
    let (r, w) = stream.into_split();
    if let Ok(running) = agent.serve_with_ct((r, w), ct).await {
        let _ = running.waiting().await;
    }
    m.end_session(&sid).await;
}

fn same_executable(pid: i32) -> bool {
    let mine = std::env::current_exe().and_then(std::fs::canonicalize).ok();
    let theirs = exe_of(pid).and_then(|p| std::fs::canonicalize(p).ok());
    mine.is_some() && mine == theirs
}

fn secret_matches(m: &Mcp, client_id: &str, given: &str) -> bool {
    let known = m.secrets.lock().unwrap().get(client_id).cloned();
    let known = match known {
        Some(s) => Some(s),
        None => settings::read_password(&secret_account(client_id)).ok().flatten().inspect(|s| {
            m.secrets.lock().unwrap().insert(client_id.to_string(), s.clone());
        }),
    };
    // Compared in constant time: the comparison never stops at the first difference.
    known.is_some_and(|k| k.len() == given.len() && k.bytes().zip(given.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0)
}

/// The executable of a process.
fn exe_of(pid: i32) -> Option<PathBuf> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: buf is writable for its whole length, which is what is passed.
    let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    (n > 0).then(|| PathBuf::from(String::from_utf8_lossy(&buf[..n as usize]).into_owned()))
}

fn parent_of(pid: i32) -> Option<i32> {
    // SAFETY: proc_bsdinfo is plain data; proc_pidinfo writes at most `size` bytes into it.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let n = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), size) };
    (n == size && info.pbi_ppid > 1).then_some(info.pbi_ppid as i32)
}

/// Which known agent started the bridge (searching a few processes up, past shells and wrappers), and the name of
/// the bridge's parent process as the system reports it.
fn launcher(bridge_pid: i32) -> (Option<&'static str>, String) {
    let mut pid = parent_of(bridge_pid);
    let name = |p: i32| exe_of(p).and_then(|e| e.file_name().map(|n| n.to_string_lossy().into_owned())).unwrap_or_default();
    let direct = pid.map(name).unwrap_or_default();
    for _ in 0..4 {
        let Some(p) = pid else { break };
        let kind = match name(p).as_str() {
            "claude" => Some("claude-code"),
            "opencode" => Some("opencode"),
            "omp" => Some("omp"),
            _ => None,
        };
        if kind.is_some() {
            return (kind, direct);
        }
        pid = parent_of(p);
    }
    (None, direct)
}

/* The bridge ---------------------------------------------------------------------------------------------------- */

/// `loupe mcp --client <id>`: connect to the running Loupe, prove the client with its Keychain secret, then copy
/// stdin to the socket and the socket to stdout until either side ends. Returns the process exit code.
pub fn bridge(args: &[String]) -> i32 {
    let fail = |m: &str| {
        eprintln!("Loupe MCP: {m}");
        1
    };
    let Some(client) = args.windows(2).find(|w| w[0] == "--client").map(|w| w[1].clone()) else {
        return fail("usage: loupe mcp --client <id> (Loupe → Settings → AI Access writes this for you)");
    };
    let Some(home) = std::env::var_os("HOME") else { return fail("HOME is not set.") };
    let home = PathBuf::from(home);
    let path = socket_path(&home.join("Library/Application Support").join(identity::ID));
    let secret = match settings::read_password(&secret_account(&client)) {
        Ok(Some(s)) => s,
        Ok(None) if identity::unfinished(&home) => return fail("Loupe has been updated and has not finished moving your settings yet. Open Loupe (quit the earlier version if it is still open), then try again."),
        Ok(None) => return fail("this client is not set up in Loupe, or was revoked. Set it up in Loupe → Settings → AI Access."),
        Err(e) => return fail(&e.message),
    };
    let Ok(mut sock) = std::os::unix::net::UnixStream::connect(&path) else {
        return fail("Loupe is not running, or AI Access is off. Open Loupe and turn on AI Access in Settings.");
    };
    let mut hello = serde_json::to_vec(&Hello { client, secret }).unwrap_or_default();
    hello.push(b'\n');
    if sock.write_all(&hello).is_err() {
        return fail("Loupe closed the connection.");
    }
    let mut line = String::new();
    let Ok(read) = sock.try_clone() else { return fail("cannot use the connection to Loupe.") };
    let mut reader = std::io::BufReader::new(read);
    if reader.read_line(&mut line).is_err() || line.is_empty() {
        return fail("Loupe closed the connection.");
    }
    match serde_json::from_str::<Reply>(&line) {
        Ok(Reply { ok: Some(true), .. }) => {}
        Ok(Reply { error: Some(e), .. }) => return fail(&e),
        _ => return fail("Loupe answered something unexpected."),
    }
    // stdin → Loupe on a thread; Loupe → stdout here. Whichever side ends first ends the bridge.
    let Ok(mut up) = sock.try_clone() else { return fail("cannot use the connection to Loupe.") };
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut up);
        let _ = up.shutdown(std::net::Shutdown::Write);
    });
    let mut out = std::io::stdout().lock();
    let mut buf = [0u8; 64 * 1024];
    // What BufReader already holds comes first.
    let held = reader.buffer().to_vec();
    if !held.is_empty() && (out.write_all(&held).is_err() || out.flush().is_err()) {
        return 0;
    }
    let mut down = reader.into_inner();
    loop {
        match down.read(&mut buf) {
            Ok(0) | Err(_) => return 0,
            Ok(n) => {
                if out.write_all(&buf[..n]).is_err() || out.flush().is_err() {
                    return 0;
                }
            }
        }
    }
}
