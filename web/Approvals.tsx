import { useState } from "react";
import type { Approval } from "../shared/chat.ts";
import { api } from "./api.ts";

export function Approvals({ request }: { request: Approval }) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function answer(allow: boolean, forChat = false) {
    setSaving(true);
    try {
      await api("approvals/" + request.id, { allow, forChat });
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  const text = JSON.stringify(request.input, null, 2);
  // An email is easier to check with its real line breaks.
  const shown = request.waits ? text.replace(/(?<!\\)\\n/g, "\n") : text;
  return (
    <section
      aria-label="Permission request"
      className="max-h-[45vh] overflow-auto border-b border-amber-200 bg-amber-50 px-5 py-3 text-sm wrap-anywhere"
    >
      <div className="mx-auto max-w-3xl">
        <strong>
          {request.wording?.heading ?? `${request.bot} wants to use ${request.title}`}
        </strong>
        <p className="my-1 text-xs text-stone-600">{request.cwd}</p>
        {/* Schedules and their actions are shown in full above the button, so nothing can go unseen. */}
        <pre
          className={`${request.wording || request.waits ? "" : "max-h-44 overflow-auto"} rounded-lg bg-white/80 p-2 text-xs whitespace-pre-wrap`}
        >
          {request.wording ? String(request.input) : shown}
        </pre>
        <p className="mt-2 text-xs text-stone-600">
          {request.canAllowForChat && (
            <>
              Access applies only to this chat and resets if you change the server, provider, working
              folder or group lead. Disable the server in Market to revoke access.{" "}
            </>
          )}
          {request.waits
            ? "This is a scheduled run. Nothing happens until you answer."
            : "Unanswered requests are denied after five minutes."}
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <button className="button" disabled={saving} onClick={() => answer(false)}>
            Deny
          </button>
          <button className="button primary" disabled={saving} onClick={() => answer(true)}>
            {request.wording?.confirm ?? "Allow once"}
          </button>
          {request.canAllowForChat && (
            <button className="button" disabled={saving} onClick={() => answer(true, true)}>
              Allow for this chat
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
