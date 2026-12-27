/*
 * Set the theme before the first paint.
 *
 * Kept as a synchronous external script (rather than an inline `<script>`) so
 * the web build can enforce `script-src 'self'` without `'unsafe-inline'`, while
 * still blocking first paint so dark-mode users never see a white flash.
 *
 * Kept in sync across `apps/{web,desktop,showcase}/public/theme-boot.js` and
 * `@luma/tokens` by `tests/architecture/theme-boot.test.ts`.
 */
(function () {
  try {
    const stored = localStorage.getItem("luma.theme");
    if (stored === "light" || stored === "dark" || stored === "system") {
      document.documentElement.setAttribute("data-theme", stored);
    }
  } catch {
    /* Storage is blocked; the OS preference is a fine answer. */
  }
})();
