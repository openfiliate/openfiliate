declare module "*.jpg" {
  const src: string;
  export default src;
}
declare module "*.png" {
  const src: string;
  export default src;
}
declare module "*.webp" {
  const src: string;
  export default src;
}

// Vite's lazy module globbing (used to load each language file only when needed).
interface ImportMeta {
  glob<T = unknown>(patterns: string | string[]): Record<string, () => Promise<T>>;
}
