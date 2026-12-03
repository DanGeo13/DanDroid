# Swipe and pull gestures (`features.ui.pant`)

**What it does, on the new screens only:**
- **Swipe right** on an approval to approve, **left** to reject. It only counts past about a third of the row's width, and the row shows "Approve" or "Reject" as you drag. Questions can't be swiped (they need an answer).
- **Pull down** at the top of a screen to refresh.
- **Drag a panel down** (for example the New routine panel) to close it. Esc and tapping outside also close it.

**Buttons always work too.** Gestures are a shortcut, never the only way. Swipes starting on a button or text box are ignored. With "reduce motion" on in the phone's settings, there are no slide animations.

**Plan name:** pant. Built natively in `ui/src/mobile.tsx` (about 2 KB): pant hasn't been updated since 2022 and needs SCSS, which DanDroid's build doesn't use.

**Rollback:** switch off. Everything still works with buttons.
