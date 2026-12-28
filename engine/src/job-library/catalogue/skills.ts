import { ask, must, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Skills",
  jobs: [
    ["Search GitHub for new skills", open("feature:hub", "Search for a skill.")],
    ["Install a skill and show me how to use it", ask("Anything to add?")],
    ["Write a new skill for me from what I describe", must("Who is it for, and what should it say?")],
    ["Change or replace a skill I already have", ask("Anything to add?")],
    ["Find a skill for making documents", open("feature:hub", "Search for: documents")],
    ["Find a skill for spreadsheets", open("feature:hub", "Search for: spreadsheets")],
    ["Find a skill for writing", open("feature:hub", "Search for: writing")],
    ["Find a skill for teaching", open("feature:hub", "Search for: teaching")],
    ["Find a skill for coding", open("feature:hub", "Search for: coding")],
    ["Find a skill for research", open("feature:hub", "Search for: research")],
    ["Install a skill from a GitHub link I paste", ask("Anything to add?")],
    ["Install one skill from a big collection", ask("Anything to add?")],
    ["Tell me what a skill does before I add it", ask("Anything to add?")],
    ["Use one skill for a job by naming it", ask("Anything to add?")],
    ["Make a skill for my school's writing style", ask("Anything to add?")],
    ["Make a skill for my report comments", ask("Anything to add?")],
    ["Make a skill for my weekly plan", ask("Anything to add?")],
    ["Make a skill for how I like designs", ask("Anything to add?")],
    ["Make a skill from a job we've just done together", ask("Anything to add?")],
    ["Improve a skill after I correct its work", ask("Anything to add?")],
  ],
};
