// The structural diff behind the Schema Drift Explorer: match objects across two snapshots, normalize only what is
// provably not meaningful, and say "uncertain" where equivalence cannot be established.
//
// What is normalized: whitespace between tokens (never inside literals or quoted names), the target schema's name
// where schemas are compared under different names, PostgreSQL quoting of plain lower-case names, MySQL integer
// display widths, the order of sets (EXTRA attributes, property lists), and the names of indexes and constraints when
// their structure matches. What is not: identifier case, collations, types, enum order, expression text. When two
// expressions differ but agree once casts, parentheses, quotes and case are set aside, the row is "uncertain".
use super::{Change, ColumnSnap, ConstraintSnap, EnumSnap, IndexKey, IndexSnap, Item, Prop, Row, SchemaSnap, SeqSnap, Snapshot, Status, TableSnap, ViewSnap};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

/* Text normalization ------------------------------------------------------------------------------------------- */

#[derive(Debug, Clone, PartialEq)]
enum T {
    Lit(String),
    /// A quoted name: quote character and the text inside (quotes still doubled).
    Qid(char, String),
    Word(String),
    Ws,
    Sym(char),
}

fn tokens(s: &str, mysql: bool) -> Vec<T> {
    let c: Vec<char> = s.chars().collect();
    let (mut out, mut i) = (vec![], 0);
    while i < c.len() {
        let ch = c[i];
        if ch.is_whitespace() {
            while i < c.len() && c[i].is_whitespace() {
                i += 1;
            }
            out.push(T::Ws);
        } else if ch == '\'' {
            let start = i;
            i += 1;
            while i < c.len() {
                // A backslash escape (MySQL) or a doubled quote: two characters, still inside the literal.
                if (mysql && c[i] == '\\') || (c[i] == '\'' && c.get(i + 1) == Some(&'\'')) {
                    i += 2;
                } else if c[i] == '\'' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            out.push(T::Lit(c[start..i.min(c.len())].iter().collect()));
        } else if ch == '"' || ch == '`' {
            let start = i + 1;
            i += 1;
            while i < c.len() && !(c[i] == ch && c.get(i + 1) != Some(&ch)) {
                i += if c[i] == ch { 2 } else { 1 };
            }
            out.push(T::Qid(ch, c[start..i.min(c.len())].iter().collect()));
            i += 1;
        } else if ch.is_alphanumeric() || ch == '_' || ch == '$' {
            let start = i;
            while i < c.len() && (c[i].is_alphanumeric() || c[i] == '_' || c[i] == '$') {
                i += 1;
            }
            out.push(T::Word(c[start..i].iter().collect()));
        } else {
            out.push(T::Sym(ch));
            i += 1;
        }
    }
    out
}

const PG_RESERVED: [&str; 40] = [
    "all", "and", "any", "as", "asc", "case", "check", "column", "constraint", "create", "default", "desc", "distinct", "do", "else", "end", "false", "for", "foreign", "from", "grant", "group", "having", "in", "is", "limit", "not", "null", "offset", "on", "or", "order", "primary", "references", "select", "table", "then", "true", "user", "where",
];

fn wordish(t: &T) -> bool {
    matches!(t, T::Lit(_) | T::Qid(..) | T::Word(_))
}

/// A name, not a number: `1.5` is not a qualified name.
fn is_name(t: &T) -> bool {
    matches!(t, T::Qid(..)) || matches!(t, T::Word(w) if !w.starts_with(|c: char| c.is_ascii_digit()))
}

fn render(ts: &[T]) -> String {
    let mut out = String::new();
    for (i, t) in ts.iter().enumerate() {
        match t {
            // A space stays only where removing it would join two tokens.
            T::Ws => {
                let (a, b) = (i.checked_sub(1).and_then(|j| ts.get(j)), ts.get(i + 1));
                if let (Some(a), Some(b)) = (a, b) {
                    if (wordish(a) && wordish(b)) || (matches!(a, T::Sym(_)) && matches!(b, T::Sym(_))) {
                        out.push(' ');
                    }
                }
            }
            T::Lit(s) | T::Word(s) => out.push_str(s),
            T::Qid(q, s) => {
                out.push(*q);
                out.push_str(s);
                out.push(*q);
            }
            T::Sym(c) => out.push(*c),
        }
    }
    out
}

/// How texts from the two sides are made comparable.
struct Norm {
    mysql: bool,
    /// (target schema, source schema) where the names differ.
    rename: Vec<(String, String)>,
}

impl Norm {
    /// Whitespace, the target's schema names, and (PostgreSQL) quotes around plain lower-case names.
    fn strict(&self, s: &str, target: bool) -> String {
        let mut ts = tokens(s, self.mysql);
        for i in 0..ts.len() {
            if target && matches!(ts.get(i + 1), Some(T::Sym('.'))) {
                let name = match &ts[i] {
                    T::Word(w) => Some(w.clone()),
                    T::Qid(_, q) => Some(q.clone()),
                    _ => None,
                };
                if let Some((_, src)) = name.and_then(|n| self.rename.iter().find(|(t, _)| *t == n)) {
                    ts[i] = match &ts[i] {
                        T::Qid(q, _) => T::Qid(*q, src.clone()),
                        _ => T::Word(src.clone()),
                    };
                }
            }
            // 'schema.name'::regclass names a relation, not data: its schema is mapped like any qualifier.
            if target && matches!((ts.get(i + 1), ts.get(i + 2), ts.get(i + 3)), (Some(T::Sym(':')), Some(T::Sym(':')), Some(T::Word(w))) if w == "regclass") {
                if let T::Lit(l) = &ts[i] {
                    if let Some((t, src)) = self.rename.iter().find(|(t, _)| l.starts_with(&format!("'{t}.")) || l.starts_with(&format!("'\"{t}\"."))) {
                        ts[i] = T::Lit(l.replacen(t.as_str(), src, 1));
                    }
                }
            }
            if !self.mysql {
                if let T::Qid('"', q) = &ts[i] {
                    let plain = q.chars().next().is_some_and(|c| c.is_ascii_lowercase() || c == '_') && q.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') && !PG_RESERVED.contains(&q.as_str());
                    if plain {
                        ts[i] = T::Word(q.clone());
                    }
                }
            }
        }
        render(&ts)
    }

    /// Strict, then without casts, parentheses, quotes, charset introducers and case: only ever used to downgrade a
    /// difference to "uncertain", never to call two texts equal.
    fn loose(&self, s: &str, target: bool) -> String {
        let ts = tokens(&self.strict(s, target), self.mysql);
        let mut out = vec![];
        let mut i = 0;
        while i < ts.len() {
            match &ts[i] {
                T::Sym(':') if matches!(ts.get(i + 1), Some(T::Sym(':'))) => {
                    i += 2;
                    // The type: words (possibly several, e.g. character varying), a (n[, m]) modifier, [] suffixes.
                    while matches!(ts.get(i), Some(T::Word(_) | T::Ws | T::Qid(..))) {
                        i += 1;
                    }
                    if matches!(ts.get(i), Some(T::Sym('('))) {
                        let mut j = i + 1;
                        while matches!(ts.get(j), Some(T::Word(w)) if w.chars().all(|c| c.is_ascii_digit())) || matches!(ts.get(j), Some(T::Sym(',') | T::Ws)) {
                            j += 1;
                        }
                        if matches!(ts.get(j), Some(T::Sym(')'))) {
                            i = j + 1;
                        }
                    }
                    while matches!(ts.get(i), Some(T::Sym('['))) && matches!(ts.get(i + 1), Some(T::Sym(']'))) {
                        i += 2;
                    }
                    continue;
                }
                T::Word(w) if w.starts_with('_') && matches!(ts.get(i + 1), Some(T::Lit(_))) => {}
                // A qualifier (`users.id` vs `id`): PostgreSQL 16 stopped printing redundant ones in view definitions.
                _ if is_name(&ts[i]) && matches!(ts.get(i + 1), Some(T::Sym('.'))) && ts.get(i + 2).is_some_and(is_name) => {
                    i += 2;
                    continue;
                }
                T::Sym('(' | ')') | T::Ws => {}
                T::Word(w) => out.push(T::Word(w.to_lowercase())),
                T::Qid(_, q) => out.push(T::Word(q.to_lowercase())),
                t => out.push(t.clone()),
            }
            i += 1;
        }
        render(&out)
    }

    /// MySQL integer display widths (`int(11)`) carry no meaning since 8.0.19, except `tinyint(1)`, which client
    /// libraries read as a boolean.
    fn data_type(&self, t: &str) -> String {
        if !self.mysql {
            return t.to_string();
        }
        for base in ["tinyint", "smallint", "mediumint", "bigint", "int"] {
            if let Some(rest) = t.strip_prefix(base).and_then(|r| r.strip_prefix('(')) {
                if let Some((n, after)) = rest.split_once(')') {
                    if n.chars().all(|c| c.is_ascii_digit()) && !(base == "tinyint" && n == "1") {
                        return format!("{base}{after}");
                    }
                }
            }
        }
        t.to_string()
    }

    fn schema(&self, s: &str) -> String {
        self.rename.iter().find(|(t, _)| t == s).map(|(_, src)| src.clone()).unwrap_or_else(|| s.to_string())
    }
}

/* Rows --------------------------------------------------------------------------------------------------------- */

/// How one property is compared.
#[derive(Clone, Copy)]
enum How {
    Exact,
    /// An expression: strict normalization decides; agreement after loose normalization makes it uncertain.
    Expr,
    Info,
}

struct Rows<'a> {
    n: &'a Norm,
    rows: Vec<Row>,
    notes: Vec<String>,
}

const LOOSE_NOTE: &str = "Some definitions differ only in casts, parentheses, quoting, letter case or table qualifiers (`users.id` against `id`), which the catalogs render differently across server versions. The comparison cannot prove they are equivalent.";

impl<'a> Rows<'a> {
    fn new(n: &'a Norm) -> Self {
        Rows { n, rows: vec![], notes: vec![] }
    }
    fn add(&mut self, prop: &str, a: Option<String>, b: Option<String>, how: How) {
        let change = match (&a, &b, how) {
            (_, _, How::Info) => Change::Info,
            (Some(x), Some(y), How::Expr) => {
                if self.n.strict(x, false) == self.n.strict(y, true) {
                    Change::Same
                } else if self.n.loose(x, false) == self.n.loose(y, true) {
                    if !self.notes.iter().any(|n| n == LOOSE_NOTE) {
                        self.notes.push(LOOSE_NOTE.into());
                    }
                    Change::Uncertain
                } else {
                    Change::Changed
                }
            }
            (x, y, _) => {
                if x == y {
                    Change::Same
                } else {
                    Change::Changed
                }
            }
        };
        self.rows.push(Row { prop: prop.into(), source: a, target: b, change });
    }
    /// Property lists by key, in the source's order then the target's extra keys.
    fn props(&mut self, a: Option<&[Prop]>, b: Option<&[Prop]>) {
        let mut keys: Vec<&String> = a.unwrap_or_default().iter().map(|p| &p.key).collect();
        for p in b.unwrap_or_default() {
            if !keys.contains(&&p.key) {
                keys.push(&p.key);
            }
        }
        for k in keys {
            let pa = a.and_then(|v| v.iter().find(|p| &p.key == k));
            let pb = b.and_then(|v| v.iter().find(|p| &p.key == k));
            let info = pa.or(pb).is_some_and(|p| p.info);
            self.add(k, pa.map(|p| p.value.clone()), pb.map(|p| p.value.clone()), if info { How::Info } else { How::Exact });
        }
    }
}

fn yn(b: bool) -> String {
    if b { "YES" } else { "NO" }.into()
}
fn opt_list(v: &[String]) -> Option<String> {
    (!v.is_empty()).then(|| v.join(", "))
}

fn status_of(rows: &[Row]) -> Status {
    if rows.iter().any(|r| r.change == Change::Changed) {
        Status::Modified
    } else if rows.iter().any(|r| r.change == Change::Uncertain) {
        Status::Uncertain
    } else {
        Status::Same
    }
}

fn to_json<S: Serialize>(o: Option<&S>) -> Option<Value> {
    o.and_then(|x| serde_json::to_value(x).ok())
}

/* Per-kind rows --------------------------------------------------------------------------------------------------- */

fn column_rows(r: &mut Rows, a: Option<&ColumnSnap>, b: Option<&ColumnSnap>) {
    let ty = |c: &ColumnSnap, n: &Norm| n.data_type(&c.data_type);
    let (ta, tb) = (a.map(|c| ty(c, r.n)), b.map(|c| ty(c, r.n)));
    if let (Some(x), Some(y)) = (a, b) {
        if ta == tb && x.data_type != y.data_type {
            r.notes.push(format!("The types read `{}` and `{}`: MySQL 8.0.19 and later no longer show integer display widths, which never affected the values stored.", x.data_type, y.data_type));
        }
    }
    r.rows.push(Row {
        prop: "Type".into(),
        source: a.map(|c| c.data_type.clone()),
        target: b.map(|c| c.data_type.clone()),
        change: if ta == tb { Change::Same } else { Change::Changed },
    });
    r.add("Nullable", a.map(|c| yn(c.nullable)), b.map(|c| yn(c.nullable)), How::Exact);
    r.add("Default", a.and_then(|c| c.default.clone()), b.and_then(|c| c.default.clone()), How::Expr);
    r.add("Identity", a.and_then(|c| c.identity.clone()), b.and_then(|c| c.identity.clone()), How::Exact);
    let gen = |c: &ColumnSnap| c.generated.as_ref().map(|g| format!("{} {}", if g.stored { "STORED" } else { "VIRTUAL" }, g.expr));
    r.add("Generated", a.and_then(gen), b.and_then(gen), How::Expr);
    r.add("Collation", a.and_then(|c| c.collation.clone()), b.and_then(|c| c.collation.clone()), How::Exact);
    r.add("Charset", a.and_then(|c| c.charset.clone()), b.and_then(|c| c.charset.clone()), How::Exact);
    let extra = |c: &ColumnSnap| {
        let set: BTreeSet<&String> = c.extra.iter().collect();
        opt_list(&set.into_iter().cloned().collect::<Vec<_>>())
    };
    r.add("Extra", a.and_then(extra), b.and_then(extra), How::Exact);
    let et = |c: &ColumnSnap, target: bool, n: &Norm| c.enum_type.as_ref().map(|e| if target { n.strict(e, true) } else { e.clone() });
    let (ea, eb) = (a.and_then(|c| et(c, false, r.n)), b.and_then(|c| et(c, true, r.n)));
    let change = if ea == eb { Change::Same } else { Change::Changed };
    r.rows.push(Row { prop: "Enum type".into(), source: a.and_then(|c| c.enum_type.clone()), target: b.and_then(|c| c.enum_type.clone()), change });
    r.add("Position", a.map(|c| c.position.to_string()), b.map(|c| c.position.to_string()), How::Info);
    if let (Some(x), Some(y)) = (a, b) {
        if x.position != y.position {
            r.notes.push(format!("The column is at position {} in one and {} in the other. Order matters only to `SELECT *` and INSERTs without a column list, so it is not counted as a difference.", x.position, y.position));
        }
    }
}

fn key_text(k: &IndexKey) -> String {
    let mut s = if k.column || k.expr.starts_with('(') { k.expr.clone() } else { format!("({})", k.expr) };
    if let Some(p) = k.prefix {
        s.push_str(&format!("({p})"));
    }
    if let Some(c) = &k.collation {
        s.push_str(&format!(" COLLATE {c}"));
    }
    if let Some(o) = &k.opclass {
        s.push_str(&format!(" {o}"));
    }
    if k.desc {
        s.push_str(" DESC");
    }
    match k.nulls_first {
        Some(true) => s.push_str(" NULLS FIRST"),
        Some(false) => s.push_str(" NULLS LAST"),
        None => {}
    }
    s
}
fn keys_text(i: &IndexSnap) -> String {
    i.keys.iter().map(key_text).collect::<Vec<_>>().join(", ")
}

fn index_sig(n: &Norm, i: &IndexSnap, target: bool) -> String {
    let keys: Vec<String> = i.keys.iter().map(|k| n.strict(&key_text(k), target)).collect();
    format!("{}|{}|{}|{}|{}|{}", i.unique, i.method, keys.join(","), i.include.join(","), i.predicate.as_deref().map(|p| n.strict(p, target)).unwrap_or_default(), i.nulls_not_distinct)
}

fn index_rows(r: &mut Rows, a: Option<&IndexSnap>, b: Option<&IndexSnap>) {
    let named = a.zip(b).is_some_and(|(x, y)| x.name != y.name);
    r.add("Name", a.map(|i| i.name.clone()), b.map(|i| i.name.clone()), if named { How::Info } else { How::Exact });
    r.add("Unique", a.map(|i| yn(i.unique)), b.map(|i| yn(i.unique)), How::Exact);
    r.add("Method", a.map(|i| i.method.clone()), b.map(|i| i.method.clone()), How::Exact);
    r.add("Keys", a.map(keys_text), b.map(keys_text), How::Expr);
    r.add("Include", a.and_then(|i| opt_list(&i.include)), b.and_then(|i| opt_list(&i.include)), How::Exact);
    r.add("Predicate", a.and_then(|i| i.predicate.clone()), b.and_then(|i| i.predicate.clone()), How::Expr);
    r.add("Nulls not distinct", a.map(|i| yn(i.nulls_not_distinct)), b.map(|i| yn(i.nulls_not_distinct)), How::Exact);
    r.add("Visible", a.map(|i| yn(i.visible)), b.map(|i| yn(i.visible)), How::Exact);
}

fn refs_text(n: &Norm, c: &ConstraintSnap, target: bool) -> Option<String> {
    c.references.as_ref().map(|f| format!("{}.{} ({})", if target { n.schema(&f.schema) } else { f.schema.clone() }, f.table, f.columns.join(", ")))
}

fn constraint_sig(n: &Norm, c: &ConstraintSnap, target: bool) -> String {
    let f = c.references.as_ref().map(|f| format!("{}|{}|{}|{}", f.on_update, f.on_delete, f.match_type, refs_text(n, c, target).unwrap_or_default())).unwrap_or_default();
    format!("{}|{}|{}|{}|{:?}|{}", c.kind, c.columns.join(","), f, c.check.as_deref().map(|x| n.strict(x, target)).unwrap_or_default(), c.deferrable, c.nulls_not_distinct)
}

fn constraint_rows(r: &mut Rows, a: Option<&ConstraintSnap>, b: Option<&ConstraintSnap>) {
    let named = a.zip(b).is_some_and(|(x, y)| x.name != y.name);
    r.add("Name", a.map(|c| c.name.clone()), b.map(|c| c.name.clone()), if named { How::Info } else { How::Exact });
    r.add("Kind", a.map(|c| c.kind.to_string()), b.map(|c| c.kind.to_string()), How::Exact);
    r.add("Columns", a.and_then(|c| opt_list(&c.columns)), b.and_then(|c| opt_list(&c.columns)), How::Exact);
    let n = r.n;
    let (ra, rb) = (a.and_then(|c| refs_text(n, c, false)), b.and_then(|c| refs_text(n, c, true)));
    r.rows.push(Row { prop: "References".into(), source: a.and_then(|c| refs_text(n, c, false)), target: b.and_then(|c| refs_text(n, c, false)), change: if ra == rb { Change::Same } else { Change::Changed } });
    r.add("On update", a.and_then(|c| c.references.as_ref().map(|f| f.on_update.clone())), b.and_then(|c| c.references.as_ref().map(|f| f.on_update.clone())), How::Exact);
    r.add("On delete", a.and_then(|c| c.references.as_ref().map(|f| f.on_delete.clone())), b.and_then(|c| c.references.as_ref().map(|f| f.on_delete.clone())), How::Exact);
    r.add("Match", a.and_then(|c| c.references.as_ref().map(|f| f.match_type.clone())), b.and_then(|c| c.references.as_ref().map(|f| f.match_type.clone())), How::Exact);
    r.add("Check", a.and_then(|c| c.check.clone()), b.and_then(|c| c.check.clone()), How::Expr);
    r.add("Deferrable", a.and_then(|c| c.deferrable.clone()), b.and_then(|c| c.deferrable.clone()), How::Exact);
    r.add("Validated", a.map(|c| yn(c.validated)), b.map(|c| yn(c.validated)), How::Exact);
    r.add("Enforced", a.map(|c| yn(c.enforced)), b.map(|c| yn(c.enforced)), How::Exact);
    r.add("Nulls not distinct", a.map(|c| yn(c.nulls_not_distinct)), b.map(|c| yn(c.nulls_not_distinct)), How::Exact);
}

fn view_rows(r: &mut Rows, a: Option<&ViewSnap>, b: Option<&ViewSnap>) {
    r.add("Materialized", a.map(|v| yn(v.materialized)), b.map(|v| yn(v.materialized)), How::Exact);
    let (da, db) = (a.map(|v| v.definition.clone()), b.map(|v| v.definition.clone()));
    if matches!((&da, &db), (Some(None), _) | (_, Some(None))) {
        // Present but unreadable on one side: never a difference, never the same.
        r.rows.push(Row { prop: "Definition".into(), source: da.flatten(), target: db.flatten(), change: if a.is_some() && b.is_some() { Change::Uncertain } else { Change::Same } });
        r.notes.push("The view's definition could not be read on one side (MySQL shows it only with the SHOW VIEW privilege), so it cannot be compared.".into());
    } else {
        r.add("Definition", da.flatten(), db.flatten(), How::Expr);
    }
    r.add("Columns", a.and_then(|v| opt_list(&v.columns)), b.and_then(|v| opt_list(&v.columns)), How::Exact);
    r.props(a.map(|v| v.props.as_slice()), b.map(|v| v.props.as_slice()));
}

fn enum_rows(r: &mut Rows, a: Option<&EnumSnap>, b: Option<&EnumSnap>) {
    r.add("Values", a.map(|e| e.values.join(", ")), b.map(|e| e.values.join(", ")), How::Exact);
    if let (Some(x), Some(y)) = (a, b) {
        let (sa, sb): (BTreeSet<&String>, BTreeSet<&String>) = (x.values.iter().collect(), y.values.iter().collect());
        if sa == sb && x.values != y.values {
            r.notes.push("Both have the same values in a different order. Enum values compare and sort by their declared order, so `ORDER BY` and `<`/`>` on this type behave differently.".into());
        }
    }
}

fn seq_rows(r: &mut Rows, a: Option<&SeqSnap>, b: Option<&SeqSnap>) {
    r.add("Type", a.map(|q| q.data_type.clone()), b.map(|q| q.data_type.clone()), How::Exact);
    r.add("Start", a.map(|q| q.start.clone()), b.map(|q| q.start.clone()), How::Exact);
    r.add("Increment", a.map(|q| q.increment.clone()), b.map(|q| q.increment.clone()), How::Exact);
    r.add("Min", a.map(|q| q.min.clone()), b.map(|q| q.min.clone()), How::Exact);
    r.add("Max", a.map(|q| q.max.clone()), b.map(|q| q.max.clone()), How::Exact);
    r.add("Cache", a.map(|q| q.cache.clone()), b.map(|q| q.cache.clone()), How::Exact);
    r.add("Cycle", a.map(|q| yn(q.cycle)), b.map(|q| yn(q.cycle)), How::Exact);
    let owner = |q: &SeqSnap| q.owned_by.as_ref().map(|o| if q.identity { format!("{o} (identity)") } else { o.clone() });
    r.add("Owned by", a.and_then(owner), b.and_then(owner), How::Exact);
}

/* Assembly -------------------------------------------------------------------------------------------------------- */

struct Out<'a> {
    n: &'a Norm,
    items: Vec<Item>,
}

/// Which side lacks an object, and whether that side could see everything.
struct Vis<'a> {
    a: &'a SchemaSnap,
    b: &'a SchemaSnap,
}

impl Vis<'_> {
    /// Status for an object present on one side only: added/removed, or uncertain when the other side may hide it.
    fn one_sided(&self, in_source: bool, notes: &mut Vec<String>, src_name: &str, dst_name: &str) -> Status {
        let missing = if in_source { self.b } else { self.a };
        if !missing.complete {
            notes.push(format!("Not found in {}, but that side could not see every object: {} It may exist.", if in_source { dst_name } else { src_name }, missing.reason.clone().unwrap_or_default()));
            return Status::Uncertain;
        }
        if in_source {
            Status::Added
        } else {
            Status::Removed
        }
    }
}

/// Names from both sides: the source's in sorted order, then the target's own.
fn names<'a>(a: impl Iterator<Item = &'a String>, b: impl Iterator<Item = &'a String>) -> Vec<String> {
    let mut s: BTreeSet<String> = a.cloned().collect();
    s.extend(b.cloned());
    s.into_iter().collect()
}

impl<'a> Out<'a> {
    #[allow(clippy::too_many_arguments)]
    fn push(&mut self, id: String, parent: Option<String>, kind: &'static str, schema: &str, table: Option<&str>, name: &str, target_name: Option<String>, status: Status, rows: Vec<Row>, notes: Vec<String>, source: Option<Value>, target: Option<Value>) {
        self.items.push(Item { id, parent, kind, schema: schema.into(), table: table.map(Into::into), name: name.into(), target_name, status, rows, notes, source, target });
    }

    /// Indexes or constraints of one matched table: by structure first (names may differ), then primary keys, then
    /// by name; what is left is on one side only.
    #[allow(clippy::too_many_arguments)]
    fn pair<O: Serialize>(&mut self, vis: &Vis, schema: &str, table: &str, prefix: char, kind: &'static str, a: &[O], b: &[O], name: impl Fn(&O) -> &str, sig: impl Fn(&O, bool) -> String, pk: impl Fn(&O) -> bool, rows: impl Fn(&mut Rows, Option<&O>, Option<&O>), names: (&str, &str)) -> Vec<Status> {
        let mut used_b = vec![false; b.len()];
        let mut pairs: Vec<(Option<usize>, Option<usize>, bool)> = vec![];
        let mut used_a = vec![false; a.len()];
        // Same structure; with several candidates the one with the same name wins.
        let mut by_sig: HashMap<String, Vec<usize>> = HashMap::new();
        for (j, o) in b.iter().enumerate() {
            by_sig.entry(sig(o, true)).or_default().push(j);
        }
        for (i, o) in a.iter().enumerate() {
            if let Some(c) = by_sig.get_mut(&sig(o, false)) {
                let pick = c.iter().position(|&j| name(&b[j]) == name(o)).unwrap_or(0);
                if !c.is_empty() {
                    let j = c.remove(pick);
                    used_a[i] = true;
                    used_b[j] = true;
                    pairs.push((Some(i), Some(j), true));
                }
            }
        }
        for i in 0..a.len() {
            if used_a[i] {
                continue;
            }
            let hit = (0..b.len()).find(|&j| !used_b[j] && ((pk(&a[i]) && pk(&b[j])) || name(&a[i]) == name(&b[j])));
            if let Some(j) = hit {
                used_a[i] = true;
                used_b[j] = true;
                pairs.push((Some(i), Some(j), false));
            }
        }
        pairs.extend((0..a.len()).filter(|&i| !used_a[i]).map(|i| (Some(i), None, false)));
        pairs.extend((0..b.len()).filter(|&j| !used_b[j]).map(|j| (None, Some(j), false)));
        pairs.sort_by(|x, y| {
            let n = |p: &(Option<usize>, Option<usize>, bool)| p.0.map(|i| name(&a[i]).to_string()).or_else(|| p.1.map(|j| name(&b[j]).to_string())).unwrap_or_default();
            n(x).cmp(&n(y))
        });
        let mut statuses = vec![];
        for (i, j, by_structure) in pairs {
            let (oa, ob) = (i.map(|i| &a[i]), j.map(|j| &b[j]));
            let mut r = Rows::new(self.n);
            rows(&mut r, oa, ob);
            let nm = oa.map(&name).or(ob.map(&name)).unwrap_or_default().to_string();
            let target_name = oa.zip(ob).and_then(|(x, y)| (name(x) != name(y)).then(|| name(y).to_string()));
            if by_structure && target_name.is_some() {
                r.notes.push("Same structure under different names. Names are often generated by the database or a migration tool, so this is not counted as a difference.".into());
            }
            let status = match (oa, ob) {
                (Some(_), Some(_)) => status_of(&r.rows),
                (Some(_), None) => vis.one_sided(true, &mut r.notes, names.0, names.1),
                _ => vis.one_sided(false, &mut r.notes, names.0, names.1),
            };
            statuses.push(status);
            let id = format!("{prefix}:{schema}.{table}.{nm}");
            self.push(id, Some(format!("t:{schema}.{table}")), kind, schema, Some(table), &nm, target_name, status, r.rows, r.notes, to_json(oa), to_json(ob));
        }
        statuses
    }
}

/// Compare `target` against `source` for each (source schema, target schema) pair.
pub fn compare(source: &Snapshot, target: &Snapshot, pairs: &[(String, String)]) -> Vec<Item> {
    let n = Norm { mysql: source.engine == "mysql", rename: pairs.iter().filter(|(a, b)| a != b).map(|(a, b)| (b.clone(), a.clone())).collect() };
    let mut out = Out { n: &n, items: vec![] };
    let empty = SchemaSnap { complete: true, ..Default::default() };
    let side_names = ("the source", "the target");
    for (sa, sb) in pairs {
        let a = source.schemas.iter().find(|s| &s.name == sa).unwrap_or(&empty);
        let b = target.schemas.iter().find(|s| &s.name == sb).unwrap_or(&empty);
        let vis = Vis { a, b };
        let sid = format!("s:{sa}");
        let at = out.items.len();
        // The schema itself: present, and its properties.
        let mut r = Rows::new(&n);
        r.add("Exists", Some(yn(a.exists)), Some(yn(b.exists)), How::Exact);
        r.props(Some(&a.props), Some(&b.props));
        let schema_json = |s: &SchemaSnap| json!({ "name": s.name, "props": s.props });
        let mut schema_status = match (a.exists, b.exists) {
            (true, false) => vis.one_sided(true, &mut r.notes, side_names.0, side_names.1),
            (false, true) => vis.one_sided(false, &mut r.notes, side_names.0, side_names.1),
            (false, false) => {
                r.notes.push("This schema was not found on either side.".into());
                Status::Uncertain
            }
            _ => Status::Same,
        };
        for s in [a, b] {
            if !s.complete {
                r.notes.push(s.reason.clone().unwrap_or_default());
            }
        }
        let schema_rows_status = status_of(&r.rows);
        out.push(sid.clone(), None, "schema", sa, None, sa, (sa != sb).then(|| sb.clone()), schema_status, r.rows, r.notes, a.exists.then(|| schema_json(a)), b.exists.then(|| schema_json(b)));

        // Tables.
        let ta: HashMap<&String, &TableSnap> = a.tables.iter().map(|t| (&t.name, t)).collect();
        let tb: HashMap<&String, &TableSnap> = b.tables.iter().map(|t| (&t.name, t)).collect();
        for name in names(ta.keys().copied(), tb.keys().copied()) {
            let (x, y) = (ta.get(&name).copied(), tb.get(&name).copied());
            let tid = format!("t:{sa}.{name}");
            let mut r = Rows::new(&n);
            r.add("Kind", x.map(|t| t.kind.to_string()), y.map(|t| t.kind.to_string()), How::Exact);
            r.props(x.map(|t| t.props.as_slice()), y.map(|t| t.props.as_slice()));
            let at_table = out.items.len();
            let status = match (x, y) {
                (Some(x), Some(y)) => {
                    let own = status_of(&r.rows);
                    let mut kids = vec![];
                    // Columns, in the source's order, then the target's own.
                    let ca: HashMap<&String, &ColumnSnap> = x.columns.iter().map(|c| (&c.name, c)).collect();
                    let cb: HashMap<&String, &ColumnSnap> = y.columns.iter().map(|c| (&c.name, c)).collect();
                    let order: Vec<&String> = x.columns.iter().map(|c| &c.name).chain(y.columns.iter().map(|c| &c.name).filter(|c| !ca.contains_key(c))).collect();
                    for cn in order {
                        let (p, q) = (ca.get(cn).copied(), cb.get(cn).copied());
                        let mut cr = Rows::new(&n);
                        column_rows(&mut cr, p, q);
                        let st = match (p, q) {
                            (Some(_), Some(_)) => status_of(&cr.rows),
                            (Some(_), None) => vis.one_sided(true, &mut cr.notes, side_names.0, side_names.1),
                            _ => vis.one_sided(false, &mut cr.notes, side_names.0, side_names.1),
                        };
                        kids.push(st);
                        out.push(format!("c:{sa}.{name}.{cn}"), Some(tid.clone()), "column", sa, Some(&name), cn, None, st, cr.rows, cr.notes, to_json(p), to_json(q));
                    }
                    kids.extend(out.pair(&vis, sa, &name, 'i', "index", &x.indexes, &y.indexes, |i| &i.name, |i, t| index_sig(&n, i, t), |_| false, index_rows, side_names));
                    kids.extend(out.pair(&vis, sa, &name, 'k', "constraint", &x.constraints, &y.constraints, |c| &c.name, |c, t| constraint_sig(&n, c, t), |c| c.kind == "primary key", constraint_rows, side_names));
                    if own == Status::Modified || kids.iter().any(|k| matches!(k, Status::Added | Status::Removed | Status::Modified)) {
                        Status::Modified
                    } else if own == Status::Uncertain || kids.contains(&Status::Uncertain) {
                        Status::Uncertain
                    } else {
                        Status::Same
                    }
                }
                (Some(_), None) => vis.one_sided(true, &mut r.notes, side_names.0, side_names.1),
                _ => vis.one_sided(false, &mut r.notes, side_names.0, side_names.1),
            };
            // The table goes before its children.
            out.items.insert(at_table, Item { id: tid, parent: Some(sid.clone()), kind: "table", schema: sa.clone(), table: Some(name.clone()), name: name.clone(), target_name: None, status, rows: r.rows, notes: r.notes, source: to_json(x), target: to_json(y) });
        }

        // Views, enum types, sequences.
        macro_rules! objects {
            ($list:ident, $prefix:literal, $kind:literal, $rows:ident) => {
                let ma: HashMap<&String, _> = a.$list.iter().map(|o| (&o.name, o)).collect();
                let mb: HashMap<&String, _> = b.$list.iter().map(|o| (&o.name, o)).collect();
                for name in names(ma.keys().copied(), mb.keys().copied()) {
                    let (x, y) = (ma.get(&name).copied(), mb.get(&name).copied());
                    let mut r = Rows::new(&n);
                    $rows(&mut r, x, y);
                    let st = match (x, y) {
                        (Some(_), Some(_)) => status_of(&r.rows),
                        (Some(_), None) => vis.one_sided(true, &mut r.notes, side_names.0, side_names.1),
                        _ => vis.one_sided(false, &mut r.notes, side_names.0, side_names.1),
                    };
                    out.push(format!(concat!($prefix, ":{}.{}"), sa, name), Some(sid.clone()), $kind, sa, None, &name, None, st, r.rows, r.notes, to_json(x), to_json(y));
                }
            };
        }
        objects!(views, "v", "view", view_rows);
        objects!(enums, "e", "enum", enum_rows);
        objects!(sequences, "q", "sequence", seq_rows);

        // The schema reads as modified when anything in it differs.
        if schema_status == Status::Same {
            let inside = out.items[at + 1..].iter().filter(|i| i.parent.as_deref() == Some(sid.as_str())).map(|i| i.status);
            let inside: Vec<Status> = inside.collect();
            schema_status = if schema_rows_status == Status::Modified || inside.iter().any(|s| matches!(s, Status::Added | Status::Removed | Status::Modified)) {
                Status::Modified
            } else if schema_rows_status == Status::Uncertain || inside.contains(&Status::Uncertain) {
                Status::Uncertain
            } else {
                Status::Same
            };
            out.items[at].status = schema_status;
        }
    }
    out.items
}

#[cfg(test)]
mod tests {
    use super::super::{FkRef, Generated};
    use super::*;

    fn col(name: &str, ty: &str, pos: u32) -> ColumnSnap {
        ColumnSnap { name: name.into(), data_type: ty.into(), position: pos, nullable: true, ..Default::default() }
    }
    fn key(e: &str) -> IndexKey {
        IndexKey { expr: e.into(), column: !e.contains('('), ..Default::default() }
    }
    fn index(name: &str, keys: &[&str]) -> IndexSnap {
        IndexSnap { name: name.into(), method: "btree".into(), keys: keys.iter().map(|k| key(k)).collect(), visible: true, ..Default::default() }
    }
    fn users() -> TableSnap {
        TableSnap {
            name: "users".into(),
            kind: "table",
            columns: vec![col("id", "bigint", 1), ColumnSnap { nullable: false, ..col("email", "character varying(255)", 2) }],
            indexes: vec![index("users_email_idx", &["email"]), index("users_lower_idx", &["lower(email::text)"])],
            constraints: vec![ConstraintSnap { name: "users_pkey".into(), kind: "primary key", columns: vec!["id".into()], validated: true, enforced: true, ..Default::default() }],
            ..Default::default()
        }
    }
    fn snap(engine: &'static str, schema: &str, tables: Vec<TableSnap>) -> Snapshot {
        Snapshot { engine, schemas: vec![SchemaSnap { name: schema.into(), exists: true, complete: true, tables, ..Default::default() }], ..Default::default() }
    }
    fn run(a: Snapshot, b: Snapshot) -> Vec<Item> {
        let pair = (a.schemas[0].name.clone(), b.schemas[0].name.clone());
        compare(&a, &b, &[pair])
    }
    fn get<'a>(items: &'a [Item], id: &str) -> &'a Item {
        items.iter().find(|i| i.id == id).unwrap_or_else(|| panic!("{id}: {:?}", items.iter().map(|i| &i.id).collect::<Vec<_>>()))
    }
    fn row<'a>(i: &'a Item, p: &str) -> &'a Row {
        i.rows.iter().find(|r| r.prop == p).unwrap()
    }

    #[test]
    fn identical_and_reordered() {
        let a = snap("postgres", "public", vec![users()]);
        let mut t = users();
        t.indexes.reverse();
        t.indexes[0].name = "auto_name_1".into(); // the lower() index, created under another name
        let items = run(a, snap("postgres", "public", vec![t]));
        assert!(items.iter().all(|i| i.status == Status::Same), "{items:?}");
        let i = get(&items, "i:public.users.users_lower_idx");
        assert_eq!((i.target_name.as_deref(), row(i, "Name").change), (Some("auto_name_1"), Change::Info));
        // Parents come first: schema, table, then its columns, indexes and constraints.
        assert_eq!(items.iter().map(|i| i.kind).collect::<Vec<_>>(), ["schema", "table", "column", "column", "index", "index", "constraint"]);
    }

    #[test]
    fn column_changes() {
        let a = snap("postgres", "public", vec![users()]);
        let mut t = users();
        t.columns[1] = ColumnSnap { nullable: true, default: Some("'x'::text".into()), ..col("email", "character varying(320)", 2) };
        let items = run(a, snap("postgres", "public", vec![t]));
        let c = get(&items, "c:public.users.email");
        assert_eq!(c.status, Status::Modified);
        assert_eq!((row(c, "Type").change, row(c, "Nullable").source.as_deref(), row(c, "Nullable").target.as_deref()), (Change::Changed, Some("NO"), Some("YES")));
        assert_eq!(row(c, "Default").change, Change::Changed);
        assert_eq!(get(&items, "t:public.users").status, Status::Modified);
        assert_eq!(get(&items, "s:public").status, Status::Modified);
    }

    #[test]
    fn expressions_strict_and_loose() {
        let n = Norm { mysql: false, rename: vec![] };
        assert_eq!(n.strict("lower( \"email\" )", false), n.strict("lower(email)", false));
        assert_ne!(n.strict("lower(\"Email\")", false), n.strict("lower(email)", false), "case of a quoted name is meaningful");
        assert_eq!(n.strict("'a  b'", false), "'a  b'", "literals are untouched");
        assert_eq!(n.loose("((amount)::numeric * 1.15)", false), n.loose("amount * 1.15", false));
        // PostgreSQL 16 prints `id`, 14 prints `users.id`: loosely equal (uncertain), never strictly.
        let (pg16, pg14) = (" SELECT id,\n    email\n   FROM users;", " SELECT users.id,\n    users.email\n   FROM users;");
        assert_eq!(n.loose(pg16, false), n.loose(pg14, false));
        assert_ne!(n.strict(pg16, false), n.strict(pg14, false));
        assert_ne!(n.loose("x > 1.5", false), n.loose("x > 2.5", false), "a decimal is not a qualified name");
        let a = snap("postgres", "public", vec![TableSnap { columns: vec![ColumnSnap { generated: Some(Generated { expr: "(amount * 1.15)".into(), stored: true }), ..col("total", "numeric", 1) }], ..users() }]);
        let b = snap("postgres", "public", vec![TableSnap { columns: vec![ColumnSnap { generated: Some(Generated { expr: "((amount)::numeric * 1.15)".into(), stored: true }), ..col("total", "numeric", 1) }], ..users() }]);
        let items = run(a, b);
        let c = get(&items, "c:public.users.total");
        assert_eq!((c.status, row(c, "Generated").change), (Status::Uncertain, Change::Uncertain));
        assert!(c.notes.iter().any(|x| x.contains("cannot prove")));
    }

    #[test]
    fn index_structure() {
        let mut desc = users();
        desc.indexes[0].keys[0].desc = true;
        let items = run(snap("postgres", "public", vec![desc]), snap("postgres", "public", vec![users()]));
        let i = get(&items, "i:public.users.users_email_idx");
        assert_eq!((i.status, row(i, "Keys").source.as_deref()), (Status::Modified, Some("email DESC")));
        // A partial index with another predicate, and an expression index that is not a plain-column one.
        let mut p = users();
        p.indexes[0].predicate = Some("(deleted_at IS NULL)".into());
        let mut q = users();
        q.indexes[0].predicate = Some("((deleted_at IS NULL) AND (status <> 'banned'::text))".into());
        let items = run(snap("postgres", "public", vec![p]), snap("postgres", "public", vec![q]));
        assert_eq!(row(get(&items, "i:public.users.users_email_idx"), "Predicate").change, Change::Changed);
        let mut e = users();
        e.indexes.remove(1);
        let mut f = users();
        f.indexes.remove(0);
        f.indexes[0].name = "users_email_idx".into();
        let items = run(snap("postgres", "public", vec![e]), snap("postgres", "public", vec![f]));
        assert_eq!(get(&items, "i:public.users.users_email_idx").status, Status::Modified);
    }

    #[test]
    fn foreign_keys_and_schema_mapping() {
        let fk = |s: &str, del: &str| ConstraintSnap { name: "orders_user_fk".into(), kind: "foreign key", columns: vec!["user_id".into()], references: Some(FkRef { schema: s.into(), table: "users".into(), columns: vec!["id".into()], on_update: "NO ACTION".into(), on_delete: del.into(), match_type: "SIMPLE".into() }), validated: true, enforced: true, ..Default::default() };
        let orders = |s: &str, del: &str, default: &str| TableSnap { name: "orders".into(), kind: "table", columns: vec![ColumnSnap { default: Some(default.into()), ..col("id", "bigint", 1) }], constraints: vec![fk(s, del)], ..Default::default() };
        // Staging schema `app_staging` against Production schema `app`: qualifiers are mapped, real changes stay.
        let a = snap("postgres", "app_staging", vec![orders("app_staging", "CASCADE", "nextval('app_staging.orders_id_seq'::regclass)")]);
        let b = snap("postgres", "app", vec![orders("app", "NO ACTION", "nextval('app.orders_id_seq'::regclass)")]);
        let items = run(a, b);
        assert_eq!(get(&items, "c:app_staging.orders.id").status, Status::Same, "qualifiers inside literals are part of the literal");
        let k = get(&items, "k:app_staging.orders.orders_user_fk");
        assert_eq!((k.status, row(k, "References").change, row(k, "On delete").change), (Status::Modified, Change::Same, Change::Changed));
        assert_eq!(get(&items, "s:app_staging").target_name.as_deref(), Some("app"));
        // A qualifier outside a literal is rewritten.
        let n = Norm { mysql: false, rename: vec![("app".into(), "app_staging".into())] };
        assert_eq!(n.strict("app.f(x)", true), n.strict("app_staging.f(x)", false));
    }

    #[test]
    fn enums_views_visibility() {
        let mut a = snap("postgres", "public", vec![]);
        let mut b = snap("postgres", "public", vec![]);
        a.schemas[0].enums = vec![EnumSnap { name: "mood".into(), values: vec!["sad".into(), "ok".into(), "happy".into()] }, EnumSnap { name: "tier".into(), values: vec!["free".into(), "pro".into()] }];
        b.schemas[0].enums = vec![EnumSnap { name: "mood".into(), values: vec!["sad".into(), "ok".into()] }, EnumSnap { name: "tier".into(), values: vec!["pro".into(), "free".into()] }];
        a.schemas[0].views = vec![ViewSnap { name: "v1".into(), definition: Some(" SELECT users.id\n   FROM users;".into()), ..Default::default() }, ViewSnap { name: "v2".into(), definition: Some("SELECT 1".into()), ..Default::default() }];
        b.schemas[0].views = vec![ViewSnap { name: "v1".into(), definition: Some("SELECT users.id FROM users;".into()), ..Default::default() }, ViewSnap { name: "v2".into(), definition: Some("SELECT 2".into()), ..Default::default() }];
        let items = run(a.clone(), b.clone());
        assert_eq!(get(&items, "e:public.mood").status, Status::Modified);
        assert!(get(&items, "e:public.tier").notes[0].contains("different order"));
        assert_eq!((get(&items, "v:public.v1").status, get(&items, "v:public.v2").status), (Status::Same, Status::Modified));
        // The target could not see everything: a table missing there is uncertain, not removed.
        a.schemas[0].tables = vec![users()];
        b.schemas[0].complete = false;
        b.schemas[0].reason = Some("Table privileges only.".into());
        b.schemas[0].views[1].definition = None;
        let items = run(a, b);
        let t = get(&items, "t:public.users");
        assert_eq!(t.status, Status::Uncertain);
        assert!(t.notes[0].contains("It may exist"));
        assert_eq!(row(get(&items, "v:public.v2"), "Definition").change, Change::Uncertain);
    }

    #[test]
    fn mysql_widths_and_missing_schema() {
        let t = |ty: &str| TableSnap { name: "t".into(), kind: "table", columns: vec![col("n", ty, 1)], ..Default::default() };
        let items = run(snap("mysql", "s", vec![t("int")]), snap("mysql", "s", vec![t("int(11)")]));
        let c = get(&items, "c:s.t.n");
        assert_eq!(c.status, Status::Same);
        assert!(c.notes[0].contains("display widths"));
        let items = run(snap("mysql", "s", vec![t("tinyint(1)")]), snap("mysql", "s", vec![t("tinyint")]));
        assert_eq!(get(&items, "c:s.t.n").status, Status::Modified, "tinyint(1) reads as boolean to clients");
        let mut gone = snap("postgres", "billing", vec![]);
        gone.schemas[0].exists = false;
        let items = run(snap("postgres", "billing", vec![users()]), gone);
        assert_eq!((get(&items, "s:billing").status, get(&items, "t:billing.users").status), (Status::Added, Status::Added));
        assert!(items.iter().all(|i| i.kind != "column"), "a table on one side only has no children");
    }

    #[test]
    fn scales() {
        let many = |extra: bool| snap("postgres", "public", (0..3000).map(|i| TableSnap { name: format!("t{i:04}"), kind: "table", columns: (0..12).map(|c| col(&format!("c{c}"), if extra && i % 7 == 0 { "text" } else { "bigint" }, c + 1)).collect(), indexes: vec![index(&format!("t{i}_idx"), &["c1", "c2"])], ..Default::default() }).collect());
        let t0 = std::time::Instant::now();
        let items = run(many(false), many(true));
        assert!(t0.elapsed().as_secs_f64() < 5.0, "{:?}", t0.elapsed());
        assert_eq!(items.iter().filter(|i| i.kind == "table" && i.status == Status::Modified).count(), 429);
    }
}

/// Staging against Production fixtures (dev/seed/drift.*.sql), end to end: every planted difference, nothing else.
/// Run with `cargo test drift::diff::live -- --ignored --nocapture --test-threads=1`.
#[cfg(test)]
mod live {
    use super::super::collect::live::{open, snap};
    use super::*;

    fn report(items: &[Item]) -> Vec<String> {
        items
            .iter()
            .filter(|i| i.status != Status::Same)
            .map(|i| {
                let rows: Vec<String> = i.rows.iter().filter(|r| matches!(r.change, Change::Changed | Change::Uncertain)).map(|r| format!("{}: {:?} → {:?}", r.prop, r.source, r.target)).collect();
                format!("{:?} {} {}", i.status, i.id, rows.join("; "))
            })
            .collect()
    }

    #[tokio::test]
    #[ignore]
    async fn postgres() {
        let (a, b) = (open("postgres", 55442, "drift_staging", "loupe").await, open("postgres", 55442, "drift_prod", "loupe").await);
        let names = ["public", "billing"];
        let items = compare(&snap(&a, &names).await.unwrap(), &snap(&b, &names).await.unwrap(), &names.map(|n| (n.to_string(), n.to_string())));
        let got: Vec<String> = report(&items).iter().map(|l| l.split(' ').take(2).collect::<Vec<_>>().join(" ")).collect();
        let want = [
            "Modified s:public",
            "Added t:public.audit_log", "Modified t:public.invoices", "Modified c:public.invoices.amount", "Modified k:public.invoices.invoices_amount_check", "Modified k:public.invoices.invoices_ref_key",
            "Removed t:public.legacy_sessions", "Modified t:public.memberships", "Modified k:public.memberships.memberships_org_id_org_region_fkey", "Modified k:public.memberships.memberships_role_check",
            "Modified t:public.payments", "Modified k:public.payments.payments_payer_fkey", "Modified t:public.users", "Modified c:public.users.id", "Modified c:public.users.email", "Modified c:public.users.status",
            "Modified c:public.users.country", "Added i:public.users.users_country_created_idx", "Modified i:public.users.users_created_idx", "Removed i:public.users.users_display_name_idx",
            "Modified i:public.users.users_live_status_idx", "Removed k:public.users.users_email_key", "Modified v:public.active_users", "Modified e:public.mood", "Modified e:public.tier",
            "Added q:public.audit_log_id_seq", "Modified q:public.invoice_numbers", "Modified q:public.users_id_seq", "Added s:billing", "Added t:billing.plans",
        ];
        assert_eq!(got, want, "{:#?}", report(&items));
        // Same structure under another name, a reordered column and a reformatted view are not differences.
        assert_eq!(items.iter().find(|i| i.id == "i:public.users.users_email_lower_key").map(|i| (i.status, i.target_name.clone())), Some((Status::Same, Some("users_lower_email_idx".into()))));
        assert!(items.iter().any(|i| i.id == "c:public.users.username" && i.status == Status::Same && !i.notes.is_empty()));
        assert!(items.iter().any(|i| i.id == "v:public.user_emails" && i.status == Status::Same));
    }

    #[tokio::test]
    #[ignore]
    async fn mysql() {
        let (a, b) = (open("mysql", 53316, "drift_staging", "loupe").await, open("mysql", 53316, "drift_prod", "loupe").await);
        let items = compare(&snap(&a, &["drift_staging"]).await.unwrap(), &snap(&b, &["drift_prod"]).await.unwrap(), &[("drift_staging".into(), "drift_prod".into())]);
        let got: Vec<String> = report(&items).iter().map(|l| l.split(' ').take(2).collect::<Vec<_>>().join(" ")).collect();
        let s = "drift_staging";
        let want: Vec<String> = [
            "Modified s:{s}", "Added t:{s}.audit_log", "Modified t:{s}.notes", "Removed t:{s}.old_sessions", "Modified t:{s}.orders", "Modified c:{s}.orders.user_id", "Added k:{s}.orders.orders_status_check",
            "Modified k:{s}.orders.orders_user_fk", "Modified t:{s}.tags", "Modified c:{s}.tags.label", "Modified t:{s}.users", "Modified c:{s}.users.id", "Modified c:{s}.users.email",
            "Modified c:{s}.users.status", "Modified c:{s}.users.updated_at", "Modified c:{s}.users.bio", "Modified c:{s}.users.score", "Modified c:{s}.users.email_domain",
            "Modified i:{s}.users.users_created_idx", "Modified i:{s}.users.users_email_prefix_idx", "Modified i:{s}.users.users_score_idx", "Modified v:{s}.order_totals",
        ]
        .iter()
        .map(|x| x.replace("{s}", s))
        .collect();
        assert_eq!(got, want, "{:#?}", report(&items));
        // The schema names differ (drift_staging → drift_prod): view text qualified with them still compares equal.
        assert!(items.iter().any(|i| i.id == "v:drift_staging.user_list" && i.status == Status::Same));
        assert!(items.iter().any(|i| i.id == "i:drift_staging.users.users_lower_username_idx" && i.status == Status::Same));

        // Production read by a user with table grants only: what it cannot see is uncertain, never removed.
        let l = open("mysql", 53316, "drift_prod", "loupe_limited").await;
        let items = compare(&snap(&a, &["drift_staging"]).await.unwrap(), &snap(&l, &["drift_prod"]).await.unwrap(), &[("drift_staging".into(), "drift_prod".into())]);
        assert!(items.iter().all(|i| i.status != Status::Added || i.kind != "table"), "{:#?}", report(&items));
        assert_eq!(items.iter().find(|i| i.id == "t:drift_staging.tags").map(|i| i.status), Some(Status::Uncertain));
    }
}
