use super::*;

fn entry(agent: Agent, number: u32) -> Entry {
    Entry {
        id: uuid::Uuid::new_v4().to_string(),
        agent,
        conversation: (agent == Agent::Claude).then(|| uuid::Uuid::new_v4().to_string()),
        name: None,
        number,
        selected: false,
        started: false,
        owner: None,
    }
}
fn ids(entries: &[Entry]) -> Vec<String> {
    entries.iter().map(|entry| entry.id.clone()).collect()
}
fn listed(store: &Store) -> Vec<String> {
    ids(&store.list("/proj").unwrap().sessions)
}

#[test]
fn sessions_belong_to_the_window_showing_them_and_return_once_it_is_gone() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().into()).unwrap();
    let own = vec![entry(Agent::Claude, 1), entry(Agent::Claude, 2)];
    store.put("main", "/proj", own.clone()).unwrap();
    assert!(listed(&store).is_empty());
    // Another Mozaik does not offer them while this one runs.
    let other = Store::new(dir.path().into()).unwrap();
    assert!(listed(&other).is_empty());
    let taken = other
        .take("main", "/proj", &ids(&own), |_| Some(true))
        .unwrap();
    assert!(taken.iter().all(|(_, found)| *found == Found::Elsewhere));
    store.release_window("main");
    assert_eq!(listed(&store), ids(&own));
    store.put("main", "/proj", own.clone()).unwrap();
    // Ended any way at all: its lock goes with the process.
    drop(store);
    assert_eq!(listed(&other), ids(&own));
    let taken = other
        .take("main", "/proj", &ids(&own), |_| Some(true))
        .unwrap();
    assert!(taken.iter().all(|(_, found)| *found == Found::Open));
    assert!(listed(&other).is_empty());
    other.remove("/proj", &ids(&own[..1])).unwrap();
    other.release_window("main");
    assert_eq!(listed(&other), ids(&own[1..]));
}

#[test]
fn only_a_conversation_that_is_surely_gone_leaves_the_list() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().into()).unwrap();
    let own: Vec<Entry> = (1..=4).map(|n| entry(Agent::Claude, n)).collect();
    store.put("main", "/proj", own.clone()).unwrap();
    for entry in &own[..3] {
        store.started("/proj", &entry.id, None);
    }
    store.release_window("main");
    let all = ids(&own);
    let order = all.clone();
    let taken = store
        .take("main", "/proj", &all, move |entry| {
            match order.iter().position(|id| *id == entry.id) {
                Some(0) => Some(true),
                Some(1 | 3) => Some(false),
                _ => None,
            }
        })
        .unwrap();
    let found: Vec<Found> = taken.iter().map(|(_, found)| *found).collect();
    assert_eq!(
        found,
        [Found::Open, Found::Lost, Found::Unknown, Found::Empty]
    );
    assert_eq!(listed(&store), [all[2].clone()]);
}

#[test]
fn files_that_never_answer_do_not_hold_the_window() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().into()).unwrap();
    let own = vec![entry(Agent::Claude, 1)];
    store.put("main", "/proj", own.clone()).unwrap();
    store.release_window("main");
    let (hold, never) = mpsc::channel::<()>();
    let never = Mutex::new(never);
    let taken = store
        .take("main", "/proj", &ids(&own), move |_| {
            let _ = lock(&never).recv();
            Some(false)
        })
        .unwrap();
    assert_eq!(taken[0].1, Found::Unknown);
    assert_eq!(listed(&store), ids(&own));
    drop(hold);
}

#[test]
fn a_damaged_list_is_set_aside_and_a_new_one_starts() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().into()).unwrap();
    fs::write(store.file("/proj"), "{ not json").unwrap();
    let saved = store.list("/proj").unwrap();
    assert!(saved.damaged && saved.sessions.is_empty());
    let aside = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .find(|file| file.file_name().to_string_lossy().contains("damaged"))
        .unwrap();
    assert_eq!(fs::read_to_string(aside.path()).unwrap(), "{ not json");
    let own = vec![entry(Agent::Codex, 1)];
    store.put("main", "/proj", own.clone()).unwrap();
    store.release_window("main");
    assert_eq!(listed(&store), ids(&own));
}

#[test]
fn what_rust_learned_of_a_session_survives_the_windows_next_write() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().into()).unwrap();
    let mut own = entry(Agent::Codex, 1);
    let conversation = uuid::Uuid::new_v4().to_string();
    store.put("main", "/proj", vec![own.clone()]).unwrap();
    store.started("/proj", &own.id, Some(conversation.clone()));
    own.name = Some("Refactor".into());
    store.put("main", "/proj", vec![own.clone()]).unwrap();
    store.release_window("main");
    let kept = store.list("/proj").unwrap().sessions.remove(0);
    assert!(kept.started);
    assert_eq!(kept.conversation, Some(conversation));
    assert_eq!(kept.name, own.name);
    own.conversation = Some("x; calc".into());
    assert!(store.put("main", "/proj", vec![own]).is_err());
}

#[test]
fn a_conversation_is_looked_for_where_its_agent_writes_it() {
    let dir = tempfile::tempdir().unwrap();
    let claude = entry(Agent::Claude, 1);
    let id = claude.conversation.clone().unwrap();
    let home = || Some(dir.path().to_path_buf());
    // Without the agent's folder nothing is known.
    assert_eq!(there(&claude, home()), None);
    assert_eq!(there(&claude, None), None);
    let project = dir.path().join("projects").join("C--proj");
    fs::create_dir_all(&project).unwrap();
    assert_eq!(there(&claude, home()), Some(false));
    fs::write(project.join(format!("{id}.jsonl")), "{}").unwrap();
    assert_eq!(there(&claude, home()), Some(true));

    let mut codex = entry(Agent::Codex, 1);
    assert_eq!(there(&codex, home()), Some(false));
    codex.started = true;
    codex.conversation = Some(id.clone());
    assert_eq!(there(&codex, home()), None);
    let day = dir.path().join("sessions/2026/12/19");
    fs::create_dir_all(&day).unwrap();
    assert_eq!(there(&codex, home()), Some(false));
    fs::write(day.join(format!("rollout-2026-12-19-{id}.jsonl")), "{}").unwrap();
    assert_eq!(there(&codex, home()), Some(true));
    codex.conversation = None;
    assert_eq!(there(&codex, home()), Some(true));
}

#[test]
fn codex_conversations_are_paired_only_when_there_is_no_doubt() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path().into()).unwrap();
    let wait = |id: &str, before: &[&str]| {
        lock(&store.codex).insert(
            id.into(),
            Waiting {
                folder: "/proj".into(),
                before: before.iter().map(PathBuf::from).collect(),
            },
        );
    };
    let file = |name: &str| (PathBuf::from(name), format!("id-{name}"));
    wait("a", &["old"]);
    wait("b", &["old"]);
    // Only `a` was given something to do.
    let files = [file("old"), file("one")];
    assert!(store.pair("a", &files[..1], |id| id == "a").is_empty());
    assert_eq!(
        store.pair("a", &files, |id| id == "a"),
        [("a".to_owned(), Some("id-one".to_owned()))]
    );
    // Its file is not given to the one still waiting.
    assert!(store.pair("b", &files, |_| true).is_empty());
    wait("c", &["old", "one"]);
    let files = [file("one"), file("two")];
    let mut unsure = store.pair("b", &files, |_| true);
    unsure.sort();
    assert_eq!(unsure, [("b".to_owned(), None), ("c".to_owned(), None)]);
}
