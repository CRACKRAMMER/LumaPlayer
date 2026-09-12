/**
 * The library: folders, a grid of cards, and the ways to fill it.
 *
 * The screen owns no media logic. It calls `useLibrary` for the data, hands the
 * result straight to `@luma/media-ui`'s `LibraryView`, and renders the states
 * that are about the *library* rather than about a file — nothing added yet,
 * a scan in progress, a scan that failed.
 *
 * ## Why the empty state is a state and not a placeholder
 *
 * "No items" and "no folders" are different situations and get different
 * wording. A user with a folder that a scan found nothing in is looking at a
 * problem with their folder; a user with no folders at all has not started yet
 * and needs the one button that begins. Rendering both as "No media" is how the
 * second user concludes the app is broken.
 */

import { scanBannerText } from "@luma/library-core";
import { LibraryView } from "@luma/media-ui";
import type { LibraryItemView } from "@luma/media-ui";
import { Button } from "@luma/ui";

import { useLibrary } from "../lib/use-library";
import type { LumaSession } from "../lib/session";

export interface LibraryScreenProps {
  readonly session: LumaSession;
  /** The card that was chosen, so the player does not have to re-read it. */
  readonly onOpen: (item: LibraryItemView) => void;
}

export function LibraryScreen({ session, onOpen }: LibraryScreenProps) {
  const { folders, items, state, scanning, scanError, addFolder, reload, rescan } =
    useLibrary(session);
  const banner = scanBannerText(session.scanStatus.current);

  const empty = folders.length === 0;

  return (
    <section aria-labelledby="library-heading" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="library-heading" className="text-base font-medium">
            Library
          </h2>
          <p className="text-sm text-text-muted">
            {folders.length === 0
              ? "Nothing here yet."
              : `${String(folders.length)} ${folders.length === 1 ? "folder" : "folders"} · ${String(items.length)} ${items.length === 1 ? "item" : "items"}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              // Nothing awaits this here: the hook reports its own failures into
              // `scanError`, and a rejected promise with no handler would be a
              // console error the user can do nothing about.
              void rescan();
            }}
            disabled={scanning || folders.length === 0}
          >
            Rescan
          </Button>
          <Button
            onClick={() => {
              void addFolder();
            }}
            disabled={scanning}
          >
            Add folder
          </Button>
        </div>
      </div>

      {scanning ? (
        <p role="status" className="rounded-md bg-surface px-3 py-2 text-sm text-text-muted">
          {banner}
        </p>
      ) : null}

      {scanError !== undefined ? (
        <p role="alert" className="rounded-md bg-surface px-3 py-2 text-sm text-text">
          {scanError}
        </p>
      ) : null}

      <LibraryView
        // The grid sizes itself from this box rather than from its content, so
        // a one-item library does not collapse to a single card's height.
        className="h-[60vh] min-h-80"
        state={state}
        onSelect={(id) => {
          // The grid reports an id, because it does not own the data and could
          // be rendered from anything. This screen does own it, so it hands the
          // whole card up and the player never has to look the item up again.
          const item = items.find((candidate) => candidate.id === id);
          if (item !== undefined) onOpen(item);
        }}
        onRetry={() => {
          void reload();
        }}
        label="Library"
        emptyTitle={empty ? "No library folders yet" : "Nothing in this folder"}
        emptyDescription={
          empty
            ? "Luma plays media from your own disk. Choose a folder and it will be scanned — nothing is uploaded, and nothing leaves this device."
            : "The scan of this folder found no playable media. Files it could not read are listed in the scan report."
        }
        emptyAction={
          empty ? (
            <Button
              onClick={() => {
                void addFolder();
              }}
              disabled={scanning}
            >
              Add a folder
            </Button>
          ) : undefined
        }
      />
    </section>
  );
}
