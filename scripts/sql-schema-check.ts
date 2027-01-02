/**
 * Static guard: every SQL statement the code hands to `.prepare(...)` / `.exec(...)` must compile
 * against the real schema.
 *
 * SQLite's `prepare` resolves every table and column without executing anything, so a statement
 * that names a column the schema never had (a bug that otherwise only shows up as a runtime 500, or
 * worse, inside a `.catch(() => null)` that silently changes behaviour) fails here instead.
 *
 * How it works:
 *  1. The caller builds in-memory `node:sqlite` databases with the real schema (the same
 *     `applyDataPlaneSchema` / `applyControlPlaneSchema` the workers run).
 *  2. Source files are parsed with the TypeScript compiler. For each `.prepare(x)` / `.exec(x)`
 *     call, `x` is evaluated statically: string and template literals, `+` concatenation, local
 *     `const`/`let` bindings (including `sql += "..."` appends), conditional expressions (every
 *     branch is checked) and simple const lookups are followed.
 *  3. Interpolations that cannot be resolved get a context-appropriate stand-in (`?` for a value,
 *     `1=1` for a predicate, nothing for an optional clause). If no stand-in compiles because the
 *     dynamic part is itself an identifier (a table or column name), the statement is reported as
 *     "unchecked" rather than guessed at.
 *  4. Each concrete statement is prepared against the database its receiver targets (`CONTROL_DB`
 *     -> control plane, `DB`/`CELL_DB` -> data plane, Durable Object `ctx.storage.sql` -> the
 *     schema that Durable Object creates in the same file; an unknown receiver passes if it
 *     compiles against any of the candidate databases).
 *
 *  5. `CREATE TABLE IF NOT EXISTS` issued by request code (tables created lazily, right before use)
 *     is applied to the target schema first and listed in `report.lazyTables`.
 *
 * Used by tests/sql-against-schema.test.ts here and by the same-named test in openfiliate-cloud
 * (which imports this file through the sibling checkout, like its other OSS imports):
 *   pnpm vitest run tests/sql-against-schema.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { sqlContains, sqlStartsWith } from "../packages/core/src/sql-text.js";

/** SQL made by a function of one fixed column: evaluated, so the column is checked too. */
const COLUMN_HELPERS: Record<string, (column: string) => string> = { sqlContains, sqlStartsWith };

export type DbTarget = string;

export interface SqlCheckDatabase {
  name: DbTarget;
  db: DatabaseSync;
}

export interface SqlCheckOptions {
  /** Repository root; reported file paths are relative to it. */
  root: string;
  /** Files to scan (absolute or root-relative). */
  files: string[];
  /** Named schemas. */
  databases: SqlCheckDatabase[];
  /**
   * Maps a call's receiver text (e.g. `env.CONTROL_DB`, `this.env.DB`, `db`) to the databases it may
   * target. Returning several names means "unknown: passes if it compiles against any of them".
   */
  classifyReceiver: (receiver: string, file: string) => DbTarget[];
  /** Calls inside functions with these names are skipped (schema migration code). */
  skipFunctions?: string[];
}

export interface SqlStatementResult {
  file: string;
  line: number;
  receiver: string;
  targets: DbTarget[];
  sql: string;
  status: "ok" | "failed" | "unchecked" | "ddl" | "skipped";
  error?: string;
  /** Which database it compiled against (ok) or the errors per database (failed). */
  detail?: string;
  /** Every concrete statement that compiled (one per branch), with the database it compiled on. */
  compiled?: Array<{ db: DatabaseSync; dbName: DbTarget; sql: string }>;
}

export interface SqlCheckReport {
  results: SqlStatementResult[];
  /** Tables created on demand by application code (applied to the schema before checking). */
  lazyTables: SqlStatementResult[];
  ok: SqlStatementResult[];
  failed: SqlStatementResult[];
  unchecked: SqlStatementResult[];
  ddl: SqlStatementResult[];
  skipped: SqlStatementResult[];
}

/** Applies a D1-shaped async schema function to a fresh node:sqlite database. */
export async function makeSchemaDb(
  apply: (d1: D1DatabaseLike) => Promise<void>,
): Promise<DatabaseSync> {
  const sq = new DatabaseSync(":memory:");
  await apply(d1Shim(sq));
  return sq;
}

// Minimal structural D1 so this file does not depend on @cloudflare/workers-types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type D1DatabaseLike = any;

export function d1Shim(sq: DatabaseSync): D1DatabaseLike {
  const stmt = (sql: string, bound: unknown[] = []): unknown => ({
    bind: (...args: unknown[]) => stmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async (col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      return col ? row[col] : row;
    },
    all: async () => ({ results: sq.prepare(sql).all(...(bound as never[])), success: true }),
    raw: async () => sq.prepare(sql).all(...(bound as never[])).map((r) => Object.values(r as object)),
    run: async () => {
      const info = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(info.changes ?? 0) } };
    },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    exec: async (sql: string) => {
      sq.exec(sql);
      return { count: 1, duration: 0 };
    },
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Static evaluation of SQL arguments
// ---------------------------------------------------------------------------------------------

/** A piece of a statement: literal text, or a dynamic hole we could not resolve. */
type Piece = { kind: "text"; text: string } | { kind: "hole"; source: string };
type Variant = Piece[];

const MAX_VARIANTS = 16;
const HOLE = "\u0000";

function cartesian(parts: Variant[][]): Variant[] {
  let acc: Variant[] = [[]];
  for (const options of parts) {
    const next: Variant[] = [];
    for (const a of acc) {
      for (const b of options) {
        next.push([...a, ...b]);
        if (next.length >= MAX_VARIANTS) break;
      }
      if (next.length >= MAX_VARIANTS) break;
    }
    acc = next;
  }
  return acc;
}

class Evaluator {
  /** Loop variables pinned to one element of the array they iterate (see evalWithLoopBindings). */
  private overrides = new Map<ts.Node, ts.Expression>();

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly sf: ts.SourceFile,
  ) {}

  /**
   * `for (const t of ["a", "b"])` / `for (const [tbl, pk] of SPECS)` / `for (const k of
   * Object.keys(OBJ))` over a literal: evaluate the statement once per element, with the loop
   * variables bound to that element (so correlated pairs such as table + key column stay paired).
   */
  evalWithLoopBindings(node: ts.Expression): Variant[] {
    const loops = new Map<ts.ForOfStatement, ts.Expression[]>();
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n)) {
        const decl = this.declarationOf(n);
        const loop = decl ? forOfOf(decl) : undefined;
        if (loop && !loops.has(loop)) {
          const elems = this.literalElements(loop.expression);
          if (elems) loops.set(loop, elems);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    const [first] = loops.entries();
    if (!first) return this.eval(node);
    const [loop, elems] = first; // one level of loop expansion is enough for this codebase
    const out: Variant[] = [];
    for (const el of elems) {
      const pinned = bindLoopVariable(loop, el);
      if (!pinned) return this.eval(node);
      for (const [d, e] of pinned) this.overrides.set(d, e);
      out.push(...this.eval(node));
      for (const d of pinned.keys()) this.overrides.delete(d);
      if (out.length >= 128) break;
    }
    return out;
  }

  private literalElements(expr: ts.Expression): ts.Expression[] | null {
    let e = expr;
    if (ts.isIdentifier(e)) {
      const decl = this.declarationOf(e);
      if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer) return null;
      e = decl.initializer;
    }
    while (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isArrayLiteralExpression(e)) return e.elements.filter((x) => !ts.isSpreadElement(x));
    // Object.keys(LITERAL)
    if (
      ts.isCallExpression(e) &&
      e.expression.getText(this.sf) === "Object.keys" &&
      e.arguments.length === 1 &&
      ts.isIdentifier(e.arguments[0]!)
    ) {
      const decl = this.declarationOf(e.arguments[0] as ts.Identifier);
      let init = decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
      while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init))) init = init.expression;
      if (!init || !ts.isObjectLiteralExpression(init)) return null;
      return init.properties.flatMap((p) =>
        p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
          ? [ts.factory.createStringLiteral(p.name.text)]
          : [],
      );
    }
    return null;
  }

  private hole(node: ts.Node): Variant[] {
    return [[{ kind: "hole", source: node.getText(this.sf) }]];
  }

  eval(node: ts.Expression, depth = 0, usePos = node.getStart(this.sf)): Variant[] {
    if (depth > 8) return this.hole(node);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
      return this.eval(node.expression, depth + 1, usePos);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return [[{ kind: "text", text: node.text }]];
    }
    if (ts.isNumericLiteral(node)) return [[{ kind: "text", text: node.text }]];
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 1) {
      const helper = COLUMN_HELPERS[node.expression.text];
      const column = node.arguments[0]!;
      if (helper && ts.isStringLiteral(column)) return [[{ kind: "text", text: helper(column.text) }]];
    }
    if (ts.isTemplateExpression(node)) {
      const parts: Variant[][] = [[[{ kind: "text", text: node.head.text }]]];
      for (const span of node.templateSpans) {
        parts.push(this.eval(span.expression, depth + 1, usePos));
        parts.push([[{ kind: "text", text: span.literal.text }]]);
      }
      return cartesian(parts);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return cartesian([this.eval(node.left, depth + 1, usePos), this.eval(node.right, depth + 1, usePos)]);
    }
    if (ts.isConditionalExpression(node)) {
      const a = this.eval(node.whenTrue, depth + 1, usePos);
      const b = this.eval(node.whenFalse, depth + 1, usePos);
      return [...a, ...b].slice(0, MAX_VARIANTS);
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      return [...this.eval(node.left, depth + 1, usePos), ...this.eval(node.right, depth + 1, usePos)].slice(
        0,
        MAX_VARIANTS,
      );
    }
    if (ts.isIdentifier(node)) return this.evalIdentifier(node, depth, usePos);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      // Const object lookups like SQL.selectFoo or TABLES[kind] (all values when the key is dynamic).
      const resolved = this.evalPropertyAccess(node, depth, usePos);
      if (resolved) return resolved;
    }
    return this.hole(node);
  }

  private declarationOf(id: ts.Identifier): ts.Declaration | undefined {
    const sym = this.checker.getSymbolAtLocation(id);
    const decl = sym?.valueDeclaration ?? sym?.declarations?.[0];
    if (decl && ts.isShorthandPropertyAssignment(decl)) return undefined;
    return decl;
  }

  private evalIdentifier(id: ts.Identifier, depth: number, usePos: number): Variant[] {
    const decl = this.declarationOf(id);
    const pinned = decl ? this.overrides.get(decl) : undefined;
    if (pinned) return this.eval(pinned, depth + 1, usePos);
    if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer || decl.getSourceFile() !== this.sf) {
      return this.hole(id);
    }
    const list = decl.parent;
    const isConst = ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
    let variants = this.eval(decl.initializer, depth + 1, usePos);
    if (isConst) return variants;
    // `let sql = "..."; if (x) sql += " AND y = ?";` -> append every `+=` that precedes the use
    // (the "all optional filters on" variant, which references the most columns). A plain
    // re-assignment makes the value unknowable.
    const scope = findEnclosingFunctionOrFile(decl);
    let unknowable = false;
    const appends: ts.Expression[] = [];
    const visit = (n: ts.Node): void => {
      if (
        ts.isBinaryExpression(n) &&
        ts.isIdentifier(n.left) &&
        n.left.text === id.text &&
        n.getStart(this.sf) < usePos &&
        this.declarationOf(n.left) === decl
      ) {
        if (n.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) appends.push(n.right);
        else if (n.operatorToken.kind === ts.SyntaxKind.EqualsToken) unknowable = true;
      }
      ts.forEachChild(n, visit);
    };
    visit(scope);
    if (unknowable) return this.hole(id);
    for (const app of appends) variants = cartesian([variants, this.eval(app, depth + 1, usePos)]);
    return variants;
  }

  private evalPropertyAccess(
    node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    depth: number,
    usePos: number,
  ): Variant[] | null {
    if (!ts.isIdentifier(node.expression)) return null;
    const decl = this.declarationOf(node.expression);
    if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer || decl.getSourceFile() !== this.sf) return null;
    let init: ts.Expression = decl.initializer;
    while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init)) {
      init = init.expression;
    }
    if (!ts.isObjectLiteralExpression(init)) return null;
    const props = new Map<string, ts.Expression>();
    for (const p of init.properties) {
      if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
        props.set(p.name.text, p.initializer);
      }
    }
    let key: string | null = null;
    if (ts.isPropertyAccessExpression(node)) key = node.name.text;
    else if (ts.isStringLiteral(node.argumentExpression)) key = node.argumentExpression.text;
    if (key !== null) {
      const v = props.get(key);
      return v ? this.eval(v, depth + 1, usePos) : null;
    }
    const all: Variant[] = [];
    for (const v of props.values()) all.push(...this.eval(v, depth + 1, usePos));
    return all.length > 0 ? all.slice(0, MAX_VARIANTS) : null;
  }
}

/**
 * If `id` is a parameter of a named local function, returns the expressions passed for it at every
 * call of that function in the same file; otherwise null.
 */
function helperCallArguments(checker: ts.TypeChecker, sf: ts.SourceFile, id: ts.Identifier): ts.Expression[] | null {
  const sym = checker.getSymbolAtLocation(id);
  const param = sym?.valueDeclaration;
  if (!param || !ts.isParameter(param) || !ts.isIdentifier(param.name)) return null;
  const fn = param.parent;
  const idx = fn.parameters.indexOf(param);
  let fnNameNode: ts.Node | undefined;
  if (ts.isFunctionDeclaration(fn) && fn.name) fnNameNode = fn.name;
  else if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent)) {
    fnNameNode = fn.parent.name;
  }
  if (!fnNameNode || !ts.isIdentifier(fnNameNode)) return null;
  const fnSym = checker.getSymbolAtLocation(fnNameNode);
  if (!fnSym) return null;
  const out: ts.Expression[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && checker.getSymbolAtLocation(n.expression) === fnSym) {
      const a = n.arguments[idx];
      if (a) out.push(a);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The for-of statement that declares `decl` as its loop variable (or a destructured part of it). */
function forOfOf(decl: ts.Node): ts.ForOfStatement | undefined {
  let n: ts.Node = decl;
  while (ts.isBindingElement(n) || ts.isArrayBindingPattern(n) || ts.isObjectBindingPattern(n)) n = n.parent;
  if (!ts.isVariableDeclaration(n)) return undefined;
  const list = n.parent;
  if (ts.isVariableDeclarationList(list) && ts.isForOfStatement(list.parent) && list.parent.initializer === list) {
    return list.parent;
  }
  return undefined;
}

/** Maps each loop-variable declaration to its value for one array element; null if unsupported. */
function bindLoopVariable(loop: ts.ForOfStatement, element: ts.Expression): Map<ts.Node, ts.Expression> | null {
  const list = loop.initializer as ts.VariableDeclarationList;
  const decl = list.declarations[0];
  if (!decl) return null;
  const out = new Map<ts.Node, ts.Expression>();
  if (ts.isIdentifier(decl.name)) {
    out.set(decl, element);
    return out;
  }
  if (ts.isArrayBindingPattern(decl.name)) {
    let el = element;
    while (ts.isAsExpression(el) || ts.isParenthesizedExpression(el)) el = el.expression;
    if (!ts.isArrayLiteralExpression(el)) return null;
    decl.name.elements.forEach((b, i) => {
      const v = el.elements[i];
      if (ts.isBindingElement(b) && ts.isIdentifier(b.name) && v) out.set(b, v);
    });
    return out;
  }
  if (ts.isObjectBindingPattern(decl.name)) {
    let el = element;
    while (ts.isAsExpression(el) || ts.isParenthesizedExpression(el)) el = el.expression;
    if (!ts.isObjectLiteralExpression(el)) return null;
    for (const b of decl.name.elements) {
      const key = b.propertyName && ts.isIdentifier(b.propertyName) ? b.propertyName.text : ts.isIdentifier(b.name) ? b.name.text : null;
      const prop = el.properties.find(
        (p) => ts.isPropertyAssignment(p) && p.name && ts.isIdentifier(p.name) && p.name.text === key,
      ) as ts.PropertyAssignment | undefined;
      if (prop) out.set(b, prop.initializer);
    }
    return out;
  }
  return null;
}

function findEnclosingFunctionOrFile(node: ts.Node): ts.Node {
  let n: ts.Node | undefined = node.parent;
  while (n) {
    if (ts.isFunctionLike(n) || ts.isSourceFile(n)) return n;
    n = n.parent;
  }
  return node.getSourceFile();
}

function enclosingFunctionNames(node: ts.Node): string[] {
  const names: string[] = [];
  let n: ts.Node | undefined = node.parent;
  while (n) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)) {
      names.push(n.name.text);
    } else if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent)) {
      if (ts.isIdentifier(n.parent.name)) names.push(n.parent.name.text);
    }
    n = n.parent;
  }
  return names;
}

// ---------------------------------------------------------------------------------------------
// Turning variants into concrete SQL and checking them
// ---------------------------------------------------------------------------------------------

const SQL_START = /^\s*(?:--[^\n]*\n\s*)*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE|CREATE|ALTER|DROP|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|VACUUM|ANALYZE|EXPLAIN)\b/i;
const DDL_START = /^\s*(?:--[^\n]*\n\s*)*(CREATE|ALTER|DROP|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|VACUUM|ANALYZE)\b/i;

/** Stand-ins for a hole, most plausible first, judged from the SQL text just before it. */
function holeCandidates(before: string): string[] {
  const b = before.replace(/\s+$/, "");
  const lastWord = (/([A-Za-z_]+)$/.exec(b)?.[1] ?? "").toUpperCase();
  const lastChar = b.slice(-1);
  if (["FROM", "JOIN", "INTO", "UPDATE", "TABLE", "EXISTS"].includes(lastWord)) return []; // dynamic table
  if (["WHERE", "AND", "OR", "ON", "HAVING", "WHEN", "NOT"].includes(lastWord)) return ["1=1", "?", ""];
  if (lastChar === "(" || lastChar === "," || /[=<>+\-*/|]$/.test(b) || lastWord === "IN") return ["?", "", "1=1"];
  if (["BY", "SELECT", "SET", "THEN", "ELSE", "LIMIT", "OFFSET", "VALUES"].includes(lastWord)) return ["?", "", "1=1"];
  return ["", "?", "1=1", "NULL"];
}

function concretize(variant: Variant): string[] {
  // Expand holes one at a time (joint combinations capped) using context from preceding text.
  let partial: string[] = [""];
  for (const piece of variant) {
    if (piece.kind === "text") {
      partial = partial.map((p) => p + piece.text);
      continue;
    }
    const next: string[] = [];
    for (const p of partial) {
      const cands = holeCandidates(p);
      if (cands.length === 0) return []; // dynamic identifier: cannot check
      for (const c of cands) {
        next.push(p + (c === "" ? " " : ` ${c} `));
        if (next.length >= 48) break;
      }
    }
    partial = next;
  }
  return partial;
}

function isSyntaxError(msg: string): boolean {
  return /syntax error|incomplete input|unrecognized token|near ".*"/i.test(msg) && !/no such (table|column)/i.test(msg);
}

function splitStatements(sql: string): string[] {
  // Semicolons inside string literals ('AFF_PAYABLE;') don't end a statement.
  return (sql.match(/(?:'(?:[^']|'')*'|[^;'])+/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => s.replace(/^\s*--[^\n]*$/gm, "").trim().length > 0);
}

function tryPrepare(db: DatabaseSync, sql: string): string | null {
  try {
    db.prepare(sql);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// ---------------------------------------------------------------------------------------------
// Durable Object storage schemas (ctx.storage.sql.exec), built from the DDL in the same file
// ---------------------------------------------------------------------------------------------

const DO_SQL_RECEIVER = /(?:storage\.sql|\bsql)$/;

// ---------------------------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------------------------

export function checkSqlAgainstSchema(opts: SqlCheckOptions): SqlCheckReport {
  const absFiles = opts.files.map((f) => (path.isAbsolute(f) ? f : path.join(opts.root, f)));
  const program = ts.createProgram(absFiles, {
    noResolve: true,
    noLib: true,
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    types: [],
  });
  const checker = program.getTypeChecker();
  const dbByName = new Map(opts.databases.map((d) => [d.name, d.db]));
  const results: SqlStatementResult[] = [];
  const skipFns = new Set(opts.skipFunctions ?? []);
  type Site = { call: ts.CallExpression; arg: ts.Expression; at: ts.Node; receiver: string; method: string };
  const fileCtxs: Array<{ sf: ts.SourceFile; rel: string; ev: Evaluator; sites: Site[]; doDb: DatabaseSync | null }> = [];

  for (const abs of absFiles) {
    const sf = program.getSourceFile(abs);
    if (!sf) continue;
    const rel = path.relative(opts.root, abs).split(path.sep).join("/");
    const ev = new Evaluator(checker, sf);
    const calls: Array<{ call: ts.CallExpression; receiver: string; method: string }> = [];
    const visit = (n: ts.Node): void => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        (n.expression.name.text === "prepare" || n.expression.name.text === "exec") &&
        n.arguments.length >= 1
      ) {
        const receiver = n.expression.expression.getText(sf).replace(/\s+/g, "");
        calls.push({ call: n, receiver, method: n.expression.name.text });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);

    // Durable Object SQL: build that object's schema from the DDL it runs in this file.
    let doDb: DatabaseSync | null = null;
    const doCalls = calls.filter((c) => c.method === "exec" && DO_SQL_RECEIVER.test(c.receiver));
    if (doCalls.length > 0) {
      doDb = new DatabaseSync(":memory:");
      for (const c of doCalls) {
        for (const v of ev.eval(c.call.arguments[0]!)) {
          const text = v.every((p) => p.kind === "text") ? v.map((p) => (p as { text: string }).text).join("") : null;
          if (text && DDL_START.test(text)) {
            try {
              doDb.exec(text);
            } catch {
              /* e.g. ALTER ... ADD COLUMN guarded by try/catch in the object itself */
            }
          }
        }
      }
    }

    // A site is one SQL argument to check. `.prepare(sql)` where `sql` is a parameter of a local
    // helper (`const all = (sql: string, ...b) => db.prepare(sql)...`) expands to the arguments
    // passed at each call of that helper in the same file.
    const sites: Site[] = [];
    for (const { call, receiver, method } of calls) {
      const arg = call.arguments[0]!;
      const helperArgs = ts.isIdentifier(arg) ? helperCallArguments(checker, sf, arg) : null;
      if (helperArgs && helperArgs.length > 0) {
        for (const a of helperArgs) sites.push({ call, arg: a, at: a, receiver, method });
      } else {
        sites.push({ call, arg, at: call, receiver, method });
      }
    }

    fileCtxs.push({ sf, rel, ev, sites, doDb });
  }

  // Tables an app creates lazily (`CREATE TABLE IF NOT EXISTS` in request code, right before use)
  // are part of the schema too: apply them, and report them so a test can pin the list.
  const lazyTables: SqlStatementResult[] = [];
  for (const { sf, rel, ev, sites } of fileCtxs) {
    for (const { call, arg, at, receiver, method } of sites) {
      if (method === "exec" && (DO_SQL_RECEIVER.test(receiver) || !/db/i.test(receiver))) continue;
      if (enclosingFunctionNames(call).some((n) => skipFns.has(n))) continue;
      const vs = ev.eval(arg);
      if (vs.length !== 1 || vs[0]!.some((p) => p.kind === "hole")) continue;
      const text = vs[0]!.map((p) => (p as { text: string }).text).join("");
      const m = /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+["`]?(\w+)/i.exec(text);
      if (!m) continue;
      const targets = opts.classifyReceiver(receiver, rel);
      if (targets.length !== 1) continue;
      const d = dbByName.get(targets[0]!);
      if (!d || d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(m[1]!)) continue;
      d.exec(text);
      lazyTables.push({
        file: rel,
        line: sf.getLineAndCharacterOfPosition(at.getStart(sf)).line + 1,
        receiver,
        targets,
        sql: m[1]!,
        status: "ddl",
      });
    }
  }

  for (const { sf, rel, ev, sites, doDb } of fileCtxs) {
    for (const { call, arg, at, receiver, method } of sites) {
      const isDoSql = method === "exec" && DO_SQL_RECEIVER.test(receiver);
      if (method === "exec" && !isDoSql && !/db/i.test(receiver)) continue; // RegExp#exec etc.
      const line = sf.getLineAndCharacterOfPosition(at.getStart(sf)).line + 1;
      const targets = isDoSql ? ["durable-object"] : opts.classifyReceiver(receiver, rel);
      const variants = ev.evalWithLoopBindings(arg);
      const firstText = variants[0]?.map((p) => (p.kind === "text" ? p.text : HOLE)).join("") ?? "";
      const display = firstText.replace(/\s+/g, " ").replace(new RegExp(HOLE, "g"), "${…}").trim();
      const base = { file: rel, line, receiver, targets, sql: display };

      if (enclosingFunctionNames(call).some((n) => skipFns.has(n))) {
        results.push({ ...base, status: "skipped", error: "schema migration code" });
        continue;
      }
      if (!SQL_START.test(firstText)) {
        // Not a literal SQL statement (variable from elsewhere, helper argument, ...).
        if (variants.some((v) => v.length > 0 && v[0]!.kind === "hole")) {
          results.push({ ...base, status: "unchecked", error: "SQL is not statically known" });
        }
        continue;
      }
      if (DDL_START.test(firstText)) {
        results.push({ ...base, status: "ddl" });
        continue;
      }

      const dbs: Array<[string, DatabaseSync]> = isDoSql
        ? [["durable-object", doDb!]]
        : targets.map((t) => {
            const d = dbByName.get(t);
            if (!d) throw new Error(`classifyReceiver returned unknown database "${t}"`);
            return [t, d] as [string, DatabaseSync];
          });

      // Every variant (conditional branch) must compile; a variant passes if any stand-in for its
      // holes compiles on any candidate database.
      let anyUnchecked = false;
      const failures: Array<{ error: string; detail: string; sql: string }> = [];
      const okOn = new Set<string>();
      const compiled: NonNullable<SqlStatementResult["compiled"]> = [];
      for (const v of variants) {
        const concretes = concretize(v);
        if (concretes.length === 0) {
          anyUnchecked = true;
          continue;
        }
        let passed = false;
        const errors: string[] = [];
        // A candidate passes when each of its statements compiles on one of the target databases.
        for (const candidate of concretes) {
          const stmts = method === "exec" ? splitStatements(candidate) : [candidate];
          const okDbs: string[] = [];
          const planned: typeof compiled = [];
          const allOk = stmts.every((sql) => {
            for (const [name, d] of dbs) {
              const err = tryPrepare(d, sql);
              if (err === null) {
                okDbs.push(name);
                planned.push({ db: d, dbName: name, sql });
                return true;
              }
              errors.push(`${name}: ${err}`);
            }
            return false;
          });
          if (allOk) {
            passed = true;
            for (const n of okDbs) okOn.add(n);
            compiled.push(...planned);
            break;
          }
        }
        if (!passed) {
          const hasHoles = v.some((p) => p.kind === "hole");
          const schemaErrors = errors.filter((e) => !isSyntaxError(e));
          if (hasHoles && schemaErrors.length === 0) {
            anyUnchecked = true;
          } else {
            failures.push({
              error: (schemaErrors[0] ?? errors[0] ?? "unknown").replace(/^[^:]+: /, ""),
              detail: [...new Set(errors)].slice(0, 4).join(" | "),
              sql: v
                .map((p) => (p.kind === "text" ? p.text : "${…}"))
                .join("")
                .replace(/\s+/g, " ")
                .trim(),
            });
          }
        }
      }
      if (failures.length > 0) {
        // One result per failing variant (e.g. per table of a loop), so allowlisting stays narrow.
        const seen = new Set<string>();
        for (const f of failures) {
          if (seen.has(f.sql)) continue;
          seen.add(f.sql);
          results.push({ ...base, sql: f.sql, status: "failed", error: f.error, detail: f.detail });
        }
      }
      else if (anyUnchecked && okOn.size === 0)
        results.push({ ...base, status: "unchecked", error: "dynamic identifier in SQL" });
      else results.push({ ...base, status: "ok", detail: [...okOn].join(","), compiled });
    }
  }

  return {
    results,
    lazyTables,
    ok: results.filter((r) => r.status === "ok"),
    failed: results.filter((r) => r.status === "failed"),
    unchecked: results.filter((r) => r.status === "unchecked"),
    ddl: results.filter((r) => r.status === "ddl"),
    skipped: results.filter((r) => r.status === "skipped"),
  };
}

/** Recursively lists source files, skipping build output and dependencies. */
export function listSourceFiles(dir: string, exts = [".ts", ".tsx", ".mts"]): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".") || entry.name === "dist") continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (exts.some((e) => entry.name.endsWith(e)) && !entry.name.endsWith(".d.ts") && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(p);
      }
    }
  };
  walk(dir);
  return out.sort();
}

export interface AllowlistEntry {
  /** Root-relative file path. */
  file: string;
  /** Substring of the (whitespace-collapsed) SQL that identifies the statement. */
  sqlIncludes: string;
  reason: string;
}

/** Splits failures into allowlisted / not, and reports allowlist entries that match nothing. */
export function applyAllowlist(
  failed: SqlStatementResult[],
  allowlist: AllowlistEntry[],
): { unexpected: SqlStatementResult[]; staleAllowlist: AllowlistEntry[] } {
  const used = new Set<AllowlistEntry>();
  const unexpected = failed.filter((f) => {
    const hit = allowlist.find((a) => a.file === f.file && f.sql.includes(a.sqlIncludes));
    if (hit) used.add(hit);
    return !hit;
  });
  return { unexpected, staleAllowlist: allowlist.filter((a) => !used.has(a)) };
}

export function formatResult(r: SqlStatementResult): string {
  const sql = r.sql.length > 220 ? `${r.sql.slice(0, 220)}…` : r.sql;
  return `${r.file}:${r.line} [${r.targets.join("|")}] ${r.error ?? ""}\n    ${sql}${r.detail && r.status === "failed" ? `\n    (${r.detail})` : ""}`;
}

/** A statement whose query plan reads more rows than its conditions need. */
export interface ReadCostFinding extends SqlStatementResult {
  /** The SQL as planned (dynamic parts filled in) and the plan steps at fault. */
  planned: string;
  steps: string[];
}

/** Columns that name a few rows. A query that compares one of these must find its rows through it. */
const SPECIFIC =
  "affiliate_id|parent_affiliate_id|campaign_id|customer_id|conversion_id|batch_id|click_id|coupon_id|link_id|payout_item_id|endpoint_id|source_id|ledger_tx_id|external_order_id|alternate_order_id|external_id|stripe_customer_id|normalized_email|normalized_email_hash|referral_handle|short_slug|scope_key|code";
const SPECIFIC_TERM = new RegExp(`(?:\\b(?:(\\w+)\\.)?(?:${SPECIFIC})|(?:LOWER|UPPER)\\((?:(\\w+)\\.)?(?:email|referral_handle|short_slug|code)\\)) (?:=|IN) (?:\\?|\\( ?\\?|LOWER\\(\\?)`, "i");

/**
 * Plans every compiled statement (EXPLAIN QUERY PLAN, no table statistics, like production) and returns
 * - `scans`: statements that read a whole table. Walking a partial index is fine: it holds only the rows of
 *   a work queue, or those with a rarely set column.
 * - `workspaceReads`: statements that name a specific id, code or email and still read every row of the
 *   workspace or program, because SQLite preferred that index.
 * - `repeatedReads`: statements that read a workspace's rows again for every row of another table (each
 *   program, each order). Their cost is the two counts multiplied, and no single step of the plan looks wrong.
 */
export function findCostlyReads(
  results: readonly SqlStatementResult[],
): { scans: ReadCostFinding[]; workspaceReads: ReadCostFinding[]; repeatedReads: ReadCostFinding[] } {
  const partial = new Map<DatabaseSync, Set<string>>();
  const partialIndexes = (db: DatabaseSync) => {
    let set = partial.get(db);
    if (!set) {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql LIKE '% WHERE %'").all() as Array<{ name: string }>;
      partial.set(db, (set = new Set(rows.map((r) => r.name))));
    }
    return set;
  };
  const scans: ReadCostFinding[] = [];
  const workspaceReads: ReadCostFinding[] = [];
  const repeatedReads: ReadCostFinding[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    for (const c of r.compiled ?? []) {
      const planned = c.sql.replace(/\s+/g, " ").trim();
      const key = `${r.file}\n${c.dbName}\n${planned}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const nodes = c.db.prepare(`EXPLAIN QUERY PLAN ${c.sql}`).all() as unknown as PlanNode[];
      const plan = nodes.map((p) => p.detail);
      const tables = new Map<string, string>();
      for (const m of planned.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)(?:\s+(?:AS\s+)?(?!WHERE|SET|ON|JOIN|LEFT|CROSS|INNER|ORDER|GROUP|LIMIT|UNION)(\w+))?/gi)) {
        tables.set(m[1]!, m[1]!);
        if (m[2]) tables.set(m[2], m[1]!);
      }
      const scan = plan.filter((step) => {
        const m = /^SCAN (\w+)(?: USING (?:COVERING )?INDEX (\w+))?/.exec(step);
        if (!m || /VIRTUAL TABLE|CONSTANT ROW|VALUES CLAUSE/.test(step)) return false;
        return tables.has(m[1]!) && !(m[2] && partialIndexes(c.db).has(m[2]));
      });
      if (scan.length) scans.push({ ...r, planned, steps: scan });

      // Optional filters ("? IS NULL OR program_id = ?") can't be looked up; only plain conditions count.
      const plain = planned.replace(/\(\?\d* (?:IS NULL|= '') OR [^()]*\)/gi, "");
      const wide = plan.filter((step) => {
        const m = /^SEARCH (\w+) USING (?:COVERING )?INDEX (\w+) \(((?:org_id|program_id|env_mode)=\?(?: AND )?)+\)/.exec(step);
        if (!m || partialIndexes(c.db).has(m[2]!)) return false;
        const alias = m[1]!;
        return plain.split(/\b(?=SELECT\b)/i).some((part) => {
          const from = new RegExp(`\\b(?:FROM|JOIN|UPDATE)\\s+(?:\\w+\\s+(?:AS\\s+)?)?${alias}\\b`, "i").test(part);
          const t = SPECIFIC_TERM.exec(part);
          return from && t !== null && (t[1] ?? t[2] ?? alias) === alias;
        });
      });
      if (wide.length) workspaceReads.push({ ...r, planned, steps: wide });

      // Deleting a workspace looks for its rows in every table that refers to it: once, not in a loop.
      const repeated = /^DELETE FROM orgs\b/i.test(planned) ? [] : repeatedWorkspaceReads(c.db, nodes);
      if (repeated.length) repeatedReads.push({ ...r, planned, steps: repeated });
    }
  }
  return { scans, workspaceReads, repeatedReads };
}

interface PlanNode {
  id: number;
  parent: number;
  detail: string;
}

/** True when a plan step finds at most one row: by primary key, or by every column of a unique index. */
function findsOneRow(db: DatabaseSync, detail: string): boolean {
  if (/USING INTEGER PRIMARY KEY \(rowid=\?\)/.test(detail)) return true;
  const m = /USING (?:COVERING )?INDEX (\w+) \(([^)]*)\)/.exec(detail);
  if (!m) return false;
  const columns = db.prepare(`PRAGMA index_info(${m[1]})`).all().length;
  const table = db.prepare("SELECT tbl_name FROM sqlite_master WHERE name = ?").get(m[1]!) as { tbl_name: string } | undefined;
  const unique = table && (db.prepare(`PRAGMA index_list(${table.tbl_name})`).all() as Array<{ name: string; unique: number }>).some((i) => i.name === m[1] && i.unique === 1);
  return Boolean(unique) && m[2]!.split(" AND ").filter((t) => /^\w+=\?$/.test(t)).length === columns;
}

/** Plan steps that go through a workspace's rows by workspace (and time, mode or status) inside a loop. */
function repeatedWorkspaceReads(db: DatabaseSync, nodes: readonly PlanNode[]): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isLoop = (n: PlanNode) => /^(?:SCAN|SEARCH) /.test(n.detail) && !/CONSTANT ROW/.test(n.detail) && !findsOneRow(db, n.detail);
  const loopsBefore = (n: PlanNode): PlanNode[] => {
    const siblings = nodes.filter((s) => s.parent === n.parent);
    return siblings.slice(0, siblings.indexOf(n)).filter(isLoop);
  };
  return nodes
    .filter((n) => {
      const columns = /^SEARCH \w+ USING (?:COVERING )?INDEX \w+ \((org_id=\?[^)]*)\)/.exec(n.detail)?.[1];
      if (!columns || !columns.split(" AND ").every((t) => /^(?:org_id|env_mode|status|\w+_at)[<>=]/.test(t)) || findsOneRow(db, n.detail)) return false;
      if (loopsBefore(n).length) return true;
      // Inside a correlated subquery the loop is the query around it.
      for (let up = byId.get(n.parent); up; up = byId.get(up.parent)) {
        if (/^CORRELATED/.test(up.detail) && loopsBefore(up).length) return true;
      }
      return false;
    })
    .map((n) => n.detail);
}

export function formatCostlyRead(f: ReadCostFinding): string {
  return `${f.file}:${f.line}\n  ${f.steps.join("\n  ")}\n  ${f.planned.slice(0, 400)}`;
}
