import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `useAccessibleDialogEffects` (ModalDialog / SlideOverDrawer) must not re-run its focus effect when the
 * parent re-renders with a new inline `onClose`: the effect's cleanup returns focus to the opener, so a
 * re-run on every keystroke pulled focus out of the dialog's fields.
 *
 * No DOM renderer is installed, so React's `useEffect`/`useRef` are replaced with a tiny recorder that
 * applies React's own rule: an effect re-runs only when some dependency changes under `Object.is`.
 */
type EffectFn = () => void | (() => void);
const hookState = vi.hoisted(() => ({
  effects: [] as Array<{ fn: () => void | (() => void); deps?: readonly unknown[] }>,
  refs: [] as Array<{ current: unknown }>,
  refIndex: 0,
}));

vi.mock("../packages/ui/node_modules/react/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../packages/ui/node_modules/react/index.js")>();
  const useEffect = (fn: EffectFn, deps?: readonly unknown[]) => {
    hookState.effects.push({ fn, deps });
  };
  const useRef = (initial: unknown) => {
    const i = hookState.refIndex++;
    if (!hookState.refs[i]) hookState.refs[i] = { current: initial };
    return hookState.refs[i];
  };
  return { ...actual, default: { ...actual, useEffect, useRef }, useEffect, useRef };
});

const { useAccessibleDialogEffects } = await import("../packages/ui/src/components/ConsolePrimitives.js");

/** One "render" of the hook; returns the effect it registered. */
function render(open: boolean, onClose: () => void, containerRef: { current: HTMLDivElement | null }) {
  hookState.refIndex = 0;
  hookState.effects = [];
  useAccessibleDialogEffects(open, onClose, containerRef);
  expect(hookState.effects).toHaveLength(1);
  return hookState.effects[0]!;
}

const depsChanged = (a?: readonly unknown[], b?: readonly unknown[]) =>
  !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.window;
  delete g.document;
  hookState.refs = [];
});

describe("accessible dialog focus effect", () => {
  it("does not re-run (and steal focus) when the parent passes a new onClose", () => {
    const containerRef = { current: null };
    const first = render(true, () => {}, containerRef);
    const second = render(true, () => {}, containerRef);
    expect(depsChanged(first.deps, second.deps)).toBe(false);
    expect(second.deps?.some((d) => typeof d === "function")).toBe(false);
  });

  it("still re-runs when the dialog opens or closes", () => {
    const containerRef = { current: null };
    const closed = render(false, () => {}, containerRef);
    const open = render(true, () => {}, containerRef);
    expect(depsChanged(closed.deps, open.deps)).toBe(true);
  });

  it("Escape calls the latest onClose, not the one from the first render", () => {
    const listeners = new Map<string, (e: unknown) => void>();
    const opener = { focus: vi.fn() };
    g.window = {
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    };
    g.document = { activeElement: opener, body: { style: { overflow: "" } } };
    const containerRef = { current: null };
    const staleClose = vi.fn();
    const latestClose = vi.fn();

    const cleanup = render(true, staleClose, containerRef).fn();
    // Parent re-renders (e.g. a keystroke in a dialog field) with a new inline onClose; React keeps the effect.
    render(true, latestClose, containerRef);
    expect(opener.focus).not.toHaveBeenCalled();

    listeners.get("keydown")?.({ key: "Escape", preventDefault: () => {} });
    expect(latestClose).toHaveBeenCalledTimes(1);
    expect(staleClose).not.toHaveBeenCalled();

    // Closing for real still hands focus back to the opener.
    if (typeof cleanup === "function") cleanup();
    expect(opener.focus).toHaveBeenCalledTimes(1);
  });
});
