// Filling in forms by plain code: which saved detail goes in which box, what's left to ask, and what's never filled.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { load } from "./_load.mjs";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const { matchAll, questionsFor, putAnswer, optionFor } = await load("../engine/src/form-match.ts");
const { plainAnswers } = await load("../engine/src/live-browser.ts");
const me = { firstName: "Sam", lastName: "Example", email: "sam@example.com", phone: "0400 000 000", dob: "1990-02-03", unit: "5", street: "12 Example Street", suburb: "Sampleton", state: "NSW", postcode: "2000", plate: "ABC123", plateState: "VIC" };
let n = 0;
const box = (label, more = {}) => ({ id: `f${++n}`, kind: "text", type: "text", label, section: "", auto: "", hint: "", required: false, filled: false, ...more });
const filled = (fields, answers) => Object.fromEntries(matchAll(fields, me, answers).map((p) => [p.label, p.text ?? p.option ?? p.on]));

test("saved details go in the boxes that ask for them", () => {
  assert.deepEqual(filled([box("Given name"), box("Surname"), box("E-mail"), box("Mobile", { type: "tel" }), box("Licence plate number"), box("City/Suburb"), box("Post code")]),
    { "Given name": "Sam", Surname: "Example", "E-mail": "sam@example.com", Mobile: "0400000000", "Licence plate number": "ABC123", "City/Suburb": "Sampleton", "Post code": "2000" });
  assert.deepEqual(filled([box("Full name"), box("Address")]), { "Full name": "Sam Example", Address: "Unit 5, 12 Example Street, Sampleton NSW 2000" });
  assert.deepEqual(filled([box("Address"), box("Suburb")]), { Address: "Unit 5, 12 Example Street", Suburb: "Sampleton" });
});

test("lists: the state in either form, a car's own state, and never a near match", () => {
  const states = ["", "New South Wales", "Victoria"];
  assert.deepEqual(filled([box("State", { kind: "choice", options: states }), box("Plate state", { kind: "choice", options: states })]), { State: 1, "Plate state": 2 });
  assert.equal(optionFor(["Western Sydney", "WA North"], "WA"), -1);
});

test("a birthday the way each page wants it", () => {
  assert.deepEqual(filled([box("Date of birth", { type: "date" })]), { "Date of birth": "1990-02-03" });
  assert.deepEqual(filled([box("DOB", { hint: "DD/MM/YYYY" })]), { DOB: "03/02/1990" });
  const s = { section: "Date of birth", kind: "choice" };
  assert.deepEqual(filled([box("Day", { ...s, options: ["", "1", "2", "3"] }), box("Month", { ...s, options: ["", "January", "February"] }), box("Year", { ...s, options: ["", "1990"] })]), { Day: 3, Month: 2, Year: 1 });
});

test("someone else's boxes, unclear ones and ones already filled are left alone", () => {
  assert.deepEqual(filled([box("Child's first name"), box("Name", { section: "Emergency contact" }), box("Company name"), box("Username"), box("Email", { filled: true }), box("Ticket name"), box("I agree to the terms", { kind: "tick" })]), {});
});

test("what's left to ask: only what the page needs, when it says what it needs", () => {
  const q = questionsFor([box("A", { required: true }), box("B"), box("C", { required: true, filled: true }), box("D", { filled: true, bad: "Too short" })]);
  assert.deepEqual([q.ask.map((f) => f.label), q.optional], [["A", "D"], 1]);
  assert.deepEqual(questionsFor([box("A"), box("B")]).ask.length, 2);
});

test("remembered answers are used again, but never to agree to something", () => {
  const agree = box("I agree to the terms", { kind: "tick" });
  assert.deepEqual(filled([box("How did you hear about us?"), agree], { "how did you hear about us": "Radio", "i agree to the terms": "yes" }), { "How did you hear about us?": "Radio" });
  assert.match(putAnswer(box("Email", { type: "email" }), "sam").why, /email/);
  assert.match(putAnswer(box("Size", { kind: "choice", options: ["S", "M"] }), "XL").why, /choices/);
});

test("a chat message counts as an answer only when all of it plainly is", () => {
  const ask = [box("Vehicle type", { kind: "pick", options: ["Car", "Motorcycle"] }), box("Notice number"), box("I agree", { kind: "tick" })];
  assert.deepEqual(plainAnswers(ask, "car").map((a) => a.value), ["Car"]);
  assert.deepEqual(plainAnswers(ask, "Notice number: N12345\nMotorcycle").map((a) => a.value), ["N12345", "Motorcycle"]);
  for (const s of ["what's a notice number?", "Car please, and what's the weather", "stop", "yes", "I agree: yes", ""]) assert.equal(plainAnswers(ask, s), null, s);
});

/** A phone with one page open. Answers the engine's two form scripts from a made-up form. */
async function fakePhone(form) {
  const tab = { tab: "t1", url: "https://forms.example/start", title: "Form", held: false, used: false };
  const typed = {}, clicks = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const a = b ? JSON.parse(b) : {};
      const say = (o, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (tab.held && !/tabs|take|back/.test(req.url)) return say({ error: "The person has taken control of this page." }, 500);
      if (req.url === "/browser/open") return say({ ...tab, text: "A form" });
      if (req.url === "/browser/tabs") return say({ canTake: true, tabs: [tab.held ? { ...tab, url: undefined, title: undefined } : tab] });
      if (req.url === "/browser/script") {
        const puts = /JSON\.stringify\((\[\{.*?\}\])\.map/.exec(a.js)?.[1];
        if (!puts) return say({ ...tab, result: JSON.stringify(form) });
        const done = JSON.parse(puts).map((p) => { const f = form.fields.find((x) => x.id === p.id); f.filled = true; typed[f.label] = p.text ?? p.option ?? p.on; return true; });
        return say({ ...tab, result: JSON.stringify(done) });
      }
      if (req.url === "/browser/read") return say({ text: `button[submit] #go ${form.next.label}` });
      if (req.url === "/browser/click") { clicks.push(a.selector); return say(tab); }
      if (req.url === "/browser/screenshot") return say({ ...tab, jpeg: "AAAA" });
      if (req.url === "/browser/take") { tab.held = tab.used = true; return say({}); }
      if (req.url === "/browser/back") { tab.held = false; return say({}); }
      if (req.url === "/secret/encrypt") return say({ cipher: a.plain });
      if (req.url === "/secret/decrypt") return say({ plain: a.cipher });
      say({ error: "unknown" }, 404);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { tab, typed, clicks, form, port: server.address().port, close: () => { server.close(); server.closeAllConnections?.(); } };
}

test("one AI call to fill, his OK for the site, answers without an AI, and a page only he can use while it's his", async () => {
  const phone = await fakePhone({ yours: [], next: { id: "go", label: "Continue" }, fields: [box("First name", { required: true }), box("Street address", { required: true }), box("Colour", { kind: "pick", required: true, options: ["Red", "Blue"] })] });
  const model = await fakeModel((b) => {
    const last = JSON.stringify(b.messages.at(-1));
    if (/open the form/.test(last)) return { tool: "browser_open", args: { url: phone.tab.url } };
    if (/tab=t1/.test(last)) return { tool: "browser_fill", args: { tab: "t1" } };
    return { text: "It's on the card." };
  });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: `http://127.0.0.1:${phone.port}`, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    await useModel(e, model.url);
    assert.equal((await e.call("/api/my-details", "PUT", { details: { firstName: "Sam", street: "12 Example Street", postcode: "20" } })).status, 400);
    assert.equal((await e.call("/api/my-details", "PUT", { details: { firstName: "Sam", street: "12 Example Street" } })).status, 200);
    const { bots } = (await e.call("/api/state")).data;
    const chat = `/api/bots/${bots[0].id}/messages`;
    await e.call(chat, "POST", { text: "open the form" });
    const msgs = await e.until(async () => { const m = (await e.call(chat)).data; return m.some((x) => x.text === "It's on the card.") && m; }, "the bot's turn");
    const id = msgs.find((m) => m.browser).browser.id;
    const get = async () => (await e.call(`/api/browser/${id}`)).data;
    const post = (what, body = {}) => e.call(`/api/browser/${id}/${what}`, "POST", body);
    assert.deepEqual((await get()).ask, { site: "forms.example", first: true, details: ["First name", "Street address"] });
    assert.deepEqual(phone.typed, {}, "nothing is typed before he OKs the site");
    const calls = model.seen.length;

    let c = (await post("fill")).data;
    assert.deepEqual(phone.typed, { "First name": "Sam", "Street address": "12 Example Street" });
    assert.deepEqual([c.state, c.questions.map((q) => q.label), c.next], ["asking", ["Colour"], undefined]);
    assert.equal((await post("next", { label: "Continue" })).status, 409);
    await e.call(chat, "POST", { text: "Blue" });
    c = await e.until(async () => { const x = await get(); return x.next && x; }, "the answer from the chat");
    assert.equal(phone.typed.Colour, 1);
    assert.equal((await post("next", { label: "Something else" })).status, 409);
    assert.deepEqual(phone.clicks, []);
    assert.equal((await post("next", { label: "Continue" })).status, 200);
    assert.equal(phone.clicks.length, 1);

    // His turn: no picture, no filling, until it's back.
    assert.equal((await post("take")).data.state, "yours");
    assert.equal((await e.call(`/api/browser/${id}/picture`)).status, 409);
    phone.tab.held = false;
    await e.call("/api/browser-tab/t1/back", "POST", {});
    assert.notEqual((await get()).state, "yours");

    // A paying button is never offered or pressed.
    phone.form.next.label = "Pay $20";
    await post("fill");
    assert.equal((await get()).next, undefined);
    assert.equal((await post("next", { label: "Pay $20" })).status, 409);
    assert.equal(phone.clicks.length, 1);

    assert.equal(model.seen.length, calls, "none of that used an AI");
    assert.doesNotMatch(JSON.stringify(model.seen), /12 Example Street/, "his details aren't told to the AI");
  } finally {
    await e.stop();
    model.close();
    phone.close();
  }
});

test("a bot that needs him asks once, stops, and goes on when the page is handed back", async () => {
  const phone = await fakePhone({ yours: [], fields: [] , next: { id: "go", label: "Next" } });
  const model = await fakeModel((b) => {
    const last = JSON.stringify(b.messages.at(-1));
    if (/open the form/.test(last)) return { tool: "browser_open", args: { url: phone.tab.url } };
    if (/Asked/.test(last) || /card now asks/.test(last)) return { text: "Over to you." };
    if (/tab=t1/.test(last)) return { tool: "browser_hand_over", args: { tab: "t1", reason: "Sign in to your account" } };
    return { text: "Thanks, carrying on." };
  });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: `http://127.0.0.1:${phone.port}`, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    await useModel(e, model.url);
    const chat = `/api/bots/${(await e.call("/api/state")).data.bots[0].id}/messages`;
    await e.call(chat, "POST", { text: "open the form" });
    const msgs = await e.until(async () => { const m = (await e.call(chat)).data; return m.some((x) => x.text === "Over to you.") && m; }, "the bot to stop");
    const id = msgs.find((m) => m.browser).browser.id;
    const c = (await e.call(`/api/browser/${id}`)).data;
    assert.deepEqual([c.state, c.step], ["needs-you", "Sign in to your account"]);
    await e.call(`/api/browser/${id}/take`, "POST", {});
    phone.tab.held = false;
    await e.call("/api/browser-tab/t1/back", "POST", {});
    await e.until(async () => (await e.call(chat)).data.some((x) => x.text === "Thanks, carrying on."), "the bot to go on");
    assert.equal((await e.call(chat)).data.filter((x) => x.text === "Carry on with forms.example.").length, 1);
  } finally {
    await e.stop();
    model.close();
    phone.close();
  }
});
