import { useState } from "react";
import type { Approval } from "../shared/chat.ts";
import { api } from "./api.ts";

export function Approvals({ request }: { request: Approval }) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function answer(allow: boolean) {
    setSaving(true);
    try {
      await api("approvals/" + request.id, { allow });
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  return (
    <section
      aria-label="Permission request"
      className="max-h-[45vh] overflow-auto border-b border-amber-200 bg-amber-50 px-5 py-3 text-sm wrap-anywhere"
    >
      <div className="mx-auto max-w-3xl">
        <strong>
          {request.bot} wants to use {request.title}
        </strong>
        <p className="my-1 text-xs text-stone-600">{request.cwd}</p>
        <pre className="max-h-44 overflow-auto rounded-lg bg-white/80 p-2 text-xs whitespace-pre-wrap">
          {JSON.stringify(request.input, null, 2)}
        </pre>
        <p className="mt-2 text-xs text-stone-600">Unanswered requests are denied after five minutes.</p>
        {error && <p role="alert">{error}</p>}
        <div className="mt-2 flex justify-end gap-2">
          <button className="button" disabled={saving} onClick={() => answer(false)}>
            Deny
          </button>
          <button className="button primary" disabled={saving} onClick={() => answer(true)}>
            Allow once
          </button>
        </div>
      </div>
    </section>
  );
}
