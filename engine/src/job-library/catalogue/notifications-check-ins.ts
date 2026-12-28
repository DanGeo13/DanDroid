import { ask, open } from "../make.ts";
import type { Group } from "../types.ts";

export const jobs: Group = {
  name: "Notifications and check-ins",
  jobs: [
    ["Read notifications from the apps I choose", open("settings:phone", "Choose the apps here."), "S"],
    ["Show cards for what needs me: trips, weather, bills, calls and failed jobs", open("feature:tasks", "Cards that need you are here.")],
    ["Turn on quiet check-ins for mail, events, failures and things waiting", ask("Anything to add?"), "F"],
    ["Keep to my quiet hours", open("settings:routines-alerts", "Quiet hours are here.")],
    ["Learn useful reminders and checks from Muse, Duet and Dots notifications", open("settings:phone", "Look under Notification reading."), "S"],
    ["Tell me what notifications came in today", ask("Anything to add?"), "S"],
    ["Tell me what one app has sent me", ask("Anything to add?"), "S"],
    ["Tell me if the bank sent an alert, without showing codes", ask("Anything to add?"), "S"],
    ["Tell me if a delivery app has an update", ask("Anything to add?"), "S"],
    ["Tell me if the school app has a notice", ask("Anything to add?"), "S"],
    ["Tell me which notifications matter", ask("Anything to add?"), "S"],
    ["Turn a notification into a task", ask("Anything to add?"), "S"],
    ["Turn a notification into a reminder", ask("Anything to add?"), "S"],
    ["Start a job when one of DanDroid's own alerts arrives", ask("What are the details? (what, and when)")],
    ["Buzz only when I need to act", open("settings:routines-alerts", "Alert choices are here.")],
    ["Hold routine updates until quiet hours end", open("settings:routines-alerts", "It does this by itself. Quiet hours are here.")],
    ["Show past alerts in one place", open("feature:notifications", "Your alerts are here.")],
    ["Dismiss an alert I've dealt with", open("feature:notifications", "Your alerts are here.")],
    ["Stop reading one app's notifications", open("settings:phone", "Turn the app off here.")],
    ["Add another app for it to read", open("settings:phone", "Choose the apps here."), "S"],
    ["Join small updates into one check-in", ask("Anything to add?"), "F"],
    ["Run a failed job again", ask("Anything to add?"), "FA"],
    ["Tell me what's waited on me for over a day", ask("Anything to add?"), "F"],
    ["Change how often check-ins happen", ask("Anything to add?")],
    ["Tell me if I'm close to my AI limit", open("feature:usage", "Your limits are here.")],
  ],
};
