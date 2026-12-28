import * as a from "../actions.ts";
import * as w from "../watches.ts";
import { ask, open, once } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Workflows",
  jobs: [
    ["Build a trip checklist when a flight email arrives", ask("Anything to add?"), "S"],
    ["Check a flight against my calendar and offer to add it", ask("What are the details? (what, and when)"), "SA"],
    ["Make a trip, party or shopping checklist", ask("Anything to add?")],
    ["Draft an email from a template, and send it after my OK", ask("Anything to add?"), "SA"],
    ["Make a workflow that starts from a time, an email or a calendar event", ask("Anything to add?"), "S"],
    ["Show the steps in plain words before I approve them", open("feature:goals", "Describe a workflow here. You'll see its steps first.")],
    ["Make a trip checklist from a Qantas email", ask("Anything to add?"), "S"],
    ["Make a trip checklist from a Virgin email", ask("Anything to add?"), "S"],
    ["Make a trip checklist from another airline's email", ask("Anything to add?"), "S"],
    ["Pull a flight number and times out of an email", ask("What exactly? (a name, a place or a link)"), "S"],
    ["Pull a booking reference out of an email", a.bookingRef, "S"],
    ["Remind me to check in before a flight", once("Check in for the flight"), "S"],
    ["Tell me when a flight clashes with an event", ask("What are the details? (what, and when)"), "S"],
    ["Tell me when a certain kind of email arrives", w.mailAbout, "S"],
    ["Tell me when an email from a certain sender arrives", w.mailFrom(), "S"],
    ["Tell me when a certain kind of event is added", w.eventAdded, "S"],
    ["Tell me each morning about one kind of event", w.oneKind, "S"],
    ["Save a packing list when a trip is found", ask("What are the details?"), "S"],
    ["Save a party list with guest numbers and diets", ask("What are the details?"), "S"],
    ["Save a shopping list from items I give it", ask("What are the details?"), "S"],
    ["Use my saved facts, such as diets, in a checklist", ask("Anything to add?"), "S"],
    ["Use my preferred shops in a list", ask("Anything to add?"), "S"],
    ["Send a standard email on a set day", ask("What are the details? (what, and when)"), "SA"],
    ["Send a thank-you email after an event", ask("What are the details? (what, and when)"), "SA"],
    ["Check a Woolworths order after I sign in", ask("What are the details? (what, and when)"), "SA"],
    ["Check a parcel page after I sign in", ask("What are the details? (what, and when)"), "SA"],
    ["Pause a workflow", open("feature:goals", "Open the workflow to pause it."), "S"],
    ["Change a workflow and approve it again", open("feature:goals", "Open the workflow, then ask for a change."), "SA"],
    ["Run a workflow by hand", open("feature:goals", "Open the workflow, then run it."), "S"],
    ["Show what each run did", open("feature:goals", "Open the workflow to see its runs."), "S"],
  ],
};
