use serde::Serialize;

/// The single error shape every command returns (see src/data/api.ts `DbError`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbError {
    pub kind: &'static str, // db | timeout | cancelled | connection | keychain | input
    pub message: String,
    pub code: Option<String>,
    pub position: Option<usize>,
    pub detail: Option<String>,
    pub hint: Option<String>,
}

impl DbError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        DbError { kind, message: message.into(), code: None, position: None, detail: None, hint: None }
    }
    pub fn input(message: impl Into<String>) -> Self {
        Self::new("input", message)
    }
}

pub type Res<T> = Result<T, DbError>;

impl From<sqlx::Error> for DbError {
    fn from(e: sqlx::Error) -> Self {
        match e {
            sqlx::Error::Database(d) => {
                if let Some(pg) = d.try_downcast_ref::<sqlx::postgres::PgDatabaseError>() {
                    return DbError {
                        kind: if pg_connection_lost(pg.code()) { "connection" } else { "db" },
                        message: pg.message().to_string(),
                        code: Some(pg.code().to_string()),
                        position: match pg.position() {
                            Some(sqlx::postgres::PgErrorPosition::Original(p)) => Some(p),
                            _ => None,
                        },
                        detail: pg.detail().map(str::to_string),
                        hint: pg.hint().map(str::to_string),
                    };
                }
                if let Some(my) = d.try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>() {
                    return DbError { kind: if my_connection_lost(my.number()) { "connection" } else { "db" }, message: my.message().to_string(), code: Some(my.number().to_string()), position: None, detail: my.code().map(|s| format!("SQLSTATE {s}")), hint: None };
                }
                DbError { kind: "db", message: d.message().to_string(), code: d.code().map(|c| c.to_string()), position: None, detail: None, hint: None }
            }
            sqlx::Error::PoolTimedOut => DbError::new("connection", "All connections to the server are busy or unreachable (pool timed out)."),
            sqlx::Error::PoolClosed => DbError::new("connection", "This connection was closed."),
            sqlx::Error::Io(io) => DbError::new("connection", format!("Network error: {io}")),
            sqlx::Error::Tls(t) => DbError::new("connection", format!("TLS error: {t}")),
            sqlx::Error::Configuration(c) => DbError::new("input", format!("Invalid connection settings: {c}")),
            other => DbError::new("db", other.to_string()),
        }
    }
}

/// The server went away or the network failed: connection exception (class 08), shutdown and crash recovery.
fn pg_connection_lost(code: &str) -> bool {
    code.starts_with("08") || matches!(code, "57P01" | "57P02" | "57P03")
}

/// Server shutdown, aborted or killed connection, network read/write errors, and the client codes for a lost server.
fn my_connection_lost(number: u16) -> bool {
    matches!(number, 1053 | 1152 | 1158..=1161 | 1927 | 2006 | 2013)
}
