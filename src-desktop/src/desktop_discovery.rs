use crate::pinned_native_consumer::ConsumerTarget;
use std::{io::Read, time::Duration};
use tauri::{AppHandle, Manager};

const ADMISSION_PATH: &str = "/api/feature-previews/desktop-nearby/admission";

pub(crate) fn admitted(app: &AppHandle) -> bool {
    let Some(authority) = app.try_state::<crate::NativeProfileAuthority>() else {
        return false;
    };
    let Ok(store) = crate::native_http_profile_snapshot(app) else {
        return false;
    };
    let context = {
        let Ok(state) = authority.0.lock() else {
            return false;
        };
        let Ok(context) = crate::authorized_profile_context_in_store(&state, &store) else {
            return false;
        };
        context
    };
    // A host-enrolled Station is asked only over its pinned listener, under
    // the binding beside its exact credential (#6019).
    let Ok(consumer) = crate::pinned_native_consumer::for_origin(app, &context.exact_origin) else {
        return false;
    };
    if consumer.reference != context.reference {
        return false;
    }
    if crate::revalidate_native_http_profile(
        app,
        &authority,
        Some(&context.binding_id),
        &context.exact_origin,
        &context.reference,
    )
    .is_err()
    {
        return false;
    }
    ask(&consumer.target, &consumer.credential)
        && crate::native_http_profile_for_origin(
            app,
            &authority,
            Some(&context.binding_id),
            &context.exact_origin,
        )
        .is_ok()
}

/// Whether the Station at `target` admits desktop nearby browsing for this
/// credential. Anything but an explicit `enabled: true` is a refusal.
fn ask(target: &ConsumerTarget, credential: &str) -> bool {
    let Some(url) = target.url(ADMISSION_PATH) else {
        return false;
    };
    let request = ureq::http::Request::builder()
        .method("GET")
        .uri(url.as_str())
        .header("Authorization", format!("Bearer {credential}"))
        .body(Vec::new());
    let Ok(request) = request else {
        return false;
    };
    let agent = target
        .agent(crate::native_http_agent_config().timeout_global(Some(Duration::from_secs(2))));
    let Ok(mut response) = agent.run(request) else {
        return false;
    };
    if response.status().as_u16() != 200 {
        return false;
    }
    let mut body = String::new();
    if response
        .body_mut()
        .as_reader()
        .take(4097)
        .read_to_string(&mut body)
        .is_err()
        || body.len() > 4096
    {
        return false;
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&body) else {
        return false;
    };
    value.get("success").and_then(serde_json::Value::as_bool) == Some(true)
        && value
            .pointer("/data/enabled")
            .and_then(serde_json::Value::as_bool)
            == Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pinned_host::tests::{station_home, Station};
    use crate::pinned_native_consumer::tests::{
        enrolled_with_custody, pinned_target, recording_listener,
    };

    /// The admission reader against the production host (#6019). The
    /// stand-in admits only a `desktop-host` credential, so `true` means the
    /// enrolled credential reached it over the pinned listener.
    #[test]
    fn admission_is_asked_over_the_pinned_listener_and_nowhere_else() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let target = pinned_target(&enrolled, "https://127.0.0.1:1");
        assert!(ask(&target, &enrolled.credential));
        assert!(!ask(&target, "not-the-credential"));
        // The plain listener refuses the same credential.
        assert!(!ask(
            &ConsumerTarget::plain(&station.plain),
            &enrolled.credential
        ));
        // A plain listener on the pinned port hears no request.
        let (port, received) = recording_listener();
        let host = crate::pinned_host::resolve(home.path(), Some(&enrolled.pin))
            .unwrap()
            .on_port(port);
        assert!(!ask(&ConsumerTarget::pinned(host), &enrolled.credential));
        let text = String::from_utf8_lossy(&received.join().unwrap()).to_lowercase();
        assert!(!text.contains(&enrolled.credential.to_lowercase()));
        assert!(!text.contains("authorization") && !text.contains("desktop-nearby"));
    }
}
