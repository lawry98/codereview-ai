use std::env;
use std::net::SocketAddr;

pub struct Config {
    pub listen: SocketAddr,
    pub upstreams: Vec<SocketAddr>,
    pub upstream_timeout: u64,
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        let listen = parse_addr(&env::var("LISTEN_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".to_string()))?;
        let upstreams = env::var("UPSTREAMS")
            .map_err(|_| "UPSTREAMS is not set".to_string())?
            .split(',')
            .map(|item| parse_addr(item.trim()))
            .collect::<Result<Vec<_>, _>>()?;
        let upstream_timeout = match env::var("UPSTREAM_TIMEOUT_MS") {
            Ok(value) => value.parse::<u64>().ok().filter(|&millis| millis > 0).ok_or_else(|| {
                format!("UPSTREAM_TIMEOUT_MS must be a positive integer: {value}")
            })?,
            Err(_) => 2_000,
        };
        Ok(Config { listen, upstreams, upstream_timeout })
    }
}

fn parse_addr(value: &str) -> Result<SocketAddr, String> {
    value.parse().map_err(|_| format!("invalid address: {value}"))
}
