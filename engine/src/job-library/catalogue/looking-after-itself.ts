import * as look from "../lookups.ts";
import { ask, must, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Looking after itself",
  jobs: [
    ["Look each night for errors and suggest fixes", open("feature:improvements", "Suggested fixes are here.")],
    ["Fix safe problems by itself, with an Undo", open("feature:improvements", "What it fixed is here, with Undo.")],
    ["Build a new DanDroid feature that I describe", ask("Anything to add?"), "S"],
    ["Go back to an earlier version", open("feature:improvements", "Look under Versions on this phone.")],
    ["Check for and install updates", open("settings:phone", "Look under Updates."), "A"],
    ["Show me the latest weekly audit of new tools and ideas", ask("Anything to add?"), "S"],
    ["Tell me what version I have", look.version],
    ["Tell me what's new", ask("Anything to add?")],
    ["Tell me what it fixed last night", open("feature:activity", "Look for last night's entries.")],
    ["Tell me why something went wrong", ask("Anything to add?")],
    ["Tell me which suggestions are waiting", open("feature:improvements", "They're here.")],
    ["Explain a suggested fix before I say yes", must("What should be explained?")],
    ["Undo a fix I didn't like", open("feature:improvements", "Open the fix, then undo it.")],
    ["Drop a suggestion I don't want", open("feature:improvements", "Open the suggestion, then drop it.")],
    ["Mark an improvement as finished", open("feature:improvements", "Open it, then mark it finished."), "A"],
    ["Reopen an improvement that didn't work", open("feature:improvements", "Open it, then reopen it."), "A"],
    ["Turn an optional feature on or off", ask("Anything to add?")],
    ["Turn off all optional features at once", open("settings:ai", "Look under Optional features.")],
    ["Add a button or screen I describe", ask("Anything to add?"), "S"],
    ["Change wording I find confusing", ask("Anything to add?"), "S"],
    ["Fix a bug I describe", must("Anything to add?"), "S"],
    ["Ask me questions about a request before you start", ask("Anything to add?")],
    ["Show progress on a feature being built", open("feature:improvements", "Its progress is here."), "S"],
    ["Tell me when a new feature is ready", open("feature:improvements", "It does this by itself. Features being built are here.")],
    ["Keep working on the old version if an update fails", open("settings:phone", "It does this by itself. Updates are here.")],
    ["Look for new ideas worth adding to DanDroid", ask("Anything to add?"), "S"],
    ["Check whether each part of its voice is working", open("settings:voice-assistant", "Look under Voice quality, and at Check my hearing.")],
    ["Tell me which routines failed, ran late or were missed", look.failedLately],
    ["Rewrite a routine that keeps going wrong", must("Paste the words here"), "A"],
    ["Show every past suggestion and what happened to it", open("feature:improvements", "They're listed here.")],
  ],
};
