// What an agent's statement is, and whether the connection's AI permission lets it run. Checked in the backend on
// every request, before anything reaches a server. The servers add their own guard: reads run in a read-only
// transaction (see db::run), so a statement this check misjudges still cannot write. Neither is an absolute
// boundary: a function can have side effects the lexer cannot see. Dedicated read-only database credentials are the
// strongest protection, and nothing here limits what an agent does with a terminal or other credentials.
use crate::lex;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    /// Reads rows or metadata: runs in a read-only transaction.
    Read,
    /// INSERT, UPDATE, DELETE, MERGE, REPLACE, a data-modifying WITH, SELECT … FOR UPDATE.
    Write,
    /// CREATE, ALTER, DROP, TRUNCATE, RENAME, COMMENT on schema objects.
    Schema,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Verdict {
    /// The statement's first keyword, upper case (SELECT, INSERT, CREATE…).
    pub op: String,
    pub class: Class,
}

/// A refusal: the operation as far as it could be told, and why.
#[derive(Debug, PartialEq, Eq)]
pub struct Refused {
    pub op: String,
    pub message: String,
}

/// Objects that belong to the server, not to a schema: creating or changing them is administration.
const ADMIN_OBJECTS: [&str; 14] = ["USER", "ROLE", "GROUP", "DATABASE", "EXTENSION", "SERVER", "TABLESPACE", "SUBSCRIPTION", "PUBLICATION", "SYSTEM", "LANGUAGE", "INSTANCE", "LOGFILE", "RESOURCE"];
const TX_CONTROL: [&str; 11] = ["BEGIN", "START", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE", "END", "ABORT", "XA", "PREPARE", "DEALLOCATE"];
/// Functions refused in every mode: they reach outside the statement (other sessions, the server's files and
/// configuration, other servers) or hold locks that outlive the transaction.
const PG_FUNCTIONS: [&str; 30] = [
    "pg_terminate_backend", "pg_cancel_backend", "pg_reload_conf", "pg_rotate_logfile", "pg_switch_wal", "pg_promote", "pg_create_restore_point",
    "pg_backup_start", "pg_backup_stop", "pg_start_backup", "pg_stop_backup", "pg_read_file", "pg_read_binary_file", "pg_stat_file", "set_config",
    "pg_advisory_lock", "pg_advisory_lock_shared", "pg_try_advisory_lock", "pg_try_advisory_lock_shared", "pg_advisory_unlock",
    "pg_advisory_unlock_shared", "pg_advisory_unlock_all", "pg_notify", "lo_import", "lo_export", "pg_logical_emit_message",
    "pg_import_system_collations", "pg_log_backend_memory_contexts", "pg_drop_replication_slot", "pg_file_write",
];
const PG_PREFIXES: [&str; 5] = ["pg_ls_", "pg_create_", "pg_replication_", "pg_wal_replay_", "dblink"];
const MY_FUNCTIONS: [&str; 9] = ["load_file", "get_lock", "release_lock", "release_all_locks", "sys_exec", "sys_eval", "master_pos_wait", "source_pos_wait", "wait_for_executed_gtid_set"];

fn refuse(op: &str, message: impl Into<String>) -> Refused {
    Refused { op: op.to_string(), message: message.into() }
}

/// One statement, classified, or why it is refused whatever the permission.
pub fn classify(engine: &str, sql: &str) -> Result<Verdict, Refused> {
    let my = engine == "mysql";
    let scan = lex::scan(engine, sql);
    let op = scan.first.clone();
    if op.is_empty() {
        return Err(refuse("", "There is no SQL statement to run."));
    }
    if lex::several(engine, sql) {
        return Err(refuse(&op, "One statement per request: send each statement on its own."));
    }
    if my && lex::executable(sql) {
        return Err(refuse(&op, "Executable comments (/*! … */) are refused: MySQL runs what is inside them, and that cannot be checked."));
    }
    if let Some(what) = my.then(|| lex::my_session_change(sql)).flatten() {
        return Err(refuse(&op, format!("“{what}” is refused: it changes the session, which agents share with Loupe's pool.")));
    }
    for f in lex::calls(engine, sql) {
        let name = f.name.to_ascii_lowercase();
        let bad = if my { MY_FUNCTIONS.contains(&name.as_str()) } else { PG_FUNCTIONS.contains(&name.as_str()) || PG_PREFIXES.iter().any(|p| name.starts_with(p)) };
        if bad {
            return Err(refuse(&op, format!("{name}() is refused for agents: it reaches outside the statement (other sessions, the server's files or settings, other servers, or locks that outlive the transaction).")));
        }
    }
    let class = match op.as_str() {
        "SELECT" | "VALUES" | "TABLE" | "WITH" if scan.into => return Err(refuse(&op, "SELECT … INTO is refused: it creates a table or writes a file on the server.")),
        "SELECT" | "VALUES" | "TABLE" | "WITH" if scan.dml => Class::Write,
        "SELECT" | "VALUES" | "TABLE" | "WITH" | "SHOW" => Class::Read,
        "DESCRIBE" | "DESC" if my => Class::Read,
        "EXPLAIN" => return Err(refuse(&op, "Use the explain_query tool to see a plan.")),
        "INSERT" | "UPDATE" | "DELETE" | "MERGE" => Class::Write,
        "REPLACE" if my => Class::Write,
        "CREATE" | "ALTER" | "DROP" | "TRUNCATE" | "RENAME" | "COMMENT" => {
            // The object kind follows the verb, after modifiers such as OR REPLACE, TEMPORARY or UNIQUE.
            let object = lex::words(engine, sql, 6).into_iter().skip(1).find(|w| !matches!(w.as_str(), "OR" | "REPLACE" | "TEMP" | "TEMPORARY" | "UNIQUE" | "GLOBAL" | "LOCAL" | "UNLOGGED" | "IF" | "NOT" | "EXISTS" | "DEFINER" | "ALGORITHM" | "SQL" | "SECURITY" | "ON"));
            if object.as_deref().is_some_and(|o| ADMIN_OBJECTS.contains(&o)) {
                return Err(refuse(&op, format!("{op} {} is server administration, which agents cannot run.", object.unwrap_or_default())));
            }
            Class::Schema
        }
        o if TX_CONTROL.contains(&o) => return Err(refuse(&op, format!("{o} is refused: Loupe runs each agent statement in a transaction of its own and ends it itself."))),
        "SET" | "RESET" | "DISCARD" | "USE" => return Err(refuse(&op, format!("{op} is refused: it changes the session, which agents share with Loupe's pool."))),
        "" => unreachable!(),
        o => return Err(refuse(&op, format!("{o} is not available to agents: they can read, change data, and change schema objects where the connection allows it."))),
    };
    Ok(Verdict { op, class })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn class(engine: &str, sql: &str) -> Result<Class, String> {
        classify(engine, sql).map(|v| v.class).map_err(|r| r.message)
    }

    #[test]
    fn reads() {
        for e in ["postgres", "mysql"] {
            assert_eq!(class(e, "select * from t"), Ok(Class::Read));
            assert_eq!(class(e, "  -- note\n with x as (select 1) select * from x;"), Ok(Class::Read));
            assert_eq!(class(e, "(select 1) union (select 2)"), Ok(Class::Read));
            assert_eq!(class(e, "show tables"), Ok(Class::Read));
            assert_eq!(class(e, "select 'insert into t' as s"), Ok(Class::Read));
        }
        assert_eq!(class("mysql", "describe orders"), Ok(Class::Read));
        assert_eq!(class("postgres", "table candidates"), Ok(Class::Read));
    }

    #[test]
    fn writes_and_schema() {
        assert_eq!(class("postgres", "insert into t values (1)"), Ok(Class::Write));
        assert_eq!(class("postgres", "with d as (delete from t returning *) select * from d"), Ok(Class::Write));
        assert_eq!(class("postgres", "select * from t for update"), Ok(Class::Write));
        assert_eq!(class("mysql", "replace into t values (1)"), Ok(Class::Write));
        assert_eq!(class("postgres", "merge into t using s on true when matched then do nothing"), Ok(Class::Write));
        assert_eq!(class("postgres", "create table t (id int)"), Ok(Class::Schema));
        assert_eq!(class("postgres", "create or replace view v as select 1"), Ok(Class::Schema));
        assert_eq!(class("mysql", "truncate table t"), Ok(Class::Schema));
        assert_eq!(class("mysql", "drop table if exists t"), Ok(Class::Schema));
    }

    #[test]
    fn refusals() {
        let refused = |e: &str, sql: &str| assert!(class(e, sql).is_err(), "{e}: {sql} was not refused");
        for e in ["postgres", "mysql"] {
            refused(e, "");
            refused(e, "-- only a comment");
            refused(e, "select 1; select 2");
            refused(e, "select 1; drop table t");
            refused(e, "begin");
            refused(e, "commit");
            refused(e, "rollback");
            refused(e, "savepoint a");
            refused(e, "set autocommit = 1");
            refused(e, "grant select on t to bob");
            refused(e, "create user bob");
            refused(e, "drop database shop");
            refused(e, "create role r");
            refused(e, "lock tables t write");
            refused(e, "explain select 1");
            refused(e, "call proc()");
            refused(e, "select * into t2 from t");
        }
        refused("postgres", "copy t to program 'rm -rf /'");
        refused("postgres", "do $$ begin delete from t; end $$");
        refused("postgres", "start transaction read write");
        refused("postgres", "select pg_terminate_backend(123)");
        refused("postgres", "select pg_catalog.set_config('default_transaction_read_only', 'off', false)");
        refused("postgres", "select * from dblink('host=x', 'delete from t') as t(a int)");
        refused("postgres", "select pg_advisory_lock(1)");
        refused("postgres", "select pg_read_file('/etc/passwd')");
        refused("postgres", "select * from pg_ls_dir('.')");
        refused("postgres", "alter system set work_mem = '1GB'");
        refused("postgres", "create extension dblink");
        refused("postgres", "vacuum t");
        refused("postgres", "listen x");
        refused("mysql", "select load_file('/etc/passwd')");
        refused("mysql", "select get_lock('x', 10)");
        refused("mysql", "select 1 /*!, (select sleep(1)) */");
        refused("mysql", "select * from t into outfile '/tmp/x'");
        refused("mysql", "kill 12");
        refused("mysql", "flush tables");
        refused("mysql", "use other");
        refused("mysql", "handler t open");
        refused("mysql", "load data infile '/tmp/x' into table t");
        refused("mysql", "install plugin x soname 'y'");
    }

    #[test]
    fn hidden_in_strings_and_comments_is_not_a_call() {
        assert_eq!(class("postgres", "select 'pg_terminate_backend(1)' /* set_config( */"), Ok(Class::Read));
        assert_eq!(class("mysql", "select `load_file` from t"), Ok(Class::Read));
    }

    #[test]
    fn session_changes_on_mysql_only() {
        for sql in ["select @x := 1", "select 1 into @x", "SET @x = 1", "update t set a = (@x := 1)"] {
            assert!(class("mysql", sql).is_err_and(|m| m.contains("changes the session")), "{sql}");
        }
        assert_eq!(class("mysql", "select @x, ':=' from t where a = @x"), Ok(Class::Read));
        // PostgreSQL: `:=` is named-argument notation.
        assert_eq!(class("postgres", "select make_interval(days := 1)"), Ok(Class::Read));
    }
}
