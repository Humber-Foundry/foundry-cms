---
title: "A rich-text test must wait for ProseMirror's focus timer before it presses keys"
author: Agent
date: 2026-12-24
branch: fix/505-rich-text-caret-setup
cost: { minutes: 34, tokens: 385242 }
id: l-d08ba05c
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/src/test-support/rich-text-focus.ts
  - apps/reference-site/components/rich-text-focus.browser.test.tsx
  - apps/reference-site/components/page-field-merge.browser.test.tsx
  - apps/reference-site/components/page-field-typing.browser.test.tsx
  - apps/reference-site/components/canvas-merge.browser.test.tsx
  - apps/reference-site/components/visual-component-editor.browser.test.tsx
---

## Decided
The caret-setup timeouts in the rich-text tests (#505, and CI on #532) come from how the tests send keys, not from a product write. A test clicks the body and presses select all and arrow keys at once. ProseMirror sets a 20 ms timer at the focus. Under load the timer runs late, after the native arrow moves and before their selectionchange reaches ProseMirror. ProseMirror still holds "all selected" then, so the timer writes that back over the moves, and the text stays all selected.

A test that puts the focus in a rich-text body uses `clickRichText` or `focusRichText`. They wait until ProseMirror's focus timer has run, by setting a timer of the same delay after the focus (equal timers run in the order they were set), and until ProseMirror's selection is the page's selection. Only then do keys go.

## Tried and ruled out
- A product write as the cause: in the failed run no setOptions, attribute change, lock, content reset, remount or save answer came between the first key and the timer.
- A keydown listener or a microtask to hit the window: both run before the browser moves the caret. A capture listener for selectionchange on window does hit it.
- A blocking loop to make the timer late in a test (reasoned, not run): each key waits for the page to take the one before it, so after a loop the timer runs before the next key. The test holds every timer in order, and the arrow keys' selectionchange, in place of that.

## Watch out
- After select all, ProseMirror leaves the arrow keys to the browser and learns of the move only from selectionchange. Any selection write in between (the focus timer, a changed aria attribute, a lock and unlock) loses the move.
- A plain re-render with the same attributes does not write the selection.
- A body inside the canvas frame is drawn from the test page by a React portal, so its ProseMirror uses the test page's timers.
- In the proof test, the release of the held timers must not look at the helper. A release on a helper mark fails when the helper sets no timer, and passes when the helper sets one but does not wait for it. The release comes when the keys moved the caret, or 1 s after the focus with no key, on the real timer.
- A wait limited only by animation frames can run past the test's limit on a busy machine (seen once; slow frames are the likely cause, not proven). Give it a clock limit too, so it ends at its own name.
- While the proof test holds the timers, the pause between tries of `waitFor` is held too. So a helper whose selection check needs a second try waits for the release, even without its own timer wait. The proof test therefore first checks that the selections already matched at the end of the click; else it cannot tell the two apart and fails.
- A test that holds the page's timers must cancel every timer that has not run when it ends, held or released, before it puts the real `clearTimeout` back. Else a timer of a failed test runs in the next one.

In the code: apps/reference-site/src/test-support/rich-text-focus.ts; the proof in components/rich-text-focus.browser.test.tsx. prosemirror-view `handlers.focus` sets the timer.
