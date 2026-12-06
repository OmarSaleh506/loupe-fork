//! JSON documents as exact text. The servers render JSON/JSONB with every number's digits; parsing that into
//! doubles would round large integers and long decimals. Loupe instead keeps documents as the server's text,
//! and this reader re-shapes them without ever converting a number: each number stays the token it was.
//!
//! Output follows JSON.stringify exactly (the UI holds documents with JSON.rawJSON numbers, so it writes the
//! same bytes): integer-like keys first in ascending order, then the rest in document order; a repeated key
//! keeps its first position and its last value.
use crate::export::{index_key, json_str};

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Null,
    Bool(bool),
    /// The number's text, exactly as written.
    Num(String),
    Str(String),
    Arr(Vec<Node>),
    Obj(Vec<(String, Node)>),
}

/// Parses one JSON document; None when the text is not exactly one valid JSON value.
pub fn parse(text: &str) -> Option<Node> {
    let mut p = Parser { s: text.as_bytes(), i: 0 };
    let v = p.value(0)?;
    p.ws();
    (p.i == p.s.len()).then_some(v)
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
}

impl Parser<'_> {
    fn ws(&mut self) {
        while matches!(self.s.get(self.i), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }
    fn eat(&mut self, lit: &str) -> bool {
        let ok = self.s[self.i..].starts_with(lit.as_bytes());
        if ok {
            self.i += lit.len();
        }
        ok
    }
    fn value(&mut self, depth: usize) -> Option<Node> {
        if depth > 512 {
            return None;
        }
        self.ws();
        match *self.s.get(self.i)? {
            b'n' => self.eat("null").then_some(Node::Null),
            b't' => self.eat("true").then_some(Node::Bool(true)),
            b'f' => self.eat("false").then_some(Node::Bool(false)),
            b'"' => self.string().map(Node::Str),
            b'[' => {
                self.i += 1;
                let mut items = vec![];
                self.ws();
                if self.eat("]") {
                    return Some(Node::Arr(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    self.ws();
                    if self.eat("]") {
                        return Some(Node::Arr(items));
                    }
                    if !self.eat(",") {
                        return None;
                    }
                }
            }
            b'{' => {
                self.i += 1;
                let mut fields: Vec<(String, Node)> = vec![];
                self.ws();
                if self.eat("}") {
                    return Some(Node::Obj(fields));
                }
                loop {
                    self.ws();
                    let k = self.string()?;
                    self.ws();
                    if !self.eat(":") {
                        return None;
                    }
                    let v = self.value(depth + 1)?;
                    match fields.iter_mut().find(|(name, _)| *name == k) {
                        Some(slot) => slot.1 = v,
                        None => fields.push((k, v)),
                    }
                    self.ws();
                    if self.eat("}") {
                        return Some(Node::Obj(fields));
                    }
                    if !self.eat(",") {
                        return None;
                    }
                }
            }
            _ => self.number(),
        }
    }
    fn number(&mut self) -> Option<Node> {
        let start = self.i;
        let digits = |p: &mut Self| {
            let from = p.i;
            while matches!(p.s.get(p.i), Some(b'0'..=b'9')) {
                p.i += 1;
            }
            p.i > from
        };
        if self.s.get(self.i) == Some(&b'-') {
            self.i += 1;
        }
        if self.s.get(self.i) == Some(&b'0') {
            self.i += 1;
        } else if !digits(self) {
            return None;
        }
        if self.s.get(self.i) == Some(&b'.') {
            self.i += 1;
            if !digits(self) {
                return None;
            }
        }
        if matches!(self.s.get(self.i), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.s.get(self.i), Some(b'+' | b'-')) {
                self.i += 1;
            }
            if !digits(self) {
                return None;
            }
        }
        Some(Node::Num(String::from_utf8_lossy(&self.s[start..self.i]).into_owned()))
    }
    fn string(&mut self) -> Option<String> {
        if !self.eat("\"") {
            return None;
        }
        let mut out: Vec<u16> = vec![];
        let mut plain = String::new();
        loop {
            let c = *self.s.get(self.i)?;
            match c {
                b'"' => {
                    self.i += 1;
                    flush(&mut out, &mut plain);
                    return Some(plain);
                }
                b'\\' => {
                    self.i += 1;
                    let e = *self.s.get(self.i)?;
                    self.i += 1;
                    let simple = match e {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let hex = std::str::from_utf8(self.s.get(self.i..self.i + 4)?).ok()?;
                            self.i += 4;
                            out.push(u16::from_str_radix(hex, 16).ok()?);
                            continue;
                        }
                        _ => return None,
                    };
                    flush(&mut out, &mut plain);
                    plain.push(simple);
                }
                0..=0x1f => return None,
                _ => {
                    flush(&mut out, &mut plain);
                    // Copy the whole UTF-8 sequence.
                    let len = match c {
                        0xf0.. => 4,
                        0xe0.. => 3,
                        0xc0.. => 2,
                        _ => 1,
                    };
                    plain.push_str(std::str::from_utf8(self.s.get(self.i..self.i + len)?).ok()?);
                    self.i += len;
                }
            }
        }
    }
}

/// \u escapes collect as UTF-16 units so surrogate pairs join; a lone surrogate becomes U+FFFD.
fn flush(units: &mut Vec<u16>, into: &mut String) {
    if !units.is_empty() {
        into.extend(char::decode_utf16(units.drain(..)).map(|r| r.unwrap_or('\u{fffd}')));
    }
}

/// JSON.stringify of a document: compact when `depth` is None, else indented by 2 spaces starting at that level.
pub fn write(out: &mut String, v: &Node, depth: Option<usize>) {
    let line = |out: &mut String, d: Option<usize>| {
        if let Some(d) = d {
            out.push('\n');
            out.extend(std::iter::repeat_n(' ', 2 * d));
        }
    };
    let inner = depth.map(|d| d + 1);
    match v {
        Node::Null => out.push_str("null"),
        Node::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Node::Num(n) => out.push_str(n),
        Node::Str(s) => json_str(out, s),
        Node::Arr(a) if a.is_empty() => out.push_str("[]"),
        Node::Arr(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                line(out, inner);
                write(out, x, inner);
            }
            line(out, depth);
            out.push(']');
        }
        Node::Obj(o) if o.is_empty() => out.push_str("{}"),
        Node::Obj(o) => {
            out.push('{');
            for (i, (k, x)) in js_order(o).into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                line(out, inner);
                json_str(out, k);
                out.push_str(if depth.is_some() { ": " } else { ":" });
                write(out, x, inner);
            }
            line(out, depth);
            out.push('}');
        }
    }
}

fn js_order(o: &[(String, Node)]) -> Vec<&(String, Node)> {
    let mut indexed: Vec<(u64, &(String, Node))> = o.iter().filter_map(|f| index_key(&f.0).map(|n| (n, f))).collect();
    indexed.sort_by_key(|x| x.0);
    indexed.into_iter().map(|x| x.1).chain(o.iter().filter(|f| index_key(&f.0).is_none())).collect()
}

/// The compact JSON.stringify text of a document given as text; the text itself when it is not valid JSON.
#[cfg(test)]
pub fn compact(text: &str) -> String {
    match parse(text) {
        Some(v) => {
            let mut out = String::with_capacity(text.len());
            write(&mut out, &v, None);
            out
        }
        None => text.to_string(),
    }
}

/// Two documents hold the same data: same structure, same keys in any order, numbers with the same digits.
pub fn same(a: &str, b: &str) -> bool {
    fn eq(a: &Node, b: &Node) -> bool {
        match (a, b) {
            (Node::Arr(x), Node::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| eq(p, q)),
            (Node::Obj(x), Node::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.iter().any(|(k2, v2)| k == k2 && eq(v, v2))),
            _ => a == b,
        }
    }
    match (parse(a), parse(b)) {
        (Some(x), Some(y)) => eq(&x, &y),
        _ => a == b,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_keep_their_digits_and_keys_follow_javascript() {
        let doc = r#"{"b": 1.50, "10": [12345678901234567890.123456789, -9007199254740993, 1e400, 0.1], "a": {"x": "\u00e9\ud83d\ude00\n"}, "2": null, "b": 2.0}"#;
        assert_eq!(compact(doc), r#"{"2":null,"10":[12345678901234567890.123456789,-9007199254740993,1e400,0.1],"b":2.0,"a":{"x":"é😀\n"}}"#);
        let mut pretty = String::new();
        write(&mut pretty, &parse(r#"{"k":[1,{"n":9007199254740993}],"e":[]}"#).unwrap(), Some(1));
        assert_eq!(pretty, "{\n    \"k\": [\n      1,\n      {\n        \"n\": 9007199254740993\n      }\n    ],\n    \"e\": []\n  }");
        assert!(same(r#"{"a": 9007199254740993, "b": [1, 2]}"#, r#"{"b":[1,2],"a":9007199254740993}"#));
        assert!(!same(r#"{"a": 9007199254740993}"#, r#"{"a": 9007199254740992}"#));
        assert!(!same("[1, 2]", "[2, 1]"));
        assert_eq!(parse("[1,]"), None);
        assert_eq!(parse("01"), None);
    }
}
