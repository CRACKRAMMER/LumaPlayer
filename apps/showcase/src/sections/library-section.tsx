/**
 * The library surface, in every state it has.
 *
 * `LibraryView` takes a `LibraryLoadState<LibraryItemView>` — already-resolved
 * view data — and not a database row, which is what keeps this half of
 * `@luma/media-ui` free of `@luma/library-core`. The showcase builds those views
 * by hand, which is the same thing an application's component tests do.
 *
 * ## Why loading, empty and error are all on screen at once
 *
 * Because they are what actually goes wrong. A grid of posters looks the same in
 * a workbench and in production; a grid whose scan failed, or whose folder has
 * four thousand files and no results for the current filter, is where the
 * design either holds up or does not — and it is the state nobody renders while
 * building the happy path.
 */

import { useState } from "react";

import type { MediaMetadata } from "@luma/media-core";
import { LibraryView, libraryItemView, libraryState } from "@luma/media-ui";
import type { LibraryItemInput, LibraryItemView } from "@luma/media-ui";
import { Button } from "@luma/ui";

import { Section, Specimen } from "../components/specimen";

/** The two facts a card paints, without a probe or a database. */
interface DemoItem {
  readonly id: string;
  readonly title: string;
  readonly kind: LibraryItemInput["kind"];
  readonly duration?: number;
  readonly width?: number;
  readonly height?: number;
  readonly year?: number;
  readonly favourite?: boolean;
  readonly missing?: boolean;
  /** Seconds in, for the resume bar. Omitted means "not started". */
  readonly resume?: { readonly position: number; readonly fraction: number };
}

const DEMO: readonly DemoItem[] = [
  {
    id: "item-1",
    title: "The Long Afternoon",
    kind: "video",
    duration: 7180,
    width: 3840,
    height: 2160,
    year: 2019,
    resume: { position: 4210, fraction: 0.59 },
  },
  { id: "item-2", title: "Harbour Lights", kind: "video", duration: 5400, width: 1920, height: 1080, year: 2021 },
  {
    id: "item-3",
    title: "Field Notes, Vol. 2",
    kind: "audio",
    duration: 2712,
    year: 2023,
    favourite: true,
  },
  { id: "item-4", title: "Interference", kind: "video", duration: 3725, width: 1920, height: 1080, year: 2018 },
  { id: "item-5", title: "A Quiet Signal", kind: "audio", duration: 1980, year: 2022 },
  {
    id: "item-6",
    title: "What the Tape Kept",
    kind: "video",
    duration: 6300,
    width: 1280,
    height: 720,
    year: 2016,
    resume: { position: 120, fraction: 0.02 },
  },
  { id: "item-7", title: "Cover scan", kind: "image", width: 2400, height: 3600 },
  {
    id: "item-8",
    title: "Winter Reel",
    kind: "video",
    duration: 4500,
    width: 1920,
    height: 1080,
    year: 2020,
    missing: true,
  },
];

/** A `LibraryItemInput` and its resume affordance, as the two the model wants. */
function toItem(item: DemoItem): { readonly input: LibraryItemInput; readonly view: LibraryItemView } {
  const metadata: MediaMetadata = { title: item.title, ...(item.year === undefined ? {} : { year: item.year }) };
  const input: LibraryItemInput = {
    id: item.id,
    kind: item.kind,
    metadata,
    facts: {
      ...(item.duration === undefined ? {} : { duration: item.duration }),
      ...(item.width === undefined ? {} : { width: item.width }),
      ...(item.height === undefined ? {} : { height: item.height }),
    },
    ...(item.favourite === undefined ? {} : { favourite: item.favourite }),
    // Only ever set *when* it is missing: `missingAt` is a timestamp, and a
    // falsy 0 would be a timestamp too. An item that was found carries nothing.
    ...(item.missing === true ? { missingAt: Date.now() } : {}),
  };

  return {
    input,
    view: libraryItemView(input, item.resume === undefined ? {} : { resume: item.resume }),
  };
}

const ITEMS = DEMO.map(toItem);
const VIEWS = ITEMS.map((entry) => entry.view);

export function LibrarySection() {
  // A workbench's callbacks have to *do* something, and the console is not
  // something: a workbench whose only evidence that a callback fired is a line
  // in a devtools panel is a workbench that cannot be looked at. What is
  // selected and how many times a retry was asked for is shown on the page.
  const [selected, setSelected] = useState<string | null>(null);
  const [retries, setRetries] = useState(0);

  return (
    <Section
      title="Library components"
      summary="The grid, the list, and the four states a load can be in. Everything here is a pure function of already-resolved view data — no database, no scanner, no platform. A poster is a title, a subtitle a duration; whether they came from a probe or from a test fixture is not this package's business."
    >
      <Specimen
        label="Grid"
        note="Rows are the model's, not the DOM's: `rowsOf` is a pure function, which is what lets the grid be virtualised later without changing what a row is."
        block
      >
        <LibraryView
          className="h-[36rem]"
          state={libraryState(VIEWS)}
          label="Library"
          presentation="grid"
          onSelect={setSelected}
        />
        {/* Outside the box on purpose: the selection is the *screen's* state,
            and a view that painted a highlight itself would be a view that has
            an opinion about what selecting means. */}
        <p className="text-xs text-text-muted">
          selected: <span className="font-mono text-text">{selected ?? "—"}</span>
        </p>
      </Specimen>

      <Specimen label="List" note="The same views, one row each." block>
        <LibraryView
          className="h-[28rem]"
          state={libraryState(VIEWS)}
          label="Library, as a list"
          presentation="list"
        />
      </Specimen>

      <div className="grid gap-4 lg:grid-cols-3">
        <Specimen label="Loading" note="Skeletons, not a spinner: the shape of what is coming." block>
          <LibraryView className="h-64" state={libraryState([], { loading: true })} label="Loading" />
        </Specimen>

        <Specimen label="Empty" note="Empty is a first-run, not a failure — so it gets an action." block>
          <LibraryView
            className="h-64"
            state={libraryState([])}
            label="Nothing yet"
            emptyTitle="No media yet"
            emptyDescription="Add a folder and Luma will index what is in it."
            emptyAction={<Button size="sm">Add a folder</Button>}
          />
        </Specimen>

        <Specimen
          label="Error"
          note="Retryable, and it says so — the button only appears when the screen passes one."
          block
        >
          <LibraryView
            className="h-64"
            state={libraryState([], { error: "The library could not be read." })}
            label="Failed"
            onRetry={() => setRetries((count) => count + 1)}
          />
          {/* The count, not a message: retrying does not succeed here, and a
              specimen that pretended it had would be showing the happy path
              again. What it proves is that the button is wired. */}
          <p className="text-xs text-text-muted">
            retried <span className="font-mono text-text">{String(retries)}</span> time(s) — and the
            error is still the same one, because nothing here re-scans anything.
          </p>
        </Specimen>
      </div>

      <Specimen
        label="The model, on its own"
        note="Each view is data, and it is exported because a consumer with a different visual design should be able to reuse the decision without reusing the markup."
        block
      >
        <div className="w-full overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-text-muted">
              <tr>
                <th className="py-2 pr-4 font-medium">id</th>
                <th className="py-2 pr-4 font-medium">title</th>
                <th className="py-2 pr-4 font-medium">subtitle</th>
                <th className="py-2 pr-4 font-medium">duration</th>
                <th className="py-2 pr-4 font-medium">meta</th>
                <th className="py-2 font-medium">resume</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {VIEWS.map((view) => (
                <tr key={view.id} className="border-t border-border">
                  <td className="py-2 pr-4">{view.id}</td>
                  <td className="py-2 pr-4">{view.title}</td>
                  <td className="py-2 pr-4 text-text-muted">{view.subtitle ?? "—"}</td>
                  <td className="py-2 pr-4 text-text-muted">{view.durationLabel}</td>
                  <td className="py-2 pr-4 text-text-muted">{view.metaLabel ?? "—"}</td>
                  <td className="py-2 text-text-muted">
                    {view.resumeLabel ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Specimen>
    </Section>
  );
}
