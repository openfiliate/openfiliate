/**
 * Searching with typed text in SQL. D1 refuses a `LIKE` pattern over 50 bytes, and in a pattern `%` and `_`
 * mean "anything", so text from a person is compared with `instr` instead: any length, every character as typed.
 * Case is ignored for A-Z only, like `LIKE` does. Bind `searchText(q)`, once per condition.
 */
export const sqlContains = (column: string): string => `instr(LOWER(${column}), ?) > 0`;

export const sqlStartsWith = (column: string): string => `instr(LOWER(${column}), ?) = 1`;

/** The text to bind: SQLite's `LOWER` changes A-Z only, so this does too ("É" stays "É"). */
export const searchText = (q: string): string => q.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
