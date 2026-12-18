use super::*;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::Arc,
};

type Query = BTreeMap<String, String>;
/// Status, extra headers and body.
type Answer = (u16, Vec<(String, String)>, String);
type Route = dyn Fn(&str, &Query) -> Answer + Send + Sync;
/// Path, query and Authorization header of each request.
type Seen = Arc<Mutex<Vec<(String, Query, Option<String>)>>>;
/// A SonarQube stand-in on 127.0.0.1: it answers each request from `route` and records
/// what it was sent.
struct Fake {
    url: String,
    requests: Seen,
}
fn fake(route: impl Fn(&str, &Query) -> Answer + Send + Sync + 'static) -> Fake {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    let route: Arc<Route> = Arc::new(route);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            if reader.read_line(&mut first).is_err() {
                continue;
            }
            let mut auth = None;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                    break;
                }
                if let Some((name, value)) = line.split_once(':')
                    && name.eq_ignore_ascii_case("authorization")
                {
                    auth = Some(value.trim().to_owned());
                }
            }
            let target = first.split_whitespace().nth(1).unwrap_or("/").to_owned();
            let parsed = Url::parse(&format!("http://fake{target}")).unwrap();
            let query: BTreeMap<String, String> = parsed.query_pairs().into_owned().collect();
            seen.lock()
                .unwrap()
                .push((parsed.path().to_owned(), query.clone(), auth));
            let (code, headers, body) = route(parsed.path(), &query);
            let mut answer = format!(
                "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                body.len()
            );
            for (name, value) in headers {
                answer.push_str(&format!("{name}: {value}\r\n"));
            }
            answer.push_str("\r\n");
            answer.push_str(&body);
            let _ = stream.write_all(answer.as_bytes());
        }
    });
    Fake { url, requests }
}
fn ok(body: &str) -> (u16, Vec<(String, String)>, String) {
    (200, Vec::new(), body.to_owned())
}
fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}
/// An issue as SonarQube Cloud sent it (copied from a public project, shortened).
fn raw_issue(key: &str, path: &str, line: u32) -> String {
    format!(
        r#"{{"key":"{key}","rule":"cpp:S6009","severity":"MINOR","component":"proj:{path}","project":"proj","line":{line},"hash":"c89e","textRange":{{"startLine":{line},"endLine":{line},"startOffset":17,"endOffset":42}},"flows":[],"status":"OPEN","message":"Replace this const reference to \"std::string\" by a \"std::string_view\".","effort":"2min","type":"CODE_SMELL","impacts":[{{"softwareQuality":"MAINTAINABILITY","severity":"LOW"}}],"creationDate":"2026-04-26T09:47:20+0000"}}"#
    )
}

#[test]
fn addresses_keys_and_tokens_are_checked() {
    assert_eq!(
        server_url(" https://sonar.example.com/ ").unwrap(),
        "https://sonar.example.com"
    );
    assert_eq!(
        server_url("http://10.0.0.5:9000/sonarqube/").unwrap(),
        "http://10.0.0.5:9000/sonarqube"
    );
    for bad in [
        "sonar.example.com",
        "ftp://sonar",
        "https://user:pw@sonar",
        "https://sonar?x=1",
        "https://sonar#a",
    ] {
        assert!(server_url(bad).is_err(), "{bad}");
    }
    assert_eq!(project_key(" my_org:proj-1.2 ").unwrap(), "my_org:proj-1.2");
    assert!(project_key("a b").is_err());
    assert!(project_key("").is_err());
    assert!(token("squ_abc123").is_ok());
    assert!(token("squ abc").is_err());
    assert_eq!(branch_name("feature/x"), Some("feature/x".into()));
    assert_eq!(branch_name("HEAD"), None);
    assert_eq!(branch_name(" "), None);
}

#[test]
fn properties_give_the_key_the_address_and_the_folder_but_never_a_token() {
    let text = "# comment\n! also\nsonar.projectKey = mozaik\nsonar.host.url: https://sonar.local\nsonar.sources=src,\\\n    include\nsonar.projectBaseDir=code\nsonar.token=squ_secret\nkey\\ with\\=escapes value\n";
    let all = parse_properties(text);
    assert_eq!(all["sonar.projectKey"], "mozaik");
    assert_eq!(all["sonar.host.url"], "https://sonar.local");
    assert_eq!(all["sonar.sources"], "src,include");
    assert_eq!(all["key with=escapes"], "value");

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::create_dir(root.join("code")).unwrap();
    fs::write(root.join("sonar-project.properties"), text).unwrap();
    let found = properties(&root);
    assert_eq!(found.project_key.as_deref(), Some("mozaik"));
    assert_eq!(found.host_url.as_deref(), Some("https://sonar.local"));
    assert_eq!(
        found.base_dir,
        Some(crate::ide::project::display(&root.join("code")))
    );
    assert!(found.has_token);
    // The token's value is not part of what Mozaik keeps or shows.
    assert!(!format!("{found:?}").contains("squ_secret"));

    fs::write(
        root.join("sonar-project.properties"),
        "sonar.projectBaseDir=../elsewhere\n",
    )
    .unwrap();
    assert_eq!(properties(&root).base_dir, None);
    assert_eq!(base_dir(&root), root);
}

#[test]
fn issue_files_stay_inside_the_analyzed_folder() {
    let base = Path::new("/work/project");
    assert_eq!(
        local_path(base, "proj", "proj:src/a.cpp"),
        Some((base.join("src/a.cpp"), "src/a.cpp".into()))
    );
    assert_eq!(local_path(base, "proj", "proj:../secret.txt"), None);
    assert_eq!(local_path(base, "proj", "proj:/etc/passwd"), None);
    assert_eq!(local_path(base, "proj", "other:src/a.cpp"), None);
    assert_eq!(local_path(base, "proj", "proj"), None);
}

#[test]
fn severities_keep_their_original_name() {
    let impact: Value = serde_json::from_str(r#"{"severity":"MINOR","impacts":[{"softwareQuality":"MAINTAINABILITY","severity":"LOW"},{"softwareQuality":"RELIABILITY","severity":"HIGH"}]}"#).unwrap();
    assert_eq!(severity(&impact), (1, "HIGH (reliability)".into()));
    let old: Value = serde_json::from_str(r#"{"severity":"MAJOR"}"#).unwrap();
    assert_eq!(severity(&old), (2, "MAJOR".into()));
    let none: Value = serde_json::from_str("{}").unwrap();
    assert_eq!(severity(&none), (3, "INFO".into()));
}

#[test]
fn the_merge_request_of_the_local_branch_is_chosen_with_its_commit() {
    let server = fake(|path, query| match path {
        "/api/project_pull_requests/list" => ok(r#"{"pullRequests":[
                {"key":"41","title":"Old","branch":"feature/x","analysisDate":"2026-11-01T09:00:00+0000","commit":{"sha":"aaaa111"}},
                {"key":"42","title":"Fix parser","branch":"feature/x","analysisDate":"2026-11-07T09:36:55+0000","url":"https://git/mr/42","commit":{"sha":"60f6d77f3097c80c87891616cc32d7b447335961"}},
                {"key":"7","title":"Other","branch":"feature/y","analysisDate":"2026-11-08T00:00:00+0000","commit":{"sha":"bbbb"}}]}"#),
        "/api/issues/search" => {
            assert_eq!(query.get("pullRequest").map(String::as_str), Some("42"));
            assert_eq!(query.get("resolved").map(String::as_str), Some("false"));
            ok(&format!(
                r#"{{"paging":{{"pageIndex":1,"pageSize":500,"total":1}},"issues":[{}]}}"#,
                raw_issue("AZ1", "src/a.cpp", 40)
            ))
        }
        "/api/qualitygates/project_status" => {
            ok(r#"{"projectStatus":{"status":"ERROR","conditions":[
                {"status":"OK","metricKey":"new_bugs","comparator":"GT","errorThreshold":"0","actualValue":"0"},
                {"status":"ERROR","metricKey":"new_code_smells","comparator":"GT","errorThreshold":"0","actualValue":"1"}]}}"#)
        }
        _ => (
            404,
            Vec::new(),
            r#"{"errors":[{"msg":"Unknown url"}]}"#.into(),
        ),
    });
    let s = Server::new(&server.url, "squ_token").unwrap();
    let base = Path::new("/work/project");
    let fetched = run(fetch(&s, "proj", base, Some("feature/x"), false)).unwrap();
    assert_eq!(
        fetched.target,
        Target::PullRequest {
            key: "42".into(),
            title: "Fix parser".into(),
            branch: "feature/x".into(),
            url: Some("https://git/mr/42".into())
        }
    );
    assert_eq!(
        fetched.revision.as_deref(),
        Some("60f6d77f3097c80c87891616cc32d7b447335961")
    );
    assert_eq!(fetched.issues.len(), 1);
    let issue = &fetched.issues[0];
    assert_eq!(
        issue.path,
        Some(crate::ide::project::display(&base.join("src/a.cpp")))
    );
    assert_eq!(
        issue.range,
        Some(Range {
            start_line: 40,
            end_line: 40,
            start_offset: 17,
            end_offset: 42
        })
    );
    assert_eq!(
        (issue.severity, issue.level.as_str()),
        (3, "LOW (maintainability)")
    );
    let gate = fetched.quality_gate.unwrap();
    assert_eq!(gate.status, "ERROR");
    assert_eq!(gate.failing.len(), 1);
    assert_eq!(gate.failing[0].metric, "new_code_smells");
    // Every request carried the token, and nothing but GETs to this server were made.
    let requests = server.requests.lock().unwrap();
    assert!(
        requests
            .iter()
            .all(|(_, _, auth)| auth.as_deref() == Some("Bearer squ_token"))
    );
    assert!(
        fetched
            .log
            .iter()
            .all(|line| line.starts_with("GET ") || line.starts_with("  →"))
    );
    assert!(!fetched.log.join("\n").contains("squ_token"));
}

#[test]
fn without_a_merge_request_the_branch_then_the_main_branch_is_used() {
    let server = fake(|path, query| match path {
        "/api/project_pull_requests/list" => ok(r#"{"pullRequests":[]}"#),
        "/api/project_branches/list" => ok(r#"{"branches":[
                {"name":"main","isMain":true,"analysisDate":"2026-04-29T19:04:26+0000","commit":{"sha":"e5c628bd"}},
                {"name":"feature/x","isMain":false,"analysisDate":"2026-04-30T10:00:00+0000"}]}"#),
        "/api/project_analyses/search" => {
            assert_eq!(query.get("branch").map(String::as_str), Some("feature/x"));
            ok(
                r#"{"analyses":[{"key":"a","date":"2026-04-30T10:00:00+0000","revision":"cafe1234"}]}"#,
            )
        }
        "/api/issues/search" => ok(r#"{"paging":{"total":0},"issues":[]}"#),
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "t").unwrap();
    let fetched = run(fetch(&s, "proj", Path::new("/p"), Some("feature/x"), false)).unwrap();
    assert_eq!(
        fetched.target,
        Target::Branch {
            name: "feature/x".into()
        }
    );
    assert_eq!(fetched.revision.as_deref(), Some("cafe1234"));
    // A branch the server does not know shows the main branch and its commit.
    let fetched = run(fetch(
        &s,
        "proj",
        Path::new("/p"),
        Some("local-only"),
        false,
    ))
    .unwrap();
    assert_eq!(
        fetched.target,
        Target::Main {
            name: Some("main".into())
        }
    );
    assert_eq!(fetched.revision.as_deref(), Some("e5c628bd"));
    // As asked: the main branch even on a branch with its own analysis.
    let fetched = run(fetch(&s, "proj", Path::new("/p"), Some("feature/x"), true)).unwrap();
    assert_eq!(
        fetched.target,
        Target::Main {
            name: Some("main".into())
        }
    );
}

#[test]
fn a_server_without_branches_shows_its_one_analysis() {
    // Community Build: no pull requests or branch list for this project.
    let server = fake(|path, _| match path {
        "/api/project_pull_requests/list" | "/api/project_branches/list" => (
            400,
            Vec::new(),
            r#"{"errors":[{"msg":"Not supported"}]}"#.into(),
        ),
        "/api/project_analyses/search" => {
            ok(r#"{"analyses":[{"date":"2026-01-01T00:00:00+0000","revision":"abc1234"}]}"#)
        }
        "/api/issues/search" => ok(r#"{"paging":{"total":0},"issues":[]}"#),
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "t").unwrap();
    let fetched = run(fetch(&s, "proj", Path::new("/p"), Some("feature/x"), false)).unwrap();
    assert_eq!(fetched.target, Target::Main { name: None });
    assert_eq!(fetched.revision.as_deref(), Some("abc1234"));
    assert_eq!(
        fetched.analysis_date.as_deref(),
        Some("2026-01-01T00:00:00+0000")
    );
}

#[test]
fn issues_are_read_page_by_page_up_to_the_limit() {
    let server = fake(|path, query| match path {
        "/api/issues/search" => {
            let page: usize = query["p"].parse().unwrap();
            let size: usize = query["ps"].parse().unwrap();
            let list: Vec<String> = (0..size)
                .map(|i| raw_issue(&format!("K{page}-{i}"), "a.cpp", 1))
                .collect();
            ok(&format!(
                r#"{{"paging":{{"total":12345}},"issues":[{}]}}"#,
                list.join(",")
            ))
        }
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "t").unwrap();
    let (found, total, truncated) = run(issues(
        &s,
        "proj",
        &Target::Main { name: None },
        Path::new("/p"),
        &mut Vec::new(),
    ))
    .unwrap();
    assert_eq!(found.len(), MAX_ISSUES);
    assert_eq!(total, 12345);
    assert!(truncated);
    assert_eq!(
        server.requests.lock().unwrap().len(),
        MAX_ISSUES / PAGE_SIZE
    );
}

#[test]
fn a_server_that_wants_components_gets_it() {
    let server = fake(|path, query| match path {
        "/api/issues/search" if query.contains_key("componentKeys") => (
            400,
            Vec::new(),
            r#"{"errors":[{"msg":"The 'components' parameter is missing"}]}"#.into(),
        ),
        "/api/issues/search" => {
            assert_eq!(query.get("components").map(String::as_str), Some("proj"));
            ok(&format!(
                r#"{{"paging":{{"total":1}},"issues":[{}]}}"#,
                raw_issue("A", "a.cpp", 3)
            ))
        }
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "t").unwrap();
    let (found, _, _) = run(issues(
        &s,
        "proj",
        &Target::Main { name: None },
        Path::new("/p"),
        &mut Vec::new(),
    ))
    .unwrap();
    assert_eq!(found.len(), 1);
}

#[test]
fn connect_checks_the_token_and_the_project() {
    let server = fake(|path, query| match path {
        "/api/authentication/validate" => ok(r#"{"valid":true}"#),
        "/api/components/show" if query["component"] == "proj" => {
            ok(r#"{"component":{"key":"proj"}}"#)
        }
        "/api/components/show" => (
            404,
            Vec::new(),
            r#"{"errors":[{"msg":"Component key 'x' not found"}]}"#.into(),
        ),
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "t").unwrap();
    assert!(run(check(&s, "proj", &mut Vec::new())).is_ok());
    let missing = run(check(&s, "other", &mut Vec::new())).unwrap_err();
    assert!(missing.contains("no project other"), "{missing}");

    let refused = fake(|path, _| match path {
        "/api/authentication/validate" => ok(r#"{"valid":false}"#),
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&refused.url, "bad").unwrap();
    assert!(
        run(check(&s, "proj", &mut Vec::new()))
            .unwrap_err()
            .contains("refused the token")
    );
}

#[test]
fn errors_say_what_to_do() {
    let server = fake(|path, _| match path {
        "/api/issues/search" => (401, Vec::new(), String::new()),
        "/api/qualitygates/project_status" => (403, Vec::new(), String::new()),
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "t").unwrap();
    let error = run(fetch(&s, "proj", Path::new("/p"), None, false)).unwrap_err();
    assert!(error.contains("refused the token (401)"), "{error}");

    // Nothing listens: the connection fails with a clear message instead of hanging.
    let closed = {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", listener.local_addr().unwrap())
    };
    let s = Server::new(&closed, "t").unwrap();
    let error = run(fetch(&s, "proj", Path::new("/p"), None, false)).unwrap_err();
    assert!(error.contains("could not be reached"), "{error}");
}

#[test]
fn the_token_never_follows_a_redirect_to_another_server() {
    let other = fake(|_, _| ok(r#"{"valid":true}"#));
    let target = format!("{}/api/authentication/validate", other.url);
    let server = fake(move |path, _| match path {
        "/api/authentication/validate" => (
            302,
            vec![("Location".into(), target.clone())],
            String::new(),
        ),
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "squ_secret").unwrap();
    let error = run(check(&s, "proj", &mut Vec::new())).unwrap_err();
    assert!(error.contains("redirected to"), "{error}");
    assert!(other.requests.lock().unwrap().is_empty());
}

#[test]
fn a_redirect_on_the_same_server_is_followed() {
    let server = fake(|path, _| match path {
        "/api/authentication/validate" => (
            301,
            vec![(
                "Location".into(),
                "/sonar/api/authentication/validate".into(),
            )],
            String::new(),
        ),
        "/sonar/api/authentication/validate" => ok(r#"{"valid":true}"#),
        "/api/components/show" => ok("{}"),
        _ => (404, Vec::new(), "{}".into()),
    });
    let s = Server::new(&server.url, "t").unwrap();
    assert!(run(check(&s, "proj", &mut Vec::new())).is_ok());
}

#[test]
fn an_answer_that_is_not_json_points_at_the_address() {
    let server = fake(|_, _| ok("<html>login</html>"));
    let s = Server::new(&server.url, "t").unwrap();
    let error = run(check(&s, "proj", &mut Vec::new())).unwrap_err();
    assert!(error.contains("not SonarQube's"), "{error}");
}
