use std::path::PathBuf;

use tokio::signal::unix::{signal, SignalKind};
use ws_agent_host::host::{AgentHost, HostOptions, Stop};

#[cfg(target_env = "musl")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn required(name: &str) -> String {
    match std::env::var(name) {
        Ok(v) if !v.is_empty() => v,
        _ => {
            eprintln!("agent-host: {name} is not set");
            std::process::exit(1);
        }
    }
}

#[tokio::main]
async fn main() {
    let workspace = required("WORKSPACES_WORKSPACE");
    let home = std::env::var("HOME").unwrap_or_else(|_| "/root".into());
    let copilot_home = std::env::var("COPILOT_HOME")
        .map_or_else(|_| PathBuf::from(home).join(".copilot"), PathBuf::from);
    let work_dir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut opts = HostOptions::new(
        required("WORKSPACES_URL"),
        required("WORKSPACES_TOKEN"),
        workspace.clone(),
        copilot_home,
        work_dir,
    );
    opts.agent_cmd = std::env::var("WORKSPACES_AGENT_CMD")
        .ok()
        .filter(|v| !v.is_empty());
    let stop = Stop::default();
    opts.stop = stop.clone();
    for kind in [SignalKind::terminate(), SignalKind::interrupt()] {
        let mut s = signal(kind).expect("signal handler");
        let stop = stop.clone();
        tokio::spawn(async move {
            s.recv().await;
            stop.trigger();
        });
    }
    println!("agent-host: serving {workspace}");
    AgentHost::new(opts).run().await;
}
