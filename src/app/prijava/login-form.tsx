"use client";

import { useActionState } from "react";
import { useSearchParams } from "next/navigation";
import { login } from "./actions";

const URL_ERRORS: Record<string, string> = {
  neaktivan: "Račun nije aktivan. Javi se Juri.",
};

export function LoginForm({ readErrorFromUrl = false }: { readErrorFromUrl?: boolean }) {
  return readErrorFromUrl ? <FormWithUrlError /> : <Form />;
}

function FormWithUrlError() {
  const greska = useSearchParams().get("greska");
  return <Form initialError={greska ? URL_ERRORS[greska] : undefined} />;
}

function Form({ initialError }: { initialError?: string }) {
  const [state, action, pending] = useActionState(login, initialError ? { error: initialError } : undefined);

  return (
    <form action={action} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Mail
        <input name="email" type="email" autoComplete="email" required className="input" />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Lozinka
        <input name="password" type="password" autoComplete="current-password" required className="input" />
      </label>
      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Prijava…" : "Prijavi se"}
      </button>
    </form>
  );
}
