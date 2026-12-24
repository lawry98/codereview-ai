use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::config::Config;

const CHECK_INTERVAL: Duration = Duration::from_secs(5);

/// Round-robin over the upstreams whose last health check passed.
pub struct Upstreams {
    addrs: Vec<SocketAddr>,
    healthy: Vec<AtomicBool>,
    next: AtomicUsize,
}

impl Upstreams {
    pub fn new(addrs: Vec<SocketAddr>) -> Upstreams {
        let healthy = addrs.iter().map(|_| AtomicBool::new(true)).collect();
        Upstreams { addrs, healthy, next: AtomicUsize::new(0) }
    }

    pub fn pick(&self) -> Option<SocketAddr> {
        let start = self.next.fetch_add(1, Ordering::Relaxed);
        (0..self.addrs.len())
            .map(|offset| start.wrapping_add(offset) % self.addrs.len())
            .find(|&index| self.healthy[index].load(Ordering::Relaxed))
            .map(|index| self.addrs[index])
    }
}

pub fn spawn_checker(upstreams: Arc<Upstreams>, config: &Config) {
    let timeout = Duration::from_secs(config.upstream_timeout);
    thread::spawn(move || loop {
        for (index, &addr) in upstreams.addrs.iter().enumerate() {
            let healthy = probe(addr, timeout);
            if upstreams.healthy[index].swap(healthy, Ordering::Relaxed) != healthy {
                eprintln!("{addr} is now {}", if healthy { "healthy" } else { "unhealthy" });
            }
        }
        thread::sleep(CHECK_INTERVAL);
    });
}

/// An upstream is healthy when it answers `GET /healthz` with status 200.
fn probe(addr: SocketAddr, timeout: Duration) -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else { return false };
    let mut status_line = [0u8; 12];
    stream.set_read_timeout(Some(timeout)).is_ok()
        && stream.set_write_timeout(Some(timeout)).is_ok()
        && stream.write_all(b"GET /healthz HTTP/1.0\r\n\r\n").is_ok()
        && stream.read_exact(&mut status_line).is_ok()
        && &status_line[8..12] == b" 200"
}
