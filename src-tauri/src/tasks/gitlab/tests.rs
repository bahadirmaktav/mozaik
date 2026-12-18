use super::*;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
};

#[test]
fn clone_urls_keep_the_chosen_protocol_and_refuse_other_transports() {
    use CloneProtocol::{Https, Ssh};
    for (url, protocol) in [
        ("https://gitlab.example.com/group/app.git", Https),
        ("http://gitlab.local:8080/app.git", Https),
        ("git@gitlab.example.com:group/app.git", Ssh),
        ("ssh://git@gitlab.example.com:2222/group/app.git", Ssh),
    ] {
        assert_eq!(checked_clone_url(url, protocol), Ok(url), "{url}");
    }
    for (url, protocol) in [
        ("ext::sh -c touch% /tmp/pwned", Https),
        ("ext::sh -c touch% /tmp/pwned", Ssh),
        ("file:///etc", Https),
        ("--upload-pack=touch x", Ssh),
        ("C:\\Users\\me\\repo", Ssh),
        ("/home/me/repo", Ssh),
        ("git@gitlab.example.com:group/app.git", Https),
        ("https://gitlab.example.com/app.git", Ssh),
        ("host:/absolute/path", Ssh),
    ] {
        assert!(checked_clone_url(url, protocol).is_err(), "{url}");
    }
}

fn server(status: &str, body: &str) -> (String, Arc<Mutex<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(String::new()));
    let output = seen.clone();
    let status = status.to_owned();
    let body = body.to_owned();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut request = [0u8; 8192];
        let size = stream.read(&mut request).unwrap();
        *output.lock().unwrap() = String::from_utf8_lossy(&request[..size]).into_owned();
        write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
    });
    (origin, seen)
}

fn api(origin: &str) -> Api {
    Api {
        origin: origin.into(),
        token: "secret-token".into(),
        client: Api::new_client(origin).unwrap(),
    }
}

#[test]
fn api_reports_auth_and_rate_limit_without_echoing_the_token() {
    for (status, message) in [
        ("401 Unauthorized", "401"),
        ("403 Forbidden", "403"),
        ("429 Too Many Requests", "429"),
    ] {
        let (origin, seen) = server(status, r#"{"message":"no"}"#);
        let error = tauri::async_runtime::block_on(api(&origin).get("projects", &[])).unwrap_err();
        assert!(error.contains(message));
        assert!(!error.contains("secret-token"));
        assert!(
            seen.lock()
                .unwrap()
                .to_ascii_lowercase()
                .contains("private-token: secret-token")
        );
    }
}

#[test]
fn origins_and_branch_names_are_strictly_validated() {
    assert_eq!(
        valid_origin("https://gitlab.example/root/").unwrap(),
        "https://gitlab.example/root"
    );
    assert!(valid_origin("https://token@gitlab.example").is_err());
    assert!(validate_branch("feature/task-1", "source branch").is_ok());
    assert!(validate_branch("../main", "source branch").is_err());
}

#[test]
fn groups_are_an_id_or_a_path() {
    assert_eq!(valid_group(" 42 ").unwrap().as_deref(), Some("42"));
    assert_eq!(
        valid_group("/team/sub-group.x/").unwrap().as_deref(),
        Some("team/sub-group.x")
    );
    assert_eq!(valid_group("").unwrap(), None);
    for bad in ["team/../x", "team//x", "-x", "a b", "team?x=1", "a%2Fb"] {
        assert!(valid_group(bad).is_err(), "{bad}");
    }
}
