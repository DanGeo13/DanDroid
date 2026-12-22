# Dictation

How spoken words become text in the chat, Tasks, Reply Desk, the assistant pop-up and calls. Everything after the phone's
speech service is plain code: no AI, no downloads, nothing extra sent anywhere.

1. **Hints to the phone** (`SpeechHints.kt`, app 0.19.10 and later): the phone's language (plain English on Australian time
   counts as `en-AU`), up to five guesses, and on Android 13 and later up to 100 of your words plus punctuation. A speech
   service that rejects the hints is asked again without them. The words go to the phone's speech service, which can be
   Google's and may work online.
2. **Best guess** (`choose` in `engine/src/dictation/tidy.ts`): the phone's first guess, unless another one contains one of
   your words. A guess with different numbers or a different "not" is never swapped in.
3. **Tidying** (`tidy`): your words spelled your way, "often heard as" fixes, no um/uh/er, no doubled small words,
   "scratch that" drops the sentence before it, and "3 pm, no sorry, 4 pm" becomes "4 pm" when both are the same kind (time,
   day, number, amount or one of your words). When unsure it keeps every word.
4. **Check before sending**: chat dictation goes into the message box. If you fix a name before sending, DanDroid offers
   once to remember it. Tasks still adds the task straight away, and calls and the pop-up still answer straight away.

**Words I use** (Settings → Voice & assistant, `engine/src/dictation/words.ts`): up to 200 words. Suggestions come from your
places, bots, pronunciations and Reply Desk senders, and are only added when you tap them. Everyday words can't be "often
heard as", because every "there" would become a name.

An older app sends one guess and takes no hints; steps 3 and 4 still work. A newer app with an older engine works as before.

Tests: `engine/test/dictation.test.mjs`, a table of phrases that must change and a longer one that must not.
