use super::*;

#[test]
fn times_need_an_offset_and_are_read_in_utc() {
    assert_eq!(parse_time("1970-01-01T00:00:00Z"), Ok(0));
    assert_eq!(
        parse_time("2026-12-10T09:30:00+03:00"),
        parse_time("2026-12-10T06:30:00Z")
    );
    assert_eq!(
        parse_time("2026-12-10T06:30Z"),
        parse_time("2026-12-10T06:30:00.250Z")
    );
    assert_eq!(
        parse_time("2028-02-29T00:00:00-01:30"),
        parse_time("2028-02-29T01:30:00Z")
    );
    let at = parse_time("2026-12-10T06:30:00Z").unwrap();
    assert_eq!(crate::tasks::rfc3339(at / 1_000), "2026-12-10T06:30:00Z");
    for wrong in [
        "2026-12-10T09:30:00",
        "2026-12-10",
        "2026-02-29T00:00:00Z",
        "2026-13-01T00:00:00Z",
        "2026-12-10T24:00:00Z",
        "2026-12-10T09:30:00+3",
        "+2026-12-10T09:30:00Z",
    ] {
        assert!(parse_time(wrong).is_err(), "{wrong}");
    }
}

#[test]
fn arguments_are_named_and_typed() {
    let arguments = json!({"taskId":"a","model":null,"labels":["x"]});
    assert_eq!(text(&arguments, "taskId"), Ok(Some("a".into())));
    assert_eq!(text(&arguments, "model"), Ok(None));
    assert_eq!(text(&arguments, "effort"), Ok(None));
    assert!(text(&arguments, "labels").is_err());
    assert!(only(&arguments, &["taskId", "model", "labels"]).is_ok());
    assert_eq!(
        only(&arguments, &["taskId", "model"]),
        Err("Unknown argument labels".into())
    );
}

#[test]
fn every_tool_requires_only_properties_it_declares() {
    let tools = tools();
    let tools = tools.as_array().unwrap();
    assert_eq!(tools.len(), 8);
    for tool in tools {
        let schema = &tool["inputSchema"];
        let properties = schema["properties"].as_object().unwrap();
        for name in schema["required"].as_array().into_iter().flatten() {
            assert!(
                properties.contains_key(name.as_str().unwrap()),
                "{}: {name}",
                tool["name"]
            );
        }
    }
}
