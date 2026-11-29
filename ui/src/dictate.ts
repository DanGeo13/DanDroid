import { api } from "./api.ts";

/**
 * Speech to text. In the app: Google's speech pop-up on the visible screen
 * (the most reliable way); otherwise the phone's background listener.
 */
export function dictate(): Promise<string> {
  const shell = (window as any).MausDroidShell;
  if (shell?.dictate) {
    return new Promise((resolve, reject) => {
      (window as any).mausdroidDictation = (text: string | null, error: string | null) => {
        delete (window as any).mausdroidDictation;
        if (error) reject(new Error(error));
        else resolve(text ?? "");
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
    report(state, value);
  };
  phone.mausdroidInstructionDictation = receive;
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
