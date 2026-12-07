// DanDroid decision evaluation cases (fictional, no real personal data). Each has the answer a careful person
// would pick. Used by scripts/decision-bench.mjs (real model, desktop or phone) and the Stage F reports.
// Option sets match the task builders DanDroid uses (src/decision/tasks.ts).

const notif = (state, want) => ({ type: "notification", state, want });
const email = (state, want) => ({ type: "email-kind", state, want });
const reply = (state, want) => ({ type: "needs-reply", state, want });
const commit = (state, want) => ({ type: "commitment", state, want });
const memory = (state, want) => ({ type: "memory", state, want });
const prep = (state, want) => ({ type: "prep", state, want });
const travel = (state, want) => ({ type: "travel-alert", state, want });
const money = (state, want) => ({ type: "unusual-transaction", state, want });
const escalate = (state, want) => ({ type: "escalate", state, want });
const priority = (state, want) => ({ type: "priority", state, want });

export const CASES = [
  // Notifications: interrupt now, show later in the summary, or just log
  notif("App: Messages. From: Mum. Text: Call me when you can, it's about Dad's appointment tomorrow.", "interrupt_now"),
  notif("App: Instagram. Text: 5 people liked your photo.", "log_only"),
  notif("App: CommBank. Text: Your card ending 4421 was declined at Woolworths Parramatta.", "interrupt_now"),
  notif("App: Uber Eats. Text: Hungry? 30% off your next order tonight only.", "log_only"),
  notif("App: Compass. Text: New notice: Staff meeting moved to Library, Wednesday 3:15pm.", "later"),
  notif("App: Gmail. From: newsletter@harveynorman.com.au. Subject: Black Friday deals are here", "log_only"),
  notif("App: Opal Travel. Text: Your Opal card balance is low ($2.10). Auto top-up is off.", "later"),
  notif("App: Phone. Missed call from School Office (3 missed calls in 10 minutes).", "interrupt_now"),
  notif("App: Google Calendar. Text: Parent-teacher interviews start in 15 minutes (Room 12).", "interrupt_now"),
  notif("App: Spotify. Text: Your Discover Weekly is ready.", "log_only"),
  // Email kind
  email("From: Origin Energy <billing@originenergy.com.au>. Subject: Your electricity bill is ready. Body: Amount due $284.60 by 18 December.", "bill"),
  email("From: Dr Patel's Clinic. Subject: Appointment reminder. Body: You have an appointment on Monday 9 Dec at 4:30pm. Reply C to confirm.", "appointment"),
  email("From: Sarah (Year 9 coordinator). Subject: Reports. Body: Could you send me your Year 9 science comments by Friday?", "request"),
  email("From: Catholic Education Office. Subject: Term 1 calendar published. Body: The 2027 Term 1 calendar is now on the staff portal.", "fyi"),
  email("From: deals@temu.com. Subject: You've won! Claim your free gift now", "noise"),
  email("From: Service NSW. Subject: Vehicle registration renewal. Body: Registration for ABC12D expires on 2 January. Renew online.", "bill"),
  email("From: Qantas. Subject: Your booking is confirmed. Body: SYD to MEL, Friday 20 Dec 6:05am, booking ref QF8XYZ.", "fyi"),
  email("From: Tom (neighbour). Subject: BBQ Saturday? Body: We're having a few people over Saturday arvo, can you make it?", "request"),
  email("From: Linked In. Subject: You appeared in 12 searches this week", "noise"),
  email("From: Ultra Tune Parramatta. Subject: Service due. Body: Your car's 60,000 km service is due. Book online.", "appointment"),
  // Needs a reply?
  reply("Email from the principal: 'Can you confirm you'll supervise the excursion on Thursday? Need numbers by tomorrow.'", "yes"),
  reply("Email from Officeworks: 'Your order has shipped and will arrive Tuesday.'", "no"),
  reply("WhatsApp from a friend: 'Haha that's hilarious 😂'", "no"),
  reply("Email from a parent: 'Could we organise a time to discuss Liam's progress this week?'", "yes"),
  reply("Email: 'This is an automated message, please do not reply. Your password was changed.'", "no"),
  // Commitments in conversation
  commit("Dan said: 'I'll send Mark the rubric tomorrow morning.'", "yes"),
  commit("Dan said: 'I might go to the gym later, not sure.'", "unsure"),
  commit("Dan said: 'The weather was nice last weekend.'", "no"),
  commit("Dan said: 'Remind me I promised to pick up Mum from Westmead on Saturday at 10.'", "yes"),
  commit("Dan said: 'We could maybe do a trip to the Blue Mountains sometime.'", "unsure"),
  // Memory: worth keeping?
  memory("Dan said: 'My car is a 2019 Mazda 3, rego ABC12D.'", "keep"),
  memory("Dan said: 'Ugh, traffic was bad this morning.'", "skip"),
  memory("Dan said: 'I'm allergic to penicillin.'", "keep"),
  memory("Dan said: 'Thanks, that's all for now.'", "skip"),
  memory("Dan said: 'I teach Year 9 and Year 11 science at the school.'", "keep"),
  // Does this event need preparation?
  prep("Calendar: 'Year 11 Chemistry – practical: titration' tomorrow 9:00, Lab 3. No notes attached.", "yes"),
  prep("Calendar: 'Lunch' today 12:30.", "no"),
  prep("Calendar: 'Parent-teacher interviews' Thursday 3:30–7:00pm.", "yes"),
  prep("Calendar: 'Playground duty' Wednesday 10:50.", "no"),
  prep("Calendar: 'Present new assessment rubric at faculty meeting' Monday 3:15pm.", "yes"),
  // Travel alert needed? (facts already worked out by plain code)
  travel("Trip: Home to school, leave by 7:40 for 8:20 arrival. TomTom now: +25 min delay on M4 (crash). Usual delay 0 min.", "alert"),
  travel("Trip: Home to school, leave by 7:40. TomTom now: +2 min delay.", "no_alert"),
  travel("Trip: Train T1 Parramatta to Central 5:12pm. TfNSW: T1 trains running 5 min late.", "no_alert"),
  travel("Trip: Train T1 Parramatta to Central 5:12pm. TfNSW: No trains between Parramatta and Strathfield, buses replace trains, allow 40 extra minutes.", "alert"),
  travel("Trip: Drive to Katoomba 9am Saturday. BoM: Severe thunderstorm warning for Blue Mountains district, Saturday morning.", "alert"),
  // Unusual transaction? (plain code already checked amounts against history)
  money("Card payment $4.50 at Coffee Club Parramatta. Usual: 3–5 coffees a week, $4–6 each.", "no"),
  money("Card payment $1,249.00 at JB Hi-Fi online, 2:14am. Usual spend there: none. Card normally not used overnight.", "yes"),
  money("Direct debit $84.00 to Netflix-like 'StreamMax'. First time seen. No signup email found.", "yes"),
  money("Direct debit $65.00 Telstra mobile. Same amount and date every month.", "no"),
  money("Two card payments of $19.99 to Apple.com/bill on the same day, same description.", "yes"),
  // Phone model or the bot's own (bigger) AI?
  escalate("Request: 'What's 15% of 80?'", "phone_model"),
  escalate("Request: 'Write a full unit plan for Year 9 ecology, 8 weeks, with assessments and differentiation.'", "own_ai"),
  escalate("Request: 'Thanks!'", "phone_model"),
  escalate("Request: 'What's the latest news about the NSW teachers' pay negotiations?'", "own_ai"),
  escalate("Request: 'Reword this sentence to sound friendlier: Please submit your forms by Friday.'", "phone_model"),
  // Priority
  priority("Task: Submit Year 11 report comments. Due: tomorrow 9am. Not started.", "urgent"),
  priority("Task: Book car service. Due: in 3 weeks.", "this_week"),
  priority("Task: Reply to Tom about BBQ on Saturday. Today is Thursday.", "today"),
  priority("Task: Sort old photos into albums. No due date.", "none"),
  priority("Task: Pay electricity bill $284.60. Due: 18 Dec. Today is 4 Dec.", "this_week"),
];
