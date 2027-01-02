/**
 * Values never become part of an SQL text: they are bound with `?`. Finds, in the sources,
 * - a quoted value built into a statement (`'${value}'`), unless it is a fixed UPPER_CASE constant,
 * - a part that comes from a request (`c.req`, `body`, `args`, `params` …),
 * - a LIKE or GLOB pattern taken from a value (D1 refuses patterns over 50 bytes, and `%` / `_` match anything).
 * Table and column names that are not fixed are found by sql-schema-check.ts.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { listSourceFiles } from "./sql-schema-check.js";

const SQL = /\b(SELECT\s|INSERT\s+(OR\s+\w+\s+)?INTO\s|UPDATE\s+\S+\s+SET\s|DELETE\s+FROM\s|(WHERE|AND|OR)\s+[\w.(]+\s*(=|IN\b|LIKE\b|>|<))/;
const REQUEST = /\bc\.req\b|\b(body|args|params|payload|query)\b(\.|\[|\()/;
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

export function findUnsafeSqlText(source: string, file = "source.ts"): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const add = (node: ts.Node, why: string): void => {
    found.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${why}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = node.getText();
      if (SQL.test(text) && /\b(LIKE|GLOB)\s+((LOWER|UPPER)\()?\?/.test(text)) add(node, "pattern from a value: use sqlContains / sqlStartsWith");
    }
    if (ts.isTemplateExpression(node) && SQL.test(node.getText())) {
      node.templateSpans.forEach((span, i) => {
        const part = span.expression.getText();
        const before = i === 0 ? node.head.text : node.templateSpans[i - 1]!.literal.text;
        if (before.endsWith("'") && !CONSTANT.test(part)) add(span, `quoted value in the SQL text: ${part}`);
        else if (REQUEST.test(part)) add(span, `part of a request in the SQL text: ${part}`);
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

export function findUnsafeSqlTextIn(root: string, dirs = ["packages", "apps"]): string[] {
  return dirs
    .flatMap((d) => listSourceFiles(path.join(root, d)))
    .flatMap((file) => findUnsafeSqlText(fs.readFileSync(file, "utf8"), path.relative(root, file)));
}
