import { ask, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Goals",
  jobs: [
    ["Keep a list of what I want to achieve", open("feature:goals", "Your goals are here.")],
    ["Suggest a plan for a goal, and set up nothing until I say yes", ask("What should Main know first?")],
    ["Turn a goal's steps into tasks, reminders and routines", ask("Anything to add?")],
    ["Update my progress on a goal", ask("Anything to add?")],
    ["Undo a change to a goal", open("feature:goals", "Tap Undo last change on the goal.")],
    ["Help me exercise more", ask("What would success look like, and by when?")],
    ["Help me walk more steps", ask("What would success look like, and by when?")],
    ["Help me sleep earlier", ask("What would success look like, and by when?")],
    ["Help me read more books", ask("What would success look like, and by when?")],
    ["Help me learn a language", ask("What would success look like, and by when?")],
    ["Help me learn an instrument", ask("What would success look like, and by when?")],
    ["Help me save for something", ask("What would success look like, and by when?")],
    ["Help me cook at home more", ask("What would success look like, and by when?")],
    ["Help me drink less coffee or soft drink", ask("What would success look like, and by when?")],
    ["Help me spend less time on my phone", ask("What would success look like, and by when?")],
    ["Help me keep the house tidier", ask("What would success look like, and by when?")],
    ["Help me finish a course", ask("What would success look like, and by when?")],
    ["Help me apply for a new job", ask("What would success look like, and by when?")],
    ["Help me keep in touch with friends", ask("What would success look like, and by when?")],
    ["Help me plan and start a garden", ask("What would success look like, and by when?")],
    ["Help me finish marking on time", ask("What would success look like, and by when?")],
    ["Help me prepare for a fun run", ask("What would success look like, and by when?")],
    ["Help me write a book or blog a bit at a time", ask("What would success look like, and by when?")],
    ["Make a goal smaller when it's too much", ask("Anything to add?")],
    ["Pause or drop a goal without fuss", ask("Anything to add?")],
  ],
};
