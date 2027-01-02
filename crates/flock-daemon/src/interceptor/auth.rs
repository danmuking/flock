use axum::{
    extract::{Request, State},
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};

use crate::AppState;

/// Verifies `Authorization: Bearer <token>` or `?token=<token>` when Flock access token auth is enabled.
pub(crate) async fn require_auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let Some(expected) = state.auth_token.as_deref() else {
        return next.run(req).await;
    };

    // Allow CORS preflight requests to pass through
    if req.method() == axum::http::Method::OPTIONS {
        return next.run(req).await;
    }

    // Check `Authorization: Bearer <token>` header
    if let Some(auth_header) = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(bearer) = auth_header.strip_prefix("Bearer ") {
            if bearer.trim() == expected {
                return next.run(req).await;
            }
        }
    }

    // Check `?token=<token>` query param (used by browser WebSocket connections)
    if let Some(query) = req.uri().query() {
        for pair in query.split('&') {
            if let Some(val) = pair.strip_prefix("token=") {
                if val == expected {
                    return next.run(req).await;
                }
            }
        }
    }

    (
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({
            "error": "Unauthorized: invalid or missing Flock access token"
        })),
    )
        .into_response()
}
