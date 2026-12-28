import { ask, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Designs",
  jobs: [
    ["Plan a poster, flyer, slide, invitation, social post or logo", ask("What are the details? (dates, people, budget)")],
    ["Show a rough mock-up of a design, with every word, before making it", ask("Anything to add?")],
    ["Let me fix the words on the mock-up without AI", open("feature:home", "Tap the words on the mock-up card in the chat.")],
    ["Make the final design from a mock-up I've approved", ask("Anything to add?"), "SA"],
    ["Make a design using my saved design skill", ask("Anything to add?"), "S"],
    ["Plan a birthday invitation", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a school event poster", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a classroom rules poster", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a class certificate", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a garage sale sign", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a lost pet flyer", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a club or team flyer", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a fundraiser poster", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a menu", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a thank-you card", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a title slide for a talk", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a set of slides, one mock-up at a time", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a social post with a photo space", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a simple logo", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a business card", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a door or desk sign", ask("What are the details? (dates, people, budget)"), "S"],
    ["Plan a calendar or timetable layout", ask("What are the details? (dates, people, budget)"), "S"],
    ["Suggest a headline and wording for a design", ask("What should Main know first?")],
    ["Suggest colours that go together", ask("What should Main know first?")],
    ["Try a different layout before anything is made", ask("Anything to add?"), "S"],
  ],
};
