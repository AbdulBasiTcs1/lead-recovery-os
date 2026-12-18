import Link from "next/link";
import type { Metadata } from "next";
import { LoginForm } from "../../components/LoginForm";
import { ThemeToggle } from "../../components/ThemeToggle";

export const metadata: Metadata = {
  title: "Sign in · Lead Recovery OS",
  description: "Sign in to your Lead Recovery OS agency workspace.",
};

export default function LoginPage() {
  return (
    <div className="app-shell">
      <header className="site-header login-header">
        <Link className="brand" href="/" aria-label="Lead Recovery OS home">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M9 14 4 9l5-5" />
              <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
            </svg>
          </span>
          Lead Recovery OS
        </Link>
        <div className="header-actions">
          <ThemeToggle />
        </div>
      </header>

      <main className="login-main">
        <section className="login-intro" aria-labelledby="login-heading">
          <p className="eyebrow">Agency workspace</p>
          <h1 className="login-title" id="login-heading">
            Welcome
            <br />
            back.
          </h1>
          <p className="hero-copy">
            Sign in to see your agency queue, response timers and proof. Every lead, owned and on time.
          </p>
          <p className="demo-note">Demo workspace. Sample leads only, no customer results.</p>
        </section>

        <section aria-label="Sign in">
          <LoginForm />
        </section>
      </main>
    </div>
  );
}
