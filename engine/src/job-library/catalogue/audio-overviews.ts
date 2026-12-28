import { ask, must, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Audio overviews",
  jobs: [
    ["Record a two-host podcast from a topic or document", ask("Anything to add?")],
    ["Make a podcast each week from the Staff Update", ask("Anything to add?"), "S"],
    ["Pause and explain when I say \"explain that last bit\"", open("feature:briefing", "Play an audio overview, then say it.")],
    ["Jump to a line in the transcript", open("feature:briefing", "Open an audio overview and tap a line.")],
    ["Open the source at the right page, when there's a saved PDF", open("feature:briefing", "Open an audio overview and tap a line's source.")],
    ["Make a podcast about a topic I'm curious about", ask("Anything to add?")],
    ["Make a podcast from a page I like", ask("Anything to add?")],
    ["Make a podcast from my notes", ask("Anything to add?")],
    ["Make a podcast to revise for a test", ask("Anything to add?")],
    ["Make a podcast for a long drive", ask("Anything to add?")],
    ["Make a podcast about a place I'm visiting", ask("Anything to add?")],
    ["Make a podcast explaining both sides of an issue", ask("Anything to add?")],
    ["Make a podcast for students on a lesson topic", ask("Anything to add?")],
    ["Make a shorter version, such as three minutes", ask("Anything to add?")],
    ["Make a funnier or more serious version", ask("Anything to add?")],
    ["Make a version with less detail", ask("Anything to add?")],
    ["Choose the voices for each host", open("feature:briefing", "The host voices are in the audio overview's options.")],
    ["Save a podcast to Downloads", ask("What are the details?")],
    ["Tell me when a podcast is ready", ask("What are the details? (what, and when)")],
    ["Show the words of a podcast", open("feature:briefing", "Open the audio overview for its transcript.")],
    ["Continue a podcast from where I stopped", open("feature:briefing", "Open the audio overview and play it.")],
    ["Pause a podcast by speaking", open("feature:briefing", "Play an audio overview, then say pause.")],
    ["Answer a question about what I just heard", ask("Anything to add?")],
    ["Write the script first so I can change it", must("Who is it for, and what should it say?")],
    ["Turn podcast points into a short summary", ask("Anything to add?")],
  ],
};
