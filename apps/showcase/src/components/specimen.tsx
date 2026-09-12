/**
 * The workbench's layout: a section, and a labelled specimen inside it.
 *
 * Three components and no more. A showcase's own chrome is the one thing in it
 * that is not being demonstrated, so it should be as close to invisible as it
 * can be while still being readable — and every line of it is a line that could
 * be mistaken for part of the design system.
 *
 * ## Why `Specimen` has a `note`
 *
 * Most of these components have a reason for being the way they are, and it is
 * usually a reason a person cannot recover by looking: the disabled button is
 * dimmer than the token it uses because of a contrast measurement, the two
 * subtitle layers are separate elements because they have separate positions.
 * A workbench that showed the picture and not the reason would be a picture
 * gallery with extra steps.
 */

import type { ReactNode } from "react";

import { cn } from "@luma/ui";

export interface SectionProps {
  readonly title: string;
  readonly summary: string;
  readonly children: ReactNode;
}

export function Section({ title, summary, children }: SectionProps) {
  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-2 border-b border-border pb-4">
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="max-w-3xl text-sm text-text-muted">{summary}</p>
      </header>
      {children}
    </section>
  );
}

export interface SpecimenProps {
  readonly label: string;
  readonly note?: string;
  /** Stretch the specimen to the container rather than sizing to its content. */
  readonly block?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

export function Specimen({ label, note, block, className, children }: SpecimenProps) {
  return (
    <div className={cn("flex flex-col gap-2", block ? "w-full" : "items-start", className)}>
      <div className="flex flex-col gap-0.5">
        <h3 className="text-xs font-medium tracking-wide text-text-muted uppercase">{label}</h3>
        {note === undefined ? null : (
          <p className="max-w-prose text-xs text-text-muted/80">{note}</p>
        )}
      </div>
      <div
        className={cn(
          "flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-4",
          block ? "w-full" : undefined,
        )}
      >
        {children}
      </div>
    </div>
  );
}

export interface RowProps {
  readonly children: ReactNode;
  readonly className?: string;
}

/** A wrapping row of specimens. */
export function Row({ children, className }: RowProps) {
  return <div className={cn("flex flex-wrap items-start gap-4", className)}>{children}</div>;
}
