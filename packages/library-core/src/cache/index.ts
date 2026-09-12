/**
 * Cache accounting (§ 五十五) and temp-file reclamation (§ 五十六).
 *
 * Both modules produce *plans*. Nothing here deletes, moves or reads a file:
 * that is the platform layer's job, and keeping the decision separate is what
 * lets it be tested without a filesystem and previewed in the UI before it is
 * applied.
 */

export * from "./accounting";
export * from "./temp-files";
