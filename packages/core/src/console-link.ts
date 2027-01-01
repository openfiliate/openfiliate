/**
 * A console address that opens the right place for someone with several programs or workspaces: without `org` and
 * `program` it opens whatever they last looked at, which may be another brand. Takes a full URL or a path.
 */
export function consoleLink(url: string, scope: { orgId?: string | null; programId?: string | null }): string {
  if (!url) return url;
  const [beforeHash, hash] = url.split(/#(.*)/s, 2) as [string, string | undefined];
  const [path, query] = beforeHash.split(/\?(.*)/s, 2) as [string, string | undefined];
  const params = new URLSearchParams(query ?? "");
  if (scope.orgId && !params.has("org")) params.set("org", scope.orgId);
  if (scope.programId && !params.has("program")) params.set("program", scope.programId);
  const search = params.toString();
  return `${path}${search ? `?${search}` : ""}${hash === undefined ? "" : `#${hash}`}`;
}
