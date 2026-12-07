import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import type { Attachment } from "./files.ts";

export function SavedChats({ botId }: { botId: string }) {
  const [list, setList] = useState<{ id: string; archivedAt: string; count: number }[]>([]);
  const [open, setOpen] = useState<{ id: string; messages: { id: string; role: string; text: string; at: string; attachments?: Attachment[] }[] } | null>(null);
  const [error, setError] = useState("");
  const refresh = async () => {
    try { setList(await api(`bots/${botId}/archives`)); setError(""); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => { void refresh(); }, [botId]);
  return (
    <div class="section">
      <h2>Saved chats</h2>
      {error ? <p role="alert">{error}</p> : null}
      {!list.length && !error ? <p class="muted">No saved chats yet.</p> : null}
      {list.slice().reverse().map((chat) => (
        <div class="field" key={chat.id}>
          <span>{new Date(chat.archivedAt).toLocaleString()} · {chat.count} messages </span>
          <button class="btn secondary small" onClick={async () => {
            try { setOpen(await api(`bots/${botId}/archives/${chat.id}`)); setError(""); }
            catch (e) { setError((e as Error).message); }
          }}>View</button>{" "}
          <button class="btn danger small" onClick={async () => {
            if (!confirm("Permanently delete this saved chat?")) return;
            try {
              await api(`bots/${botId}/archives/${chat.id}`, { method: "DELETE" });
              if (open?.id === chat.id) setOpen(null);
              await refresh();
            } catch (e) { setError((e as Error).message); }
          }}>Delete</button>
        </div>
      ))}
      {open ? <div class="section">
        <button class="btn secondary small" onClick={() => setOpen(null)}>Close saved chat</button>
        {open.messages.map((m) => m.text || m.attachments?.length ? <div key={m.id}>
          <p><b>{m.role}</b> <small>{new Date(m.at).toLocaleString()}</small><br />{m.text}</p>
          {m.attachments?.map((file) => <p key={file.id}><a href={`api/files/${file.id}`} target="_blank" rel="noopener">{file.name}</a></p>)}
        </div> : null)}
      </div> : null}
    </div>
  );
}

