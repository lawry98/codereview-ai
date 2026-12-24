use std::io;
use std::net::{Shutdown, SocketAddr, TcpStream};
use std::thread;
use std::time::Duration;

use crate::config::Config;

/// Connects to `upstream` and copies bytes both ways until each side has closed its half.
pub fn relay(client: TcpStream, upstream: SocketAddr, config: &Config) -> io::Result<()> {
    let server = TcpStream::connect_timeout(&upstream, Duration::from_millis(config.upstream_timeout))?;
    let (mut client_reader, mut server_writer) = (client.try_clone()?, server.try_clone()?);
    let upload = thread::spawn(move || {
        let copied = io::copy(&mut client_reader, &mut server_writer);
        let _ = server_writer.shutdown(Shutdown::Write);
        copied
    });
    let (mut server_reader, mut client_writer) = (server, client);
    let downloaded = io::copy(&mut server_reader, &mut client_writer);
    let _ = client_writer.shutdown(Shutdown::Write);
    let uploaded = upload.join().unwrap_or_else(|_| Err(io::Error::other("upload thread panicked")));
    uploaded.and(downloaded).map(|_| ())
}
