"use client";

import { Component, useEffect, type ReactNode } from "react";

/**
 * What an editing surface draws in place of a section it cannot draw
 * (#522): a section that fails its check, or whose renderer throws. The rest
 * of the page, the side panel, Undo and saving keep working.
 *
 * The placeholder only shows a sentence. It never changes, saves or repairs
 * the section's data. It keeps the section id, so the canvas can still find
 * the section, and the owner can select it and remove it.
 */
const unavailableSentence =
  "This section cannot be shown. Something in it is missing or not allowed. The rest of the page still works.";

export function SectionUnavailable({
  sectionId,
  reason,
}: Readonly<{
  sectionId: string;
  /** The technical reason. It goes to the console only. */
  reason?: string;
}>) {
  // Logged when the placeholder appears and when its reason changes, not on
  // every draw. Each failing section logs its own reason.
  useEffect(() => {
    if (reason !== undefined) console.error(reason);
  }, [sectionId, reason]);
  return (
    <div id={sectionId} data-section-unavailable={sectionId}>
      {/* The sentence is English on every canvas language, as all dashboard
          text is. The mark lets a screen reader read it as English. */}
      <p lang="en">{unavailableSentence}</p>
    </div>
  );
}

type BoundaryProps = Readonly<{
  sectionId: string;
  /**
   * The section's data. When it changes, the section is drawn again, so a
   * section whose renderer threw draws again once its data is valid.
   */
  resetKey: string;
  children: ReactNode;
}>;

type BoundaryState = Readonly<{ failed: boolean; resetKey: string }>;

/**
 * Holds an error that a section's own renderer throws to that one section,
 * on an editing surface. React holds such an error only while it draws in
 * the browser, not while it draws on the server.
 */
export class SectionUnavailableBoundary extends Component<
  BoundaryProps,
  BoundaryState
> {
  override state: BoundaryState = {
    failed: false,
    resetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return props.resetKey === state.resetKey
      ? null
      : { failed: false, resetKey: props.resetKey };
  }

  override componentDidCatch(error: unknown): void {
    console.error(error);
  }

  override render(): ReactNode {
    return this.state.failed ? (
      <SectionUnavailable sectionId={this.props.sectionId} />
    ) : (
      this.props.children
    );
  }
}
