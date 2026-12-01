//! Bounded UTF-8 JSON lines over the parent process's private pipes.
use crate::{engine::Engine, models::HelperError};
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};

pub const MAX_LINE_BYTES: usize = 65_536;

/// Process a connection until EOF or an oversized frame. The byte limit applies
/// before UTF-8/JSON decoding; a partial oversized frame is never a new command.
pub fn serve<R: BufRead, W: Write>(
    mut reader: R,
    mut writer: W,
    engine: &mut Engine,
) -> io::Result<i32> {
    let mut line = Vec::with_capacity(MAX_LINE_BYTES + 1);
    loop {
        line.clear();
        let count = (&mut reader)
            .take((MAX_LINE_BYTES + 1) as u64)
            .read_until(b'\n', &mut line)?;
        if count == 0 {
            return Ok(0);
        }
        let oversized = line.len() > MAX_LINE_BYTES;
        let response = if oversized {
            failure(
                Value::Null,
                HelperError::new(
                    "REQUEST_TOO_LARGE",
                    "The request exceeded the local protocol size limit.",
                ),
            )
        } else {
            respond(&line, engine)
        };
        serde_json::to_writer(&mut writer, &response).map_err(io::Error::other)?;
        writer.write_all(b"\n")?;
        writer.flush()?;
        if oversized {
            return Ok(2);
        }
    }
}

fn respond(line: &[u8], engine: &mut Engine) -> Value {
    // Parsing from bytes rejects invalid UTF-8 before any engine method runs.
    let request: Value = match serde_json::from_slice(line) {
        Ok(value) => value,
        Err(_) => {
            return failure(
                Value::Null,
                HelperError::new("INVALID_JSON", "Request is not valid UTF-8 JSON."),
            )
        }
    };
    if !request.is_object() {
        return failure(
            Value::Null,
            HelperError::new("INVALID_REQUEST", "Request must be a JSON object."),
        );
    }
    let Some(id) = request
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| (1..=128).contains(&id.chars().count()))
    else {
        return failure(
            Value::Null,
            HelperError::new(
                "INVALID_REQUEST",
                "Request ID must be a non-empty string of at most 128 characters.",
            ),
        );
    };
    let Some(method) = request.get("method").and_then(Value::as_str) else {
        return failure(
            json!(id),
            HelperError::new("INVALID_REQUEST", "A helper method is required."),
        );
    };
    let default_params = json!({});
    let params = request.get("params").unwrap_or(&default_params);
    match engine.handle(method, params) {
        Ok(result) => json!({"id": id, "ok": true, "result": result}),
        Err(error) => failure(json!(id), error),
    }
}

fn failure(id: Value, error: HelperError) -> Value {
    json!({"id": id, "ok": false, "error": {"code": error.code, "message": error.message}})
}
