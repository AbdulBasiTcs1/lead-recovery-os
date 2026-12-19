import Link from "next/link";
import type { Metadata } from "next";
import { InviteAcceptForm } from "../../components/InviteAcceptForm";
import { ThemeToggle } from "../../components/ThemeToggle";

export const metadata: Metadata = {
  title: "Join your workspace · Lead Recovery OS",
  description: "Accept a one time team invite to a Lead Recovery OS agency workspace.",
};

export default function InvitePage() {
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
        <section className="login-intro" aria-labelledby="invite-heading">
          <p className="eyebrow">Agency workspace</p>
          <h1 className="login-title" id="invite-heading">
            Join the
            <br />
            team.
          </h1>
          <p className="hero-copy">
            Your agency admin invited you to help answer every lead on time. Set your password
            and you are in.
          </p>
          <p className="demo-note">One time invite link. It expires in 7 days and works once.</p>
        </section>

        <section aria-label="Accept invite">
          <InviteAcceptForm />
        </section>
      </main>
    </div>
  );
}
