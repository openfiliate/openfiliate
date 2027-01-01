import { TenantProgramMark } from "./BrandLogo.js";

export interface ProgramChoice {
  id: string;
  name: string;
}

/** The address of this page for one program: `?program=<id>` replaces whatever named a program before. */
export function programPageHref(programId: string, location: { pathname: string; search: string }, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(location.search);
  for (const key of ["program", "programId", "slug"]) params.delete(key);
  for (const [key, value] of Object.entries({ program: programId, ...extra })) params.set(key, value);
  return `${location.pathname}?${params.toString()}`;
}

/**
 * "Which program?" on a portal address several brands share. The page never picks one itself: links that
 * name their program skip this, and everyone else chooses by brand name.
 */
export function ProgramChooser({
  title,
  hint,
  programs,
  onChoose,
  disabled,
}: {
  title: string;
  hint?: string;
  programs: ProgramChoice[];
  onChoose: (programId: string) => void;
  disabled?: boolean;
}) {
  return (
    <section className="of-stack" style={{ gap: 10 }} aria-labelledby="of-program-chooser-title" data-testid="program-chooser">
      <h2 id="of-program-chooser-title" style={{ margin: 0, fontSize: 18 }}>
        {title}
      </h2>
      {hint && (
        <p className="of-muted" style={{ margin: 0 }}>
          {hint}
        </p>
      )}
      <ul className="of-stack" style={{ gap: 8, listStyle: "none", margin: 0, padding: 0 }}>
        {programs.map((program) => (
          <li key={program.id}>
            <button
              type="button"
              className="of-btn of-btn-lg"
              disabled={disabled}
              onClick={() => onChoose(program.id)}
              style={{ width: "100%", justifyContent: "flex-start", gap: 10, whiteSpace: "normal", textAlign: "start" }}
            >
              <TenantProgramMark brandName={program.name} size={24} />
              <span style={{ overflowWrap: "anywhere" }}>{program.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
