import { toast } from "./actions.tsx";
import { api } from "./api.ts";
import { getEars } from "./ears.tsx";

/** Said no to the download: not asked again until the app is reopened. */
let declined = false;
/** Use what was said so far. */
export const finishDictation = () => void api("voice/listen-done", { body: {} }).catch(() => {});

/** What was meant, from what the phone heard (engine/src/dictation: plain code, no AI). If that can't be reached: as heard. */
const tidied = (heard: { text: string; guesses?: string[]; scores?: number[] | null }) =>
  heard.text.trim()
    ? api<{ text: string }>("dictation/tidy", { body: heard }).then((r) => r.text, () => heard.text)
    : Promise.resolve("");

/** Tells the phone which names and words you use, so it listens for them. An older app can't take them; never waits long. */
async function sendHints(shell: any) {
  if (!shell?.setDictationWords) return;
  const list = api<{ hints: string[] }>("dictation/words").then((r) => shell.setDictationWords(JSON.stringify(r.hints)));
  await Promise.race([list, new Promise((resolve) => setTimeout(resolve, 700))]).catch(() => {});
}

/**
 * Speech to text. In the app: Google's speech pop-up on the visible screen
 * (the most reliable way); otherwise the phone's background listener.
 */
export async function dictate(cancelled = () => false): Promise<string> {
  // DanDroid's own microphone and recognizer: no pop-up, no beeps. Tap the mic again to finish, or just stop talking.
  const ears = await getEars();
  if (ears.ready) {
    const r = await api<{ text?: string; error?: string }>("voice/listen", { body: { ownOnly: true } });
    if (cancelled()) return "";
    if (r.error) throw new Error(r.error === "Your phone is blocking the microphone." ? `${r.error} Swipe down from the top of the screen and turn “Mic access” on, and close any other app that's recording.` : r.error);
    if (!r.text?.trim()) toast("I didn't hear anything. Tap the microphone and try again.");
    return r.text ?? "";
  }
  if (ears.downloading) throw new Error("DanDroid's listener is still downloading. Try again in a minute.");
  if (ears.canGet && !declined && !ears.bytes) {
    await api("voice/ears", { body: {} }); // already here, just not switched on
    return dictate(cancelled);
  }
  if (ears.canGet && !declined) {
    if (confirm(`DanDroid can listen by itself instead of using Google's. It's one ${Math.max(1, Math.round(ears.bytes / 1e6))} MB download, free, and stays on your phone. Download it now?`)) {
      await api("voice/ears", { body: {} });
      toast("Downloading. Tap the microphone again in a minute.");
      return "";
    }
    declined = true;
  }
  // A reply still being read out would be heard instead of you, and a call on hold would keep the microphone.
  await Promise.race([api("voice/hush", { body: {} }), new Promise((resolve) => setTimeout(resolve, 900))]).catch(() => {});
  const shell = (window as any).MausDroidShell;
  if (shell?.dictate) {
    await sendHints(shell);
    return new Promise((resolve, reject) => {
      // An older app gives only the first two.
      (window as any).mausdroidDictation = (text: string | null, error: string | null, guesses?: string[], scores?: number[] | null) => {
        delete (window as any).mausdroidDictation;
        void api("voice/mic-back", { body: {} }).catch(() => {});
        if (error) reject(new Error(error));
        else {
          // The pop-up can close without a word of explanation.
          if (!text?.trim() && !cancelled()) toast("I didn't hear anything. Tap the microphone and try again.");
          void tidied({ text: text ?? "", guesses, scores }).then(resolve);
        }
      };
      if (!shell.dictate()) {
        delete (window as any).mausdroidDictation;
        reject(new Error("Speech input isn't available."));
      }
    });
  }
  return api<{ text: string; error?: string }>("voice/listen", { body: { soft: true } }).then((r) => {
    if (r.error) throw new Error(r.error);
    return r.text ?? "";
  });
}

export type InstructionRecordingState = "recording" | "processing" | "done" | "cancelled" | "error";
export interface InstructionRecording {
  finish: () => void;
  cancel: () => void;
}

export function startInstructionRecording(report: (state: InstructionRecordingState, value: string | null) => void): InstructionRecording | undefined {
  const phone = window as typeof window & {
    MausDroidShell?: {
      manualDictationAvailable?: () => boolean;
      startInstructionDictation: (id: string) => void;
      finishInstructionDictation: (id: string) => void;
      cancelInstructionDictation: (id: string) => void;
    };
    mausdroidInstructionDictation?: (id: string, state: InstructionRecordingState, value: string | null) => void;
  };
  const shell = phone.MausDroidShell;
  if (!shell?.manualDictationAvailable?.()) return undefined;
  if (phone.mausdroidInstructionDictation) throw new Error("Finish your current recording first.");
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const clear = () => {
    if (phone.mausdroidInstructionDictation === receive) delete phone.mausdroidInstructionDictation;
  };
  const receive = (receivedId: string, state: InstructionRecordingState, value: string | null) => {
    if (receivedId !== id) return;
    if (state !== "recording" && state !== "processing") clear();
    if (state === "done" && value) void tidied({ text: value }).then((text) => report(state, text));
    else report(state, value);
  };
  phone.mausdroidInstructionDictation = receive;
  void sendHints(shell); // used when the recording is turned into words, after you finish talking
  try {
    shell.startInstructionDictation(id);
  } catch (e) {
    clear();
    throw e;
  }
  return {
    finish: () => shell.finishInstructionDictation(id),
    cancel: () => {
      clear();
      shell.cancelInstructionDictation(id);
    },
  };
}
