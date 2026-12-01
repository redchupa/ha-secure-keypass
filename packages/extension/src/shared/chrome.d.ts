/**
 * Minimal ambient declaration for the `chrome` extension API.
 *
 * `@types/chrome` is not on the dependency allowlist (PLAN.md appendix C), so
 * M0 types the namespace loosely. Replace with `@types/chrome` once approved.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any;
