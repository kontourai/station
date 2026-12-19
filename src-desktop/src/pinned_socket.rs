//! WebSockets for a Station connected through the pinned local listener
//! (#6019, `docs/design/local-host-trust.md`).
//!
//! The webview cannot trust the Station home's identity key, and it never
//! holds the host-enrolled credential, so it cannot open a terminal socket to
//! that listener itself. This bridge opens it from Rust instead, over TLS that
//! trusts only that key, and relays frames to the webview over a Tauri
//! channel.
//!
//! The bridge sends no credential: a terminal socket is admitted by the
//! single-use ticket the webview fetched through the request broker, which is
//! pinned too, and a voice socket is speech without Station tools, as a
//! desktop voice session is today. It opens only [`TERMINAL_PATH`] and
//! [`VOICE_PATH`], only for a saved
//! Station whose credential is host-enrolled, and only to the port the home
//! publishes now. A listener that cannot prove the key gets a refused
//! handshake and not one byte of the upgrade request.

use crate::pinned_host::{PinnedHost, PinnedHostFailure};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::TcpStream;
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tungstenite::client::IntoClientRequest;
use tungstenite::protocol::frame::coding::CloseCode;
use tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tungstenite::{Message, WebSocket};

/// The terminal socket: admitted by a single-use ticket in its subprotocols.
pub(crate) const TERMINAL_PATH: &str = "/api/terminal/socket";
/// The voice socket: a credential-free speech session, chosen by `agent`.
pub(crate) const VOICE_PATH: &str = "/api/voice/socket";
const MAX_SOCKETS: usize = 16;
const MAX_PROTOCOLS: usize = 8;
const MAX_PROTOCOL_BYTES: usize = 512;
/// Matches the host's terminal frame limit with room for framing.
const MAX_MESSAGE_BYTES: usize = 64 * 1024 + 64;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a read waits before the relay checks for frames to send.
const POLL: Duration = Duration::from_millis(20);

pub(crate) type PinnedStream = rustls::StreamOwned<rustls::ClientConnection, TcpStream>;

/// What the webview receives about one socket.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum SocketEvent {
    Open { protocol: String },
    Text { data: String },
    Binary { data: String },
    Close { code: u16, reason: String },
    Error,
}

/// A frame the webview asks the bridge to send.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Outgoing {
    Text { data: String },
    Binary { data: String },
    Close { code: u16, reason: String },
}

/// Why a socket was not opened.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum SocketRefusal {
    Path,
    Protocols,
    Capacity,
    Host(PinnedHostFailure),
    Handshake,
}

impl SocketRefusal {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Path => "socket_path_not_allowed",
            Self::Protocols => "socket_protocols_invalid",
            Self::Capacity => "socket_capacity",
            Self::Host(failure) => crate::pinned_local_service::broker_refusal(failure),
            Self::Handshake => "socket_handshake_refused",
        }
    }
}

/// The path and query the webview asked for, if the bridge may open it, and
/// whether that socket needs subprotocols (the terminal's ticket).
pub(crate) fn allowed_path(url: &url::Url) -> Option<(String, bool)> {
    if url.fragment().is_some() {
        return None;
    }
    match (url.path(), url.query()) {
        (TERMINAL_PATH, None) => Some((TERMINAL_PATH.to_owned(), true)),
        (VOICE_PATH, Some(query)) => {
            let agent = query.strip_prefix("agent=")?;
            (!agent.is_empty()
                && agent.len() <= 128
                && agent
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')))
            .then(|| (format!("{VOICE_PATH}?agent={agent}"), false))
        }
        _ => None,
    }
}

/// Subprotocols as RFC 6455 tokens, bounded in number and size. `required`
/// refuses an empty list.
pub(crate) fn valid_protocols(protocols: &[String], required: bool) -> bool {
    (!required || !protocols.is_empty())
        && protocols.len() <= MAX_PROTOCOLS
        && protocols.iter().all(|protocol| {
            !protocol.is_empty()
                && protocol.len() <= MAX_PROTOCOL_BYTES
                && protocol.bytes().all(|byte| {
                    byte.is_ascii_graphic()
                        && !matches!(
                            byte,
                            b'(' | b')'
                                | b'<'
                                | b'>'
                                | b'@'
                                | b','
                                | b';'
                                | b':'
                                | b'\\'
                                | b'"'
                                | b'/'
                                | b'['
                                | b']'
                                | b'?'
                                | b'='
                                | b'{'
                                | b'}'
                        )
                })
        })
}

/// Opens a WebSocket to `path` on the pinned listener `host` names, offering
/// `protocols`. TLS trusts only the identity key; the upgrade carries no
/// credential, cookie or origin.
pub(crate) fn connect(
    host: &PinnedHost,
    path: &str,
    protocols: &[String],
) -> Result<(WebSocket<PinnedStream>, String), SocketRefusal> {
    let config = host.rustls_config().map_err(SocketRefusal::Host)?;
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], host.tls_port));
    let tcp = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT)
        .map_err(|_| SocketRefusal::Host(PinnedHostFailure::Unreachable))?;
    tcp.set_read_timeout(Some(CONNECT_TIMEOUT))
        .and_then(|()| tcp.set_write_timeout(Some(CONNECT_TIMEOUT)))
        .and_then(|()| tcp.set_nodelay(true))
        .map_err(|_| SocketRefusal::Host(PinnedHostFailure::Unreachable))?;
    let name =
        rustls::pki_types::ServerName::IpAddress(std::net::IpAddr::from([127, 0, 0, 1]).into());
    let connection = rustls::ClientConnection::new(config, name)
        .map_err(|_| SocketRefusal::Host(PinnedHostFailure::IdentityMismatch))?;
    let mut stream = rustls::StreamOwned::new(connection, tcp);
    // Finish the TLS handshake before any HTTP byte is written, so a
    // listener that cannot prove the key receives nothing of the upgrade.
    while stream.conn.is_handshaking() {
        stream
            .conn
            .complete_io(&mut stream.sock)
            .map_err(|_| SocketRefusal::Host(PinnedHostFailure::IdentityMismatch))?;
    }
    let mut request = format!("wss://127.0.0.1:{}{path}", host.tls_port)
        .into_client_request()
        .map_err(|_| SocketRefusal::Path)?;
    if !protocols.is_empty() {
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            protocols
                .join(", ")
                .parse()
                .map_err(|_| SocketRefusal::Protocols)?,
        );
    }
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE_BYTES))
        .max_frame_size(Some(MAX_MESSAGE_BYTES));
    let (socket, response) = tungstenite::client::client_with_config(request, stream, Some(config))
        .map_err(|_| SocketRefusal::Handshake)?;
    let protocol = response
        .headers()
        .get("Sec-WebSocket-Protocol")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    // The selected subprotocol must be one the webview offered.
    if !protocol.is_empty() && !protocols.iter().any(|offered| *offered == protocol) {
        return Err(SocketRefusal::Handshake);
    }
    Ok((socket, protocol))
}

fn sockets() -> &'static Mutex<HashMap<String, mpsc::Sender<Outgoing>>> {
    static SOCKETS: OnceLock<Mutex<HashMap<String, mpsc::Sender<Outgoing>>>> = OnceLock::new();
    SOCKETS.get_or_init(Default::default)
}

fn close_frame(code: u16, reason: &str) -> Message {
    // Only codes an application may send; anything else closes normally.
    let code = if code == 1000 || (3000..=4999).contains(&code) {
        CloseCode::from(code)
    } else {
        CloseCode::Normal
    };
    let reason: String = reason.chars().take(60).collect();
    Message::Close(Some(CloseFrame {
        code,
        reason: reason.into(),
    }))
}

/// Relays one socket until it closes: frames from the host go to `emit`,
/// frames from `outgoing` go to the host. `emit` returning false (the
/// webview is gone) closes the socket.
pub(crate) fn relay(
    mut socket: WebSocket<PinnedStream>,
    outgoing: mpsc::Receiver<Outgoing>,
    emit: impl Fn(SocketEvent) -> bool,
) {
    let _ = socket.get_ref().sock.set_read_timeout(Some(POLL));
    let finish = |code: u16, reason: String| emit(SocketEvent::Close { code, reason });
    loop {
        loop {
            let frame = match outgoing.try_recv() {
                Ok(frame) => frame,
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    let _ = socket.close(None);
                    let _ = socket.flush();
                    return;
                }
            };
            let message = match frame {
                Outgoing::Text { data } => Message::text(data),
                Outgoing::Binary { data } => match STANDARD.decode(data) {
                    Ok(bytes) => Message::binary(bytes),
                    Err(_) => continue,
                },
                Outgoing::Close { code, reason } => close_frame(code, &reason),
            };
            if socket.send(message).is_err() {
                emit(SocketEvent::Error);
                finish(1006, String::new());
                return;
            }
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                if !emit(SocketEvent::Text {
                    data: text.to_string(),
                }) {
                    let _ = socket.close(None);
                    let _ = socket.flush();
                    return;
                }
            }
            Ok(Message::Binary(bytes)) => {
                if !emit(SocketEvent::Binary {
                    data: STANDARD.encode(&bytes),
                }) {
                    let _ = socket.close(None);
                    let _ = socket.flush();
                    return;
                }
            }
            Ok(Message::Close(frame)) => {
                let (code, reason) = frame
                    .map(|frame| (u16::from(frame.code), frame.reason.to_string()))
                    .unwrap_or((1005, String::new()));
                // Answer the close, then report it.
                let _ = socket.flush();
                finish(code, reason);
                return;
            }
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(tungstenite::Error::ConnectionClosed | tungstenite::Error::AlreadyClosed) => {
                finish(1000, String::new());
                return;
            }
            Err(_) => {
                emit(SocketEvent::Error);
                finish(1006, String::new());
                return;
            }
        }
    }
}

/// Registers a relay for `socket` and starts it; returns its id.
pub(crate) fn start(
    socket: WebSocket<PinnedStream>,
    emit: impl Fn(SocketEvent) -> bool + Send + 'static,
) -> Result<String, SocketRefusal> {
    let (sender, receiver) = mpsc::channel();
    let id = uuid::Uuid::new_v4().to_string();
    {
        // A relay removes its own entry when it ends.
        let mut registry = sockets().lock().map_err(|_| SocketRefusal::Capacity)?;
        if registry.len() >= MAX_SOCKETS {
            return Err(SocketRefusal::Capacity);
        }
        registry.insert(id.clone(), sender);
    }
    let thread_id = id.clone();
    let spawned = std::thread::Builder::new()
        .name("station-pinned-socket".into())
        .spawn(move || {
            relay(socket, receiver, emit);
            if let Ok(mut registry) = sockets().lock() {
                registry.remove(&thread_id);
            }
        });
    if spawned.is_err() {
        if let Ok(mut registry) = sockets().lock() {
            registry.remove(&id);
        }
        return Err(SocketRefusal::Capacity);
    }
    Ok(id)
}

/// Queues a frame for socket `id`. An unknown id is a socket that closed.
pub(crate) fn send(id: &str, frame: Outgoing) -> bool {
    sockets()
        .lock()
        .ok()
        .and_then(|registry| registry.get(id).cloned())
        .is_some_and(|sender| sender.send(frame).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};
    use crate::pinned_host::{pin_tls, resolve};
    use std::io::{Read, Write};

    /// A ticket from the real host's route, fetched with the pinned
    /// credential the way the request broker would.
    fn ticket(host: &PinnedHost, credential: &str) -> String {
        let agent = ureq::Agent::new_with_config(
            pin_tls(
                host,
                ureq::Agent::config_builder().http_status_as_error(false),
            )
            .build(),
        );
        let mut response = agent
            .post(format!("{}/api/terminal/tickets", host.origin()))
            .header("authorization", format!("Bearer {credential}"))
            .send_empty()
            .unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let body: serde_json::Value =
            serde_json::from_str(&response.body_mut().read_to_string().unwrap()).unwrap();
        body["data"]["ticket"].as_str().unwrap().to_owned()
    }

    fn protocols(ticket: &str) -> Vec<String> {
        vec![
            "station.terminal.v2".into(),
            "station.terminal.v1".into(),
            format!("station.terminal.ticket.{ticket}"),
        ]
    }

    fn enrolled(home: &std::path::Path) -> (PinnedHost, String) {
        let enrolled = enroll_app(
            home,
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .unwrap();
        (
            resolve(home, Some(&enrolled.pin)).unwrap(),
            enrolled.credential.to_string(),
        )
    }

    #[test]
    fn a_ticket_admits_a_terminal_socket_over_the_pinned_listener_and_frames_flow_both_ways() {
        let home = station_home();
        let _station = Station::start(home.path());
        let (host, credential) = enrolled(home.path());
        let (socket, protocol) = connect(
            &host,
            "/api/terminal/socket",
            &protocols(&ticket(&host, &credential)),
        )
        .expect("the pinned listener admits the ticket");
        // Never the ticket: the host selects the version subprotocol.
        assert_eq!(protocol, "station.terminal.v2");

        let (sender, receiver) = mpsc::channel();
        let (events_out, events) = mpsc::channel();
        let relay = std::thread::spawn(move || {
            relay(socket, receiver, move |event| {
                events_out.send(event).is_ok()
            })
        });
        let text = |event: SocketEvent| match event {
            SocketEvent::Text { data } => serde_json::from_str::<serde_json::Value>(&data).unwrap(),
            other => panic!("expected a text frame, got {other:?}"),
        };
        // The host's greeting arrives through the bridge.
        let hello = text(events.recv_timeout(Duration::from_secs(10)).unwrap());
        assert_eq!(hello["type"], "authenticated");
        // An unknown command gets the host's own error frame back.
        sender
            .send(Outgoing::Text {
                data: "not a command".into(),
            })
            .unwrap();
        let reply = text(events.recv_timeout(Duration::from_secs(10)).unwrap());
        assert_eq!(reply["code"], "invalid-frame");
        // Binary frames pass through the bridge too.
        sender
            .send(Outgoing::Binary {
                data: STANDARD.encode([0xff_u8, 0, 0, 0]),
            })
            .unwrap();
        assert!(matches!(
            events.recv_timeout(Duration::from_secs(10)).unwrap(),
            SocketEvent::Text { .. }
        ));
        sender
            .send(Outgoing::Close {
                code: 1000,
                reason: "done".into(),
            })
            .unwrap();
        let closed = events.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(matches!(closed, SocketEvent::Close { .. }), "{closed:?}");
        relay.join().unwrap();
    }

    #[test]
    fn a_ticket_is_single_use_and_a_socket_without_one_is_refused() {
        let home = station_home();
        let _station = Station::start(home.path());
        let (host, credential) = enrolled(home.path());
        let offered = protocols(&ticket(&host, &credential));
        assert!(connect(&host, "/api/terminal/socket", &offered).is_ok());
        assert_eq!(
            connect(&host, "/api/terminal/socket", &offered).err(),
            Some(SocketRefusal::Handshake)
        );
        assert_eq!(
            connect(&host, "/api/terminal/socket", &offered[..2].to_vec()).err(),
            Some(SocketRefusal::Handshake)
        );
    }

    #[test]
    fn another_key_or_a_plain_listener_on_the_port_hears_nothing_of_the_upgrade() {
        let home = station_home();
        let station = Station::start(home.path());
        let (host, credential) = enrolled(home.path());
        let offered = protocols(&ticket(&host, &credential));
        station.stop();

        // Another Station's key answers on a port.
        let other = station_home();
        let _impostor = Station::start(other.path());
        let impostor_port = resolve(other.path(), None).unwrap().tls_port;
        assert_eq!(
            connect(
                &host.on_port(impostor_port),
                "/api/terminal/socket",
                &offered
            )
            .err(),
            Some(SocketRefusal::Host(PinnedHostFailure::IdentityMismatch))
        );

        // A plain listener on a port records every byte it receives.
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let received = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let _ = socket.write_all(b"HTTP/1.1 101 Switching Protocols\r\n\r\n");
            let mut bytes = Vec::new();
            let mut buffer = [0u8; 4096];
            while let Ok(count) = socket.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                bytes.extend_from_slice(&buffer[..count]);
            }
            bytes
        });
        assert!(connect(&host.on_port(port), "/api/terminal/socket", &offered).is_err());
        let bytes = received.join().unwrap();
        assert!(!bytes.is_empty(), "the listener saw the TLS hello");
        let text = String::from_utf8_lossy(&bytes).to_lowercase();
        let ticket = offered[2].to_lowercase();
        assert!(!text.contains(&ticket));
        assert!(!text.contains("upgrade"));
        assert!(!text.contains("/api/terminal/socket"));
        assert!(!text.contains(&credential.to_lowercase()));
    }

    #[test]
    fn only_listed_paths_and_well_formed_protocols_are_opened() {
        let path = |value: &str| allowed_path(&url::Url::parse(value).unwrap());
        assert_eq!(
            path("https://127.0.0.1:9/api/terminal/socket"),
            Some(("/api/terminal/socket".into(), true))
        );
        assert_eq!(
            path("https://127.0.0.1:9/api/voice/socket?agent=station-voice"),
            Some(("/api/voice/socket?agent=station-voice".into(), false))
        );
        for refused in [
            "https://127.0.0.1:9/api/auth/status",
            "https://127.0.0.1:9/api/terminal/socket?x=1",
            "https://127.0.0.1:9/api/terminal/socket#x",
            "https://127.0.0.1:9/api/terminal/socket/",
            "https://127.0.0.1:9/api/voice/socket",
            "https://127.0.0.1:9/api/voice/socket?agent=a&authenticate=1",
            "https://127.0.0.1:9/api/voice/socket?agent=a%20b",
            "https://127.0.0.1:9/api/voice/socket?credential=x",
        ] {
            assert_eq!(path(refused), None, "{refused}");
        }
        assert!(valid_protocols(&["station.terminal.v2".into()], true));
        assert!(!valid_protocols(&[], true));
        assert!(valid_protocols(&[], false));
        assert!(!valid_protocols(&["a, b".into()], false));
        assert!(!valid_protocols(&["a\r\nAuthorization: x".into()], false));
        assert!(!valid_protocols(&vec!["a".to_string(); 9], false));
    }
}

#[cfg(test)]
mod voice_tests {
    use super::*;
    use crate::pinned_host::resolve;
    use crate::pinned_host::tests::{station_home, Station};

    #[test]
    fn voice_over_the_pinned_listener_is_a_credential_free_session_for_the_named_agent() {
        let home = station_home();
        let _station = Station::start(home.path());
        let host = resolve(home.path(), None).unwrap();
        let (socket, protocol) = connect(&host, "/api/voice/socket?agent=station-voice", &[])
            .expect("the pinned listener serves voice");
        assert_eq!(protocol, "");
        let (sender, receiver) = mpsc::channel();
        let (events_out, events) = mpsc::channel();
        let relay = std::thread::spawn(move || {
            relay(socket, receiver, move |event| {
                events_out.send(event).is_ok()
            })
        });
        let SocketEvent::Text { data } = events.recv_timeout(Duration::from_secs(10)).unwrap()
        else {
            panic!("expected the session report");
        };
        let session: serde_json::Value = serde_json::from_str(&data).unwrap();
        assert_eq!(session["agentSlug"], "station-voice");
        // No credential reached the session: speech only, no Station tools.
        assert_eq!(session["principalId"], serde_json::Value::Null);
        sender
            .send(Outgoing::Binary {
                data: STANDARD.encode([1_u8, 2, 3]),
            })
            .unwrap();
        assert_eq!(
            events.recv_timeout(Duration::from_secs(10)).unwrap(),
            SocketEvent::Binary {
                data: STANDARD.encode([1_u8, 2, 3])
            }
        );
        drop(sender);
        relay.join().unwrap();
    }
}
