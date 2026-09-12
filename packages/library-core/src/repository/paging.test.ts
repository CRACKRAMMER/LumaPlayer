/**
 * Paging. The limits come from UI code and, on the desktop, from an IPC payload,
 * so the tests here are mostly about what a *bad* request does — an uncapped
 * limit is an allocation that kills the WebView.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  emptyPage,
  pageOf,
  paginate,
  resolvePageRequest,
} from "./paging";

describe("resolvePageRequest", () => {
  it("defaults a request that names nothing", () => {
    expect(resolvePageRequest()).toEqual({ offset: 0, limit: DEFAULT_PAGE_LIMIT });
    expect(resolvePageRequest({})).toEqual({ offset: 0, limit: DEFAULT_PAGE_LIMIT });
  });

  it("caps the limit rather than trusting it", () => {
    // A mistyped `1e9` becomes an allocation of a billion items.
    expect(resolvePageRequest({ limit: 1e9 }).limit).toBe(MAX_PAGE_LIMIT);
    expect(resolvePageRequest({ limit: MAX_PAGE_LIMIT + 1 }).limit).toBe(MAX_PAGE_LIMIT);
    expect(resolvePageRequest({ limit: MAX_PAGE_LIMIT }).limit).toBe(MAX_PAGE_LIMIT);
  });

  it("falls back for a limit that is zero, negative or not a number", () => {
    // Zero is not a meaningful page size and would render an empty grid that
    // looks like an empty library.
    expect(resolvePageRequest({ limit: 0 }).limit).toBe(DEFAULT_PAGE_LIMIT);
    expect(resolvePageRequest({ limit: -5 }).limit).toBe(DEFAULT_PAGE_LIMIT);
    expect(resolvePageRequest({ limit: Number.NaN }).limit).toBe(DEFAULT_PAGE_LIMIT);
    expect(resolvePageRequest({ limit: Number.POSITIVE_INFINITY }).limit).toBe(DEFAULT_PAGE_LIMIT);
  });

  it("floors a fractional request instead of passing it to a store", () => {
    // `LIMIT 10.5` is a syntax error in SQLite and a silent truncation elsewhere.
    expect(resolvePageRequest({ limit: 10.9, offset: 5.9 })).toEqual({ offset: 5, limit: 10 });
  });

  it("clamps a negative or broken offset to the first page", () => {
    expect(resolvePageRequest({ offset: -1 }).offset).toBe(0);
    expect(resolvePageRequest({ offset: Number.NaN }).offset).toBe(0);
  });

  it("accepts a large offset, which is what deep scrolling produces", () => {
    expect(resolvePageRequest({ offset: 1e6 }).offset).toBe(1e6);
  });
});

describe("pageOf", () => {
  it("computes hasMore from the offset, the page size and the total", () => {
    const page = pageOf(["a", "b"], 5, { offset: 0, limit: 2 });
    expect(page.hasMore).toBe(true);

    const last = pageOf(["e"], 5, { offset: 4, limit: 2 });
    expect(last.hasMore).toBe(false);
  });

  it("reports no more rows for an exactly-full final page", () => {
    // The off-by-one that makes a grid show an empty page at the end.
    expect(pageOf(["d", "e"], 5, { offset: 3, limit: 2 }).hasMore).toBe(false);
  });

  it("carries the total so a scrollbar can be sized before the last page", () => {
    const page = pageOf(["a"], 1_024, { offset: 0, limit: 1 });
    expect(page.total).toBe(1_024);
    expect(page.offset).toBe(0);
    expect(page.limit).toBe(1);
  });

  it("does not claim more rows when the page is short of the total", () => {
    // A backend that returned fewer rows than asked for, at the end of the data.
    expect(pageOf(["a"], 1, { offset: 0, limit: 10 }).hasMore).toBe(false);
  });
});

describe("paginate", () => {
  const all = ["a", "b", "c", "d", "e"];

  it("slices the window and reports the unpaged total", () => {
    const page = paginate(all, { offset: 1, limit: 2 });
    expect(page.items).toEqual(["b", "c"]);
    expect(page.total).toBe(5);
    expect(page.hasMore).toBe(true);
  });

  it("agrees with resolvePageRequest about the meaning of a request", () => {
    // Two implementations of "what does offset 10, limit 5 mean" is one too
    // many: the platform backends are asserted against this one.
    expect(paginate(all, { limit: 1e9 }).items).toEqual(all);
    expect(paginate(all, { limit: 0 }).items.length).toBe(all.length);
    expect(paginate(all, { offset: -3, limit: 2 }).items).toEqual(["a", "b"]);
  });

  it("returns an empty page past the end, without throwing", () => {
    const page = paginate(all, { offset: 99, limit: 10 });
    expect(page.items).toEqual([]);
    expect(page.total).toBe(5);
    expect(page.hasMore).toBe(false);
  });

  it("pages an empty collection", () => {
    const page = paginate([], {});
    expect(page.items).toEqual([]);
    expect(page.total).toBe(0);
    expect(page.hasMore).toBe(false);
    expect(page.limit).toBe(DEFAULT_PAGE_LIMIT);
  });
});

describe("emptyPage", () => {
  it("is a well-formed page for a query that matched nothing", () => {
    expect(emptyPage<string>()).toEqual({
      items: [],
      total: 0,
      offset: 0,
      limit: DEFAULT_PAGE_LIMIT,
      hasMore: false,
    });
  });

  it("keeps the request it was given, so a UI can show what it asked for", () => {
    expect(emptyPage<string>({ offset: 40, limit: 20 }).offset).toBe(40);
  });
});
