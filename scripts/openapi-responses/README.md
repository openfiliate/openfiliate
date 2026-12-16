# Response schemas from real responses

`packages/core/src/openapi-inferred-responses.ts` gives most REST operations a response schema. It is
generated from the responses the API actually returns while the test suite runs, so it describes the
server as it is. Hand-written schemas (`openapi-resources.ts`, `openapi-operations.ts`) take precedence.

Regenerate it after changing what a route returns (or adding a route):

```bash
pnpm openapi:responses
```

This runs the whole Vitest suite with `record-setup.ts` (which records every 2xx JSON response from
`/v1/*` and `/portal/api/*` into `.openapi-recordings/`, git-ignored) and then `infer.mts`, which merges
the samples per operation: a field is required only when every recorded response had it, nullable when
any was null, and left untyped when it was always null. Routes only some tests reach are driven by
`tests/openapi-response-coverage.test.ts`; add a call there for a new route no other test covers.

`tests/openapi-response-schemas.test.ts` checks the hand-written schemas against fresh responses.
