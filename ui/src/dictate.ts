import { toast } from "./actions.tsx";
import { api } from "./api.ts";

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
export async function dictate(): Promise<string> {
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
          if (!text?.trim()) toast("I didn't hear anything. Tap the microphone and try again.");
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
