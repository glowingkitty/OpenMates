"""A reload right after signup must not reopen the finished signup wizard."""

from backend.core.api.app.routes.auth_routes.auth_session import session_resume_path


# contract-test: supporting surface=rest_api assertions=auth.signup.current-flow
def test_session_does_not_resume_the_finished_signup_wizard():
    assert session_resume_path("/signup/one_time_codes") == "/chat/new"
    assert session_resume_path("#signup/password") == "/chat/new"


# contract-test: supporting surface=rest_api assertions=auth.signup.current-flow
def test_session_keeps_real_resume_targets():
    assert session_resume_path("9b1f3c1e-chat-id") == "9b1f3c1e-chat-id"
    assert session_resume_path("/chat/new") == "/chat/new"
    assert session_resume_path(None) is None
