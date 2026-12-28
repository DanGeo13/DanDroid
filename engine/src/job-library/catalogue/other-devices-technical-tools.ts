import { ask, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Other devices and technical tools",
  jobs: [
    ["Open DanDroid on my computer or another device with a QR code", open("settings:website-devices", "Show the QR code here."), "S"],
    ["Reach my own computers over Tailscale", open("settings:website-devices", "Set it up here."), "S"],
    ["Use a private website version from anywhere", open("settings:website-devices", "Set it up here."), "S"],
    ["Manage Torznab and Prowlarr indexers", open("feature:indexers", "Your indexers are here."), "S"],
    ["Chat with my bots from a computer", open("settings:website-devices", "Pair the computer here first."), "S"],
    ["Approve something from another device", open("settings:website-devices", "Pair the device here first."), "S"],
    ["Add a file from my computer", open("settings:website-devices", "Pair the computer here, then attach the file there."), "S"],
    ["Remove a device I no longer use", open("settings:website-devices", "Your devices are listed here."), "S"],
    ["Read a page from a computer on my own network", ask("Which one? (a name, a link or the words)"), "S"],
    ["Check whether a service on my home server answers", ask("What are the details? (what, and when)"), "S"],
    ["Check a home service, such as a media server", ask("What are the details? (what, and when)"), "S"],
    ["Add an indexer from its link", open("feature:indexers", "Paste the link here."), "S"],
    ["Test whether an indexer works", open("feature:indexers", "Tap Test on the indexer."), "S"],
    ["Turn an indexer off or on", open("feature:indexers", "Use its switch."), "S"],
    ["Remove an indexer", open("feature:indexers", "Open the indexer, then remove it."), "S"],
    ["Browse Prowlarr's list and add one", open("feature:indexers", "Prowlarr's list is here once it's connected."), "S"],
    ["Connect to Prowlarr on another machine", open("feature:indexers", "Enter its address here."), "S"],
    ["Run Prowlarr inside DanDroid as an experiment", open("settings:ai", "Look under Optional features, then Experiments."), "SF"],
    ["Check my journey keys still work", open("feature:journeys", "The keys are in the journey settings."), "S"],
    ["Show how many journey checks I've used this month", open("feature:journeys", "The count is in the journey settings."), "S"],
  ],
};
