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
