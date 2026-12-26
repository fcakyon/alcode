//! `node.exe` for the Windows AgentCore package, which brings no Node. It answers only the browser
//! helper call of `antigravityAuthSupport.ts`, and that call expects `\n` endings and no stdout.
use std::io::Write;

fn main() {
    let args = std::env::args().collect::<Vec<_>>();
    if !(args.len() >= 5
        && args[1] == "-e"
        && args[2].contains("__T3_ANTIGRAVITY_AUTH_URL__")
        && args[3] == "--")
    {
        std::process::exit(127);
    }
    // The URL goes out as `JSON.stringify` writes it.
    let mut line = String::from("__T3_ANTIGRAVITY_AUTH_URL__\"");
    for character in args[4].chars() {
        match character {
            '"' => line.push_str("\\\""),
            '\\' => line.push_str("\\\\"),
            '\u{0008}' => line.push_str("\\b"),
            '\u{000c}' => line.push_str("\\f"),
            '\n' => line.push_str("\\n"),
            '\r' => line.push_str("\\r"),
            '\t' => line.push_str("\\t"),
            control if control < ' ' => line.push_str(&format!("\\u{:04x}", control as u32)),
            other => line.push(other),
        }
    }
    line.push_str("\"\n");
    // A cancelled sign-in closes the pipe, and failing here would let a real browser open.
    let _ = std::io::stderr().write_all(line.as_bytes());
}
