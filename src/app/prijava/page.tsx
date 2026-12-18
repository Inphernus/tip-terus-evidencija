import { Suspense } from "react";
import { LoginForm } from "./login-form";

// Statična stranica (CDN) — poruka iz ?greska=… čita se u pregledniku, u LoginForm.
export default function LoginPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-4 py-12">
      <h1 className="mb-1 text-2xl font-semibold">Evidencija rada</h1>
      <p className="mb-8 text-sm text-neutral-500">Tip-Terus</p>
      <Suspense fallback={<LoginForm />}>
        <LoginFormWithError />
      </Suspense>
      <p className="mt-6 text-center text-xs text-neutral-500">Zaboravljena lozinka? Javi se Juri.</p>
    </main>
  );
}

function LoginFormWithError() {
  return <LoginForm readErrorFromUrl />;
}
