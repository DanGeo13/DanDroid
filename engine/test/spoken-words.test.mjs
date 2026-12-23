// What a voice is given to say: prices, dates, times and shorthand in words (spoken-words.ts), and a breath between sentences.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "md-spoken-"));
const m = await load("test/_spoken-entry.ts");
const says = (table) => {
  for (const [written, said] of Object.entries(table)) assert.equal(m.spokenWords(written), said, written);
};

test("prices are said the way a person says them", () =>
  says({
    "It's $12.50/kg": "It's twelve dollars fifty a kilo",
    "$3.05": "three dollars and five cents",
    "$0.99": "ninety-nine cents",
    "$1 or $1.01": "one dollar or one dollar and one cent",
    "$1,299.00": "one thousand two hundred and ninety-nine dollars",
    "$1,240.75 left": "one thousand two hundred and forty dollars and seventy-five cents left",
    "$5–$10 a month": "five to ten dollars a month",
    "$5-10": "five to ten dollars",
    "between $4.50 and $6": "between four dollars fifty and six dollars",
    "from $2.80 to $3.20 per litre": "from two dollars eighty to three dollars twenty a litre",
    "$1.2m": "one point two million dollars",
    "$1-2 million": "one to two million dollars",
    "$100k": "one hundred thousand dollars",
    "$1.20/100g ea": "one dollar twenty per hundred grams each",
    "50c each, $20+": "fifty cents each, twenty dollars or more",
    "$450pw, $3/month": "four hundred and fifty dollars a week, three dollars a month",
    "US$45 or A$60": "forty-five US dollars or sixty dollars",
    "-$20": "minus twenty dollars",
    "3 x $5": "three times five dollars",
    "£4.20 and €9": "four pounds twenty and nine euros",
  }));

test("dates are day first, and times are said naturally", () =>
  says({
    "on 5/1/2027": "on the fifth of January, twenty twenty-seven",
    "2026-12-23": "the twenty-third of December, twenty twenty-six",
    "Fri 9 Jan": "Friday the ninth of January",
    "Sat 26 Dec": "Saturday the twenty-sixth of December",
    "due 3/2": "due the third of February",
    "3–5 January": "the third to the fifth of January",
    "Jan 6": "the sixth of January",
    "Mon–Fri 9am-5:30pm": "Monday to Friday nine a.m. to five thirty p.m.",
    "at 9:05am": "at nine oh five a.m.",
    "at 15:30": "at three thirty p.m.",
    "at 7:00": "at seven o'clock",
    "in 2026 and 2005": "in twenty twenty-six and two thousand and five",
  }));

test("amounts, phone numbers, places and shorthand", () =>
  says({
    "2.5km, 60km/h, 38°C, up 3.5%": "two point five kilometres, sixty kilometres an hour, thirty-eight degrees, up three point five percent",
    "a 5kg bag, 2 kg": "a five kilo bag, two kilos",
    "2L milk, 500g beef mince and 1kg rice": "two litres of milk, five hundred grams of beef mince and one kilo of rice",
    "1 1/2 cups or 3/4": "one and a half cups or three quarters",
    "Call 0412 345 678": "Call zero four one two, three four five, six seven eight",
    "(02) 9876 5432": "zero two, nine eight seven six, five four three two",
    "Dr Smith, 12 Smith St, Parramatta NSW 2150": "Doctor Smith, twelve Smith Street, Parramatta N S W, two one five zero",
    "Year 5B, room 12A": "Year five B, room twelve A",
    "engine 0.18.9": "engine zero point eighteen point nine",
    "tap Settings → AI ✅": "tap Settings, then AI",
    "4.5/5 stars, 1,250 people": "four point five out of five stars, one thousand two hundred and fifty people",
    "e.g. milk & eggs": "for example, milk and eggs",
    "1. Open the app": "One. Open the app",
  }));

test("ordinary words are left alone, and doing it twice changes nothing", () => {
  for (const t of [
    "I sat in the sun. It may rain, so I might march home.",
    "Oh, that's lovely news. How are you feeling about it?",
    "She said no. We second that.",
    "It's a win-win, well-made and up-to-date.",
  ]) assert.equal(m.spokenWords(t), t);
  for (const t of ["It's $12.50/kg on Fri 9 Jan at 9:05am.", "Call 0412 345 678, 3-1, 24/7."]) assert.equal(m.spokenWords(m.spokenWords(t)), m.spokenWords(t));
});

test("no price ever reaches a voice as a figure", () => {
  for (let c = 1; c < 200000; c += 137) {
    const price = `$${Math.floor(c / 100).toString().replace(/\B(?=(\d{3})+$)/g, ",")}.${String(c % 100).padStart(2, "0")}`;
    assert.match(m.spokenWords(`It costs ${price} today.`), /^It costs [a-z -]+ (?:dollars?|cents?)[a-z -]* today\.$/, price);
  }
});

test("reading aloud: one sentence at a time with a breath between, and lists don't run together", () => {
  const items = m.speechItems("Here's what I found today.\n\n1. The kettle is $42.50. It's in stock right now.\n2. The toaster is $39\n- **Free delivery** over $50\n\n| Shop near you | Price today |\n|---|---|\n| Kmart Parramatta | $25 |");
  const said = items.filter((i) => i.kind === "speech").map((i) => i.text);
  assert.deepEqual(said, [
    "Here's what I found today.",
    "One. The kettle is forty-two dollars fifty.",
    "It's in stock right now.",
    "Two. The toaster is thirty-nine dollars.",
    "Free delivery over fifty dollars.",
    "Shop near you, Price today.",
    "Kmart Parramatta, twenty-five dollars.",
  ]);
  assert.equal(items[0].kind, "speech", "no wait at the start");
  for (let i = 1; i < items.length; i++) assert.equal(items[i].kind, i % 2 ? "pause" : "speech");
  assert.ok(items.filter((i) => i.kind === "pause").every((i) => i.ms >= 300 && i.ms <= 500));
});

test("calls: a sentence isn't cut at 'Dr.' or inside an amount, and phrases get a breath", () => {
  const c = new m.SpeechChunker();
  assert.deepEqual([...c.push("See Dr. Lee at 9 a.m. tomorrow. It's $5. "), c.flush()].filter(Boolean), ["See Dr. Lee at 9 a.m. tomorrow.", "It's $5."]);
  const e = new m.SpeechChunker();
  e.push("The big kettle weighs 5 kg");
  assert.equal(e.early(), "", "waits for the unit");
  assert.deepEqual(m.makePhrase(1, "It's $5.", true, undefined, 300).items.map((i) => i.ms ?? i.text), [300, "It's five dollars."]);
  assert.equal(m.makePhrase(1, "{pause 200}Okay.", true, undefined, 300).items[0].ms, 200, "its own pause wins");
});

test("your own pronunciations still win, and every voice is slowed to a comfortable pace", () => {
  m.setPronunciations([{ from: "Odette", to: "Oh-DET" }]);
  assert.equal(m.planPhrase("Odette owes $3.50.")[0].text, "Oh-DET owes three dollars fifty.");
  m.setPronunciations([]);
  for (const v of ["", "dandroid-warm", "dandroid-kokoro", "com.google.android.tts"]) assert.ok(m.paceOf(v) >= 0.85 && m.paceOf(v) < 1, v);
});
