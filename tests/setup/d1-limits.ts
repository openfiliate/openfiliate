/**
 * Tests run SQL on Node's SQLite, which allows far more than production does. D1 and Durable Object storage refuse
 * a LIKE pattern over 50 bytes, more than 100 bound values, and statements over 100 KB:
 * https://developers.cloudflare.com/d1/platform/limits/. With the same limits here, such a query fails in a test
 * instead of in front of a user. (Node versions without `limits` run the tests without them; CI has it.)
 */
import { DatabaseSync } from "node:sqlite";

type Limits = { likePatternLength: number; variableNumber: number; sqlLength: number };
const limited = new WeakSet<DatabaseSync>();
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (this: DatabaseSync, ...args: Parameters<typeof prepare>) {
  const limits = (this as unknown as { limits?: Limits }).limits;
  if (limits && !limited.has(this)) {
    Object.assign(limits, { likePatternLength: 50, variableNumber: 100, sqlLength: 100_000 });
    limited.add(this);
  }
  return prepare.apply(this, args);
} as typeof prepare;
