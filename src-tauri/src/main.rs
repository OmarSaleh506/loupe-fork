// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `loupe mcp --client <id>`: the bridge an agent starts. It only relays to the running app, without a window.
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("mcp") {
        std::process::exit(loupe_lib::mcp_bridge(&args[2..]));
    }
    loupe_lib::run()
}
