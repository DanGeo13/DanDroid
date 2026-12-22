import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-registry-"));
const { quickRequest, routineRequest } = await load("src/quick-answers.ts");

const cases = [
  ["What time is it?", { kind: "clock" }],
  ["what day is it today", { kind: "clock" }],
  ["what's today's date", { kind: "clock" }],
  ["Hey Main, please can you tell me the time?", null],
  ["what is the current time", { kind: "clock" }],
  ["what's the date now", { kind: "clock" }],
  ["add buy milk to my tasks", { kind: "add-task", title: "buy milk" }],
  ["put an apple on my list", { kind: "add-task", title: "apple" }],
  ["add the weather to my task list", { kind: "add-task", title: "weather" }],
  ["put a reminder onto my to-do list", { kind: "add-task", title: "reminder" }],
  ["show my tasks", { kind: "tasks" }],
  ["list my task list", { kind: "tasks" }],
  ["read me my todos", { kind: "tasks" }],
  ["what's on my to-do list", { kind: "tasks" }],
  ["check the weather warnings", { kind: "check", tool: "weather_warnings" }],
  ["show me upcoming bills", { kind: "check", tool: "upcoming_bills" }],
  ["find duplicate calendar events today", { kind: "check", tool: "calendar_duplicates_today" }],
  ["who's waiting on me", { kind: "replies" }],
  ["what needs a reply", { kind: "replies" }],
  ["what messages should i reply to", { kind: "replies" }],
  ["any emails waiting", { kind: "replies" }],
  ["show my reply desk", { kind: "replies" }],
  ["what's on tonight", { kind: "calendar", day: "today" }],
  ["am i busy tomorrow", { kind: "calendar", day: "tomorrow" }],
  ["what do i have on next monday", { kind: "calendar", day: "next monday" }],
  ["what's on the 15th", { kind: "calendar", day: "the 15th" }],
  ["show my calendar for 15 december", { kind: "calendar", day: "15 december" }],
  ["what's my week like", { kind: "calendar", day: "this week" }],
  ["what's my day like today", { kind: "calendar", day: "today" }],
  ["what's on this week", { kind: "calendar", day: "this week" }],
  ["anything on the weekend", { kind: "calendar", day: "the weekend" }],
  ["my calendar next week", { kind: "calendar", day: "next week" }],
  ["brief me", { kind: "my-day" }],
  ["what's my day like", { kind: "my-day" }],
  ["give me a quick summary", { kind: "my-day" }],
  ["my day today", { kind: "my-day" }],
  ["how's my day looking", { kind: "my-day" }],
  ["any missed calls", { kind: "missed-calls" }],
  ["did anyone ring me today", { kind: "missed-calls" }],
  ["who called", { kind: "missed-calls" }],
  ["show my missed calls", { kind: "missed-calls" }],
  ["show my routines", { kind: "routines" }],
  ["list all my routines", { kind: "routines" }],
  ["what are my routines", { kind: "routines" }],
  ["what have you done today", { kind: "what-i-did" }],
  ["what did you do lately", { kind: "what-i-did" }],
  ["show me what you've done", { kind: "what-i-did" }],
  ["when do i need to leave", { kind: "journeys" }],
  ["what are my trips", { kind: "journeys" }],
  ["any journeys today", { kind: "journeys" }],
  ["weather tomorrow", { kind: "weather", day: "tomorrow" }],
  ["will it rain in Parramatta on Friday", { kind: "weather", day: "friday", place: "parramatta" }],
  ["how hot is it tonight", { kind: "weather", day: "today" }],
  ["forecast for home", { kind: "weather", day: "today" }],
  ["do i need an umbrella", { kind: "weather", day: "today" }],
  ["any storms near Bondi", { kind: "weather", day: "today", place: "bondi" }],
  ["what's the temperature at Sydney tomorrow", { kind: "weather", day: "tomorrow", place: "sydney" }],
  ["show my schedule today", null],
  ["when should i leave", null],
  ["tell me if it rains", null],
  ["weather every morning", null],
  ["compare weather today and tomorrow", null],
  ["I like the weather", null],
  ["weather warnings for tomorrow", null],
  ["add x to my tasks", null],
  ["show my tasks tomorrow", null],
  ["who called yesterday", null],
  ["list my routine", null],
  ["what's on later", null],
  ["what time is it in London", null],
  ["tomorrow?", null],
  ["send my tasks", null],
];

test("quick requests preserve exact matches and AI fallbacks", () => {
  for (const [phrase, expected] of cases) assert.deepEqual(quickRequest(phrase), expected, phrase);
});

test("saved routines require an exact name", () => {
  const routines = [{ id: "1", title: "Morning weather" }];
  for (const [phrase, expected] of [
    ["run my morning weather", { kind: "routine", id: "1", title: "Morning weather" }],
    ["start morning weather routine now", { kind: "routine", id: "1", title: "Morning weather" }],
    ["do the morning weather again", { kind: "routine", id: "1", title: "Morning weather" }],
    ["run morning weather tomorrow", null],
  ]) assert.deepEqual(routineRequest(phrase, routines), expected, phrase);
});
