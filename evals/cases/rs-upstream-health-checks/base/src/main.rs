mod config;
mod proxy;

use std::net::TcpListener;
use std::process;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;

use config::Config;

fn main() {
    let config = Arc::new(Config::from_env().unwrap_or_else(|message| {
        eprintln!("configuration error: {message}");
        process::exit(2);
    }));
    let listener = TcpListener::bind(config.listen).unwrap_or_else(|error| {
        eprintln!("cannot listen on {}: {error}", config.listen);
        process::exit(1);
    });
    let next = AtomicUsize::new(0);

    for client in listener.incoming() {
        let Ok(client) = client else { continue };
        let upstream = config.upstreams[next.fetch_add(1, Ordering::Relaxed) % config.upstreams.len()];
        let config = Arc::clone(&config);
        thread::spawn(move || {
            if let Err(error) = proxy::relay(client, upstream, &config) {
                eprintln!("{upstream}: {error}");
            }
        });
    }
}
