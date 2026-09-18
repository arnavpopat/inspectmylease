/**
 * /sign-up — the full-page sign-up. See ./sign-in for why this is a fallback.
 */
import { SignUp } from "@clerk/nextjs";

export default function SignUpPage() {
  return (
    <main className="landing auth-page">
      <SignUp />
    </main>
  );
}
