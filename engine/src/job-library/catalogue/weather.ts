import * as w from "../watches.ts";
import * as look from "../lookups.ts";
import { ask, say, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Weather",
  jobs: [
    ["Show the week's weather at home or somewhere else", look.weekHome],
    ["Show the week's weather for any town", look.weekAt],
    ["Tell me today's weather, so I can ask \"And Saturday?\" next", say("What's the weather today?")],
    ["Warn me about NSW Bureau of Meteorology warnings that affect my plans", open("feature:weather", "Warnings for places in your plans are here."), "S"],
    ["Tell me at a set time if rain or heat passes a limit I choose", w.weatherLimit],
    ["Tell me whether to take an umbrella", look.umbrella],
    ["Tell me whether to take a jacket", look.jacket],
    ["Tell me whether it's a good day to dry washing", look.washing],
    ["Tell me whether it's a good day to mow", look.mowing],
    ["Tell me whether it's a good day for the beach", look.beach],
    ["Tell me whether sport might be rained out", look.sport],
    ["Tell me whether I'll need sunscreen", look.sunscreen],
    ["Tell me the hottest day this week", look.hottest],
    ["Tell me the coldest night this week", look.coldest],
    ["Tell me the windiest day this week", look.windiest],
    ["Tell me the driest day for a picnic", look.driest],
    ["Tell me the weather where a friend or relative lives", look.weekAt],
    ["Tell me the weather for a trip in the next week", look.weekAt],
    ["Compare the weather in two towns", look.twoTowns],
    ["Compare Saturday with Sunday", look.satOrSun],
    ["Choose the best day this week for a walk", look.walkDay],
    ["Warn me the night before a very hot day", w.hotTomorrow],
    ["Warn me the night before a frosty morning", w.frostTomorrow],
    ["Suggest clothes to suit the day", look.clothes],
    ["Suggest an indoor plan if rain is likely", ask("What should Main know first?")],
  ],
};
