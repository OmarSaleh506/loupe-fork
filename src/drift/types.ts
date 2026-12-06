// The Schema Drift Explorer's data, as src-tauri/src/drift/mod.rs sends it. Keep the two in step.
import type { Engine } from "../data/api";

export interface Prop {
  key: string;
  value: string;
  info?: boolean;
}

export interface Generated {
  expr: string;
  stored: boolean;
}

export interface ColumnSnap {
  name: string;
  position: number;
  dataType: string;
  nullable: boolean;
  default: string | null;
  identity: "ALWAYS" | "BY DEFAULT" | null;
  generated: Generated | null;
  collation: string | null;
  charset: string | null;
  extra: string[];
  enumType: string | null;
}

export interface IndexKey {
  expr: string;
  column: boolean;
  desc: boolean;
  nullsFirst: boolean | null;
  prefix: number | null;
  opclass: string | null;
  collation: string | null;
}

export interface IndexSnap {
  name: string;
  unique: boolean;
  method: string;
  keys: IndexKey[];
  include: string[];
  predicate: string | null;
  nullsNotDistinct: boolean;
  visible: boolean;
  definition: string;
}

export interface FkRef {
  schema: string;
  table: string;
  columns: string[];
  onUpdate: string;
  onDelete: string;
  matchType: string;
}

export type ConstraintKind = "primary key" | "unique" | "foreign key" | "check" | "exclusion";

export interface ConstraintSnap {
  name: string;
  kind: ConstraintKind;
  columns: string[];
  definition: string;
  references: FkRef | null;
  check: string | null;
  validated: boolean;
  enforced: boolean;
  deferrable: string | null;
  nullsNotDistinct: boolean;
}

export interface TableSnap {
  name: string;
  kind: "table" | "partitioned table" | "foreign table";
  props: Prop[];
  columns: ColumnSnap[];
  indexes: IndexSnap[];
  constraints: ConstraintSnap[];
}

export interface ViewSnap {
  name: string;
  materialized: boolean;
  definition: string | null;
  columns: string[];
  props: Prop[];
}

export interface EnumSnap {
  name: string;
  values: string[];
}

export interface SeqSnap {
  name: string;
  dataType: string;
  start: string;
  increment: string;
  min: string;
  max: string;
  cache: string;
  cycle: boolean;
  ownedBy: string | null;
  identity: boolean;
}

export interface SchemaProps {
  name: string;
  props: Prop[];
}

export type Status = "added" | "removed" | "modified" | "same" | "uncertain";
export type Change = "same" | "changed" | "info" | "uncertain";
export type Kind = "schema" | "table" | "column" | "index" | "constraint" | "view" | "enum" | "sequence";

export interface Row {
  prop: string;
  source: string | null;
  target: string | null;
  change: Change;
}

/** The object behind an item, by kind. */
export interface Objects {
  schema: SchemaProps;
  table: TableSnap;
  column: ColumnSnap;
  index: IndexSnap;
  constraint: ConstraintSnap;
  view: ViewSnap;
  enum: EnumSnap;
  sequence: SeqSnap;
}

export interface Item<K extends Kind = Kind> {
  id: string;
  parent: string | null;
  kind: K;
  schema: string;
  table: string | null;
  name: string;
  targetName: string | null;
  status: Status;
  rows: Row[];
  notes: string[];
  source: Objects[K] | null;
  target: Objects[K] | null;
}

export interface SchemaInfo {
  name: string;
  exists: boolean;
  complete: boolean;
  reason: string | null;
}

export interface SideInfo {
  connId: string;
  connName: string;
  environment: "production" | "staging" | "local" | null;
  engine: Engine;
  serverVersion: string;
  version: [number, number, number];
  database: string;
  startedMs: number;
  finishedMs: number;
  schemas: SchemaInfo[];
}

export interface Comparison {
  source: SideInfo;
  target: SideInfo;
  pairs: [string, string][];
  items: Item[];
  complete: boolean;
}

export interface Step {
  done: number;
  total: number;
  label: string;
}
