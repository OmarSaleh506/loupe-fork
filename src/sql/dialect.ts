// Engine data for the SQL editor and the filter bar: keywords, functions, types, operators, quoting.
import type { Engine } from "../data/api";

export interface Fn {
  name: string;
  sig: string;
  info: string;
}
export interface Op {
  op: string;
  info: string;
}
export type OpGroup = "all" | "text" | "num" | "time" | "json" | "array" | "bool";

const words = (s: string) => s.split(" ");

/** Single keywords, in the order people reach for them. Phrases (ORDER BY, LEFT JOIN…) are in PHRASES. */
export const KEYWORDS: Record<Engine, string[]> = {
  postgres: [...new Set(words("select from where and or not in is null as join on using group by order having limit offset distinct union all intersect except insert into values update set delete with recursive case when then else end like ilike between exists asc desc nulls first last true false cast interval over partition filter returning lateral materialized fetch rows only for window within conflict do nothing similar to any some explain analyze table tablesample"))],
  mysql: [...new Set(words("select from where and or not in is null as join on using group by order having limit offset distinct union all intersect except insert into values update set delete with recursive case when then else end like regexp rlike between exists asc desc true false cast interval over partition replace ignore duplicate key for lock share mode force index use explain describe show"))],
};

/** Multi-word entries complete as one unit: you type the first word. */
export const PHRASES: Record<Engine, string[]> = {
  postgres: ["order by", "group by", "left join", "inner join", "right join", "full join", "cross join", "union all", "distinct on (", "on conflict", "do nothing", "do update set", "is null", "is not null", "is distinct from", "is not distinct from", "not ilike", "not like", "nulls first", "nulls last", "insert into", "delete from", "with recursive", "fetch first", "for update", "similar to"],
  mysql: ["order by", "group by", "left join", "inner join", "right join", "cross join", "straight_join", "union all", "on duplicate key update", "is null", "is not null", "not like", "insert into", "delete from", "with recursive", "for update", "lock in share mode", "force index (", "use index (", "ignore index ("],
};

/** Words that cannot name a table or column unquoted. */
export const RESERVED: Record<Engine, Set<string>> = {
  postgres: new Set(words("all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create current_catalog current_date current_role current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit localtime localtimestamp not null offset on only or order placing primary references returning select session_user some symmetric table then to trailing true union unique user using variadic when where window with")),
  mysql: new Set(words("accessible add all alter analyze and as asc between by case check column condition constraint create cross current_date current_time current_timestamp current_user database default delete desc describe distinct drop else exists explain false for foreign from group having if in index inner insert interval into is join key keys left like limit lock match not null on or order outer primary range rank references regexp rename right row rows schema select set show system table then to true union unique update usage use using values when where with")),
};

const fns = (rows: [string, string, string][]): Fn[] => rows.map(([name, sig, info]) => ({ name, sig, info }));

const COMMON_FNS: [string, string, string][] = [
  ["count", "count(*)", "Number of rows, or of non-null values"],
  ["sum", "sum(x)", "Sum of the values"],
  ["avg", "avg(x)", "Average of the values"],
  ["min", "min(x)", "Smallest value"],
  ["max", "max(x)", "Largest value"],
  ["coalesce", "coalesce(a, b, …)", "First argument that is not null"],
  ["nullif", "nullif(a, b)", "Null when a equals b, else a"],
  ["greatest", "greatest(a, b, …)", "Largest of the arguments"],
  ["least", "least(a, b, …)", "Smallest of the arguments"],
  ["abs", "abs(x)", "Absolute value"],
  ["round", "round(x, digits)", "Round to digits decimal places"],
  ["ceil", "ceil(x)", "Round up to a whole number"],
  ["floor", "floor(x)", "Round down to a whole number"],
  ["power", "power(x, y)", "x raised to y"],
  ["mod", "mod(x, y)", "Remainder of x / y"],
  ["length", "length(s)", "Length of a string"],
  ["lower", "lower(s)", "Lower case"],
  ["upper", "upper(s)", "Upper case"],
  ["trim", "trim(s)", "Remove leading and trailing spaces"],
  ["ltrim", "ltrim(s)", "Remove leading spaces"],
  ["rtrim", "rtrim(s)", "Remove trailing spaces"],
  ["replace", "replace(s, from, to)", "Replace every occurrence of from"],
  ["concat", "concat(a, b, …)", "Join strings"],
  ["concat_ws", "concat_ws(sep, a, b, …)", "Join strings with a separator, skipping nulls"],
  ["left", "left(s, n)", "First n characters"],
  ["right", "right(s, n)", "Last n characters"],
  ["substring", "substring(s, from, count)", "Part of a string"],
  ["now", "now()", "Current date and time"],
  ["current_date", "current_date", "Today's date"],
  ["current_timestamp", "current_timestamp", "Current date and time"],
  ["row_number", "row_number() over (…)", "Row number within its partition"],
  ["rank", "rank() over (…)", "Rank with gaps"],
  ["dense_rank", "dense_rank() over (…)", "Rank without gaps"],
  ["lag", "lag(x, n) over (…)", "Value n rows before"],
  ["lead", "lead(x, n) over (…)", "Value n rows after"],
  ["first_value", "first_value(x) over (…)", "First value of the window"],
  ["last_value", "last_value(x) over (…)", "Last value of the window"],
  ["ntile", "ntile(n) over (…)", "Bucket number, 1 to n"],
];

export const FUNCTIONS: Record<Engine, Fn[]> = {
  postgres: fns([
    ...COMMON_FNS,
    ["string_agg", "string_agg(x, sep)", "Join values with a separator"],
    ["array_agg", "array_agg(x)", "Collect values into an array"],
    ["bool_and", "bool_and(x)", "True when every value is true"],
    ["bool_or", "bool_or(x)", "True when any value is true"],
    ["date_trunc", "date_trunc('day', ts)", "Cut a timestamp to a unit"],
    ["extract", "extract(field from ts)", "Pull a field out of a timestamp"],
    ["age", "age(ts)", "Interval between now and ts"],
    ["to_char", "to_char(x, format)", "Format a number or timestamp as text"],
    ["to_timestamp", "to_timestamp(text, format)", "Parse text into a timestamp"],
    ["make_interval", "make_interval(days => n)", "Build an interval"],
    ["split_part", "split_part(s, sep, n)", "The nth piece of a split string"],
    ["strpos", "strpos(s, sub)", "Position of sub in s, 0 when absent"],
    ["regexp_replace", "regexp_replace(s, pattern, repl, flags)", "Replace by regular expression"],
    ["regexp_matches", "regexp_matches(s, pattern)", "Matches of a regular expression"],
    ["generate_series", "generate_series(start, stop, step)", "A series of numbers or timestamps"],
    ["unnest", "unnest(array)", "One row per array element"],
    ["array_length", "array_length(array, 1)", "Length of an array dimension"],
    ["cardinality", "cardinality(array)", "Number of array elements"],
    ["jsonb_build_object", "jsonb_build_object(k, v, …)", "Build a jsonb object"],
    ["jsonb_agg", "jsonb_agg(x)", "Collect values into a jsonb array"],
    ["jsonb_array_elements", "jsonb_array_elements(jsonb)", "One row per array element"],
    ["jsonb_each", "jsonb_each(jsonb)", "One row per key and value"],
    ["jsonb_extract_path_text", "jsonb_extract_path_text(jsonb, 'a', 'b')", "Text at a path"],
    ["jsonb_typeof", "jsonb_typeof(jsonb)", "Type of a jsonb value"],
    ["jsonb_set", "jsonb_set(jsonb, path, value)", "Replace the value at a path"],
    ["jsonb_pretty", "jsonb_pretty(jsonb)", "Indented jsonb text"],
    ["pg_typeof", "pg_typeof(x)", "Type name of a value"],
    ["gen_random_uuid", "gen_random_uuid()", "A random UUID"],
    ["md5", "md5(s)", "MD5 hash as hex"],
  ]),
  mysql: fns([
    ...COMMON_FNS,
    ["group_concat", "group_concat(x separator ',')", "Join values of a group"],
    ["ifnull", "ifnull(a, b)", "b when a is null"],
    ["if", "if(cond, a, b)", "a when cond is true, else b"],
    ["date_format", "date_format(d, '%Y-%m-%d')", "Format a date as text"],
    ["date_add", "date_add(d, interval n day)", "Add an interval"],
    ["date_sub", "date_sub(d, interval n day)", "Subtract an interval"],
    ["datediff", "datediff(a, b)", "Days between two dates"],
    ["timestampdiff", "timestampdiff(unit, a, b)", "Difference between two timestamps in unit"],
    ["curdate", "curdate()", "Today's date"],
    ["unix_timestamp", "unix_timestamp(d)", "Seconds since 1970"],
    ["from_unixtime", "from_unixtime(n)", "Timestamp from seconds since 1970"],
    ["json_extract", "json_extract(doc, '$.path')", "Value at a path"],
    ["json_unquote", "json_unquote(x)", "Remove JSON quoting from a string"],
    ["json_object", "json_object(k, v, …)", "Build a JSON object"],
    ["json_array", "json_array(a, b, …)", "Build a JSON array"],
    ["json_contains", "json_contains(doc, value)", "Whether doc contains value"],
    ["json_length", "json_length(doc)", "Number of elements"],
    ["json_keys", "json_keys(doc)", "Keys of an object"],
    ["locate", "locate(sub, s)", "Position of sub in s, 0 when absent"],
    ["regexp_replace", "regexp_replace(s, pattern, repl)", "Replace by regular expression"],
    ["uuid", "uuid()", "A new UUID"],
    ["md5", "md5(s)", "MD5 hash as hex"],
  ]),
};

export const TYPES: Record<Engine, string[]> = {
  postgres: words("smallint integer bigint numeric decimal real double precision boolean text varchar char date time timestamp timestamptz interval uuid json jsonb bytea inet cidr macaddr money serial bigserial int2 int4 int8 float4 float8 oid regclass"),
  mysql: words("signed unsigned char binary date datetime decimal double float json time year integer int bigint smallint tinyint varchar text blob timestamp"),
};

const CMP: Op[] = [
  { op: ">", info: "greater than" },
  { op: ">=", info: "greater than or equal" },
  { op: "<", info: "less than" },
  { op: "<=", info: "less than or equal" },
  { op: "between", info: "between two values" },
];

export const OPERATORS: Record<Engine, Record<OpGroup, Op[]>> = {
  postgres: {
    all: [
      { op: "=", info: "equals" },
      { op: "<>", info: "not equal" },
      { op: "is null", info: "no value" },
      { op: "is not null", info: "has a value" },
      { op: "is distinct from", info: "not equal, nulls compare as values" },
      { op: "in (", info: "one of a list" },
    ],
    text: [
      { op: "ilike", info: "matches, ignoring case (% and _)" },
      { op: "like", info: "matches, case sensitive (% and _)" },
      { op: "not ilike", info: "does not match, ignoring case" },
      { op: "~*", info: "regular expression, ignoring case" },
      { op: "~", info: "regular expression, case sensitive" },
      { op: "!~*", info: "no regular expression match, ignoring case" },
      { op: "similar to", info: "SQL regular expression" },
    ],
    num: CMP,
    time: CMP,
    json: [
      { op: "->>", info: "field as text" },
      { op: "->", info: "field as json" },
      { op: "#>>", info: "path as text" },
      { op: "@>", info: "contains" },
      { op: "<@", info: "is contained in" },
      { op: "?", info: "has key" },
    ],
    array: [
      { op: "@>", info: "contains all of" },
      { op: "&&", info: "shares an element with" },
      { op: "= any (", info: "equals an element" },
    ],
    bool: [],
  },
  mysql: {
    all: [
      { op: "=", info: "equals" },
      { op: "<>", info: "not equal" },
      { op: "<=>", info: "equals, nulls compare as values" },
      { op: "is null", info: "no value" },
      { op: "is not null", info: "has a value" },
      { op: "in (", info: "one of a list" },
    ],
    text: [
      { op: "like", info: "matches (% and _); case follows the collation" },
      { op: "not like", info: "does not match" },
      { op: "regexp", info: "regular expression" },
      { op: "rlike", info: "regular expression" },
    ],
    num: CMP,
    time: CMP,
    json: [
      { op: "->>", info: "path as text" },
      { op: "->", info: "path as json" },
      { op: "json_extract(", info: "value at a path" },
      { op: "json_contains(", info: "contains a value" },
    ],
    array: [],
    bool: [],
  },
};

/** An identifier, quoted the engine's way when it has to be. */
export const quoteIdent = (engine: Engine, s: string) =>
  /^[a-z_][a-z0-9_$]*$/.test(s) && !RESERVED[engine].has(s) ? s : engine === "postgres" ? `"${s.replaceAll('"', '""')}"` : `\`${s.replaceAll("`", "``")}\``;

/** A string literal that cannot be broken out of. MySQL values with backslashes or control characters go out as hex, so sql_mode never matters. */
export function literal(engine: Engine, s: string): string {
  if (engine === "mysql" && /[\\\u0000-\u001f]/.test(s)) return `_utf8mb4 X'${[...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("")}'`;
  return `'${s.replaceAll("'", "''")}'`;
}

/** A value typed the way its column is: numbers and booleans bare, the rest quoted. */
export function valueLiteral(engine: Engine, kind: string, v: string): string {
  if ((kind === "int" || kind === "num" || kind === "money") && /^-?\d+(\.\d+)?$/.test(v)) return v;
  if (kind === "bool" && /^(true|false)$/i.test(v)) return v.toLowerCase();
  return literal(engine, v);
}
