mod config;
mod health;
mod proxy;

use std::net::TcpListener;
use std::process;
use std::sync::Arc;
use std::thread;

use config::Config;
use health::Upstreams;

fn main() {
    let config = Arc::new(Config::from_env().unwrap_or_else(|message| {
        eprintln!("configuration error: {message}");
        process::exit(2);
    }));
    let listener = TcpListener::bind(config.listen).unwrap_or_else(|error| {
        eprintln!("cannot listen on {}: {error}", config.listen);
        process::exit(1);
    });
    let upstreams = Arc::new(Upstreams::new(config.upstreams.clone()));
    health::spawn_checker(Arc::clone(&upstreams), &config);

    for client in listener.incoming() {
        let Ok(client) = client else { continue };
        let Some(upstream) = upstreams.pick() else {
            eprintln!("no healthy upstream, closing the connection");
            continue;
        };
        let config = Arc::clone(&config);
        thread::spawn(move || {
            if let Err(error) = proxy::relay(client, upstream, &config) {
                eprintln!("{upstream}: {error}");
            }
        });
    }
}
