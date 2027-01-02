/** Why a program that isn't active refuses a call, naming its real status. Renewals of earlier customers still count. */
export function programInactiveError(status: string | null | undefined): { code: "program_inactive"; message: string } {
  const message =
    status === "draft"
      ? "This program is still a draft. Activate it to track clicks and first sales."
      : status === "paused"
        ? "This program is paused. Activate it again to track clicks and first sales."
        : status === "archived"
          ? "This program is archived and takes no new clicks or sales."
          : "This program isn't active.";
  return { code: "program_inactive", message };
}
