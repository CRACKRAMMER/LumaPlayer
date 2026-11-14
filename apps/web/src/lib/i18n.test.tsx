import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTranslator,
  detectDefaultLocale,
  I18nProvider,
  LOCALE_STORAGE_KEY,
  useI18n,
  type Locale,
} from "./i18n";

function collectAllStrings(value: unknown, trail: string[] = []): Array<{ path: string; text: string }> {
  if (typeof value === "string") {
    return [{ path: trail.join("."), text: value }];
  }
  if (typeof value === "function") {
    const fn = value as (...args: unknown[]) => unknown;
    // Exercise dynamic translators with sample strings/numbers to check template output too.
    const samples: unknown[] =
      fn.length === 0 ? [] : fn.length === 1 ? [3] : [4, 2];
    const result = fn(...samples);
    if (typeof result === "string") {
      return [{ path: trail.join("."), text: result }];
    }
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => collectAllStrings(entry, [...trail, String(index)]));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) =>
      collectAllStrings(entry, [...trail, key]),
    );
  }
  return [];
}

function ProbeConsumer() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="title">{t.library.title}</span>
      <button type="button" onClick={() => setLocale(locale === "en" ? "zh-CN" : "en")}>
        toggle
      </button>
    </div>
  );
}

describe("i18n", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("detects default locale from navigator language and respects persisted storage", () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
    expect(detectDefaultLocale()).toBe("en");

    vi.spyOn(navigator, "language", "get").mockReturnValue("zh-TW");
    expect(detectDefaultLocale()).toBe("zh-CN");

    localStorage.setItem(LOCALE_STORAGE_KEY, "en");
    expect(detectDefaultLocale()).toBe("en");
  });

  it("switches locale at runtime and persists to localStorage", () => {
    render(
      <I18nProvider initialLocale="en">
        <ProbeConsumer />
      </I18nProvider>,
    );

    expect(screen.getByTestId("locale")).toHaveTextContent("en");
    expect(screen.getByTestId("title")).toHaveTextContent("Library");
    expect(document.documentElement.lang).toBe("en");

    fireEvent.click(screen.getByRole("button", { name: "toggle" }));

    expect(screen.getByTestId("locale")).toHaveTextContent("zh-CN");
    expect(screen.getByTestId("title")).toHaveTextContent("媒体库");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
  });

  it.each<Locale>(["en", "zh-CN"])(
    "ships %s messages without raw brace characters that break clean-text UI checks",
    (locale) => {
      const dictionary = createTranslator(locale);
      const strings = collectAllStrings(dictionary);
      expect(strings.length).toBeGreaterThan(50);

      for (const entry of strings) {
        expect(entry.text, `${locale}:${entry.path}`).not.toContain("{");
        expect(entry.text, `${locale}:${entry.path}`).not.toContain("}");
      }
    },
  );
});
