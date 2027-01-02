// contract-test: supporting surface=sdks.rust assertions=projects.local-agents.events
use super::super::remote_files::tests::{PROJECT, host_answering};
use super::*;
use crate::work::tasks::tests::client;

fn looked_up(requests: &[String]) -> (usize, usize) {
    let count = |path: String| requests.iter().filter(|r| r.starts_with(&path)).count();
    (
        count(format!("GET /v1/projects/{PROJECT} ")),
        count(format!("GET /v1/projects/{PROJECT}/sources ")),
    )
}

/// A working agent is read several times a second, but the server allows 60
/// readings of a Project a minute: waiting those out kept the person's yes away.
#[tokio::test]
async fn following_an_agent_looks_its_project_up_once_until_a_read_is_refused() {
    let page = json!({"ok":true,"result":{"agent":"claude","working":true,"last":0,"events":[],"next":0,"more":false,"gap":false}});
    let refused = json!({"ok":false,"error":"agent_run_not_found"});
    let replies = vec![page.clone(), page.clone(), page.clone(), refused, page];
    let (api, server) = host_answering(replies, "always_ask").await;
    let mut c = client(&api);
    for read in 0..5 {
        let page = c
            .projects()
            .agent_events(PROJECT, None, "run", 0, Duration::ZERO)
            .await;
        assert_eq!(page.is_err(), read == 3, "read {read}: {:?}", page.err());
    }
    let requests = server.await.unwrap();
    assert_eq!(
        looked_up(&requests),
        (2, 2),
        "once, and again after the refusal"
    );
}
