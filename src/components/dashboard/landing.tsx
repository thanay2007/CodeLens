"use client";

import { SignInButton } from "@clerk/react";
import {
  ArrowRight,
  Braces,
  Code2,
  FileText,
  LockKeyhole,
  Network,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Github } from "@/components/ui/github-icon";
import styles from "./landing.module.css";

const reviewViews = [
  {
    title: "Architecture",
    description: "See how the pieces fit together.",
    icon: Network,
  },
  {
    title: "Code tour",
    description: "Find the files worth reading first.",
    icon: Braces,
  },
  {
    title: "Documentation",
    description: "Learn what the project does and how it runs.",
    icon: FileText,
  },
];

export function Landing({
  signInAvailable = true,
}: {
  signInAvailable?: boolean;
}) {
  return (
    <div className={styles.landing}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">
          <span className="logo-mark">
            <Code2 size={20} aria-hidden="true" />
          </span>
          CodeLens
        </a>
        {signInAvailable && (
          <SignInButton mode="modal" fallbackRedirectUrl="/">
            <Button variant="outline">Sign in</Button>
          </SignInButton>
        )}
      </header>

      <main className={styles.hero}>
        <div className={styles.intro}>
          <p className={styles.category}>
            <Github className="size-4" aria-hidden="true" />
            For public GitHub repositories
          </p>
          <h1>
            Get to know
            <br className={styles.desktopBreak} /> a new codebase<span>.</span>
          </h1>
          <p className={styles.description}>
            Paste a GitHub link to explore the architecture, follow a guided
            code tour, and save the review to your workspace.
          </p>
          {signInAvailable ? (
            <SignInButton mode="modal" fallbackRedirectUrl="/">
              <Button size="lg" className={styles.cta}>
                Sign in to CodeLens <ArrowRight aria-hidden="true" />
              </Button>
            </SignInButton>
          ) : (
            <p role="status" className={styles.unavailable}>
              Sign-in is currently unavailable.
            </p>
          )}
          <p className={styles.privacy}>
            <LockKeyhole size={14} aria-hidden="true" />
            Your review history is private to your account.
          </p>
        </div>

        <section className={styles.diagram} aria-labelledby="review-heading">
          <div className={styles.diagramContent}>
            <h2 id="review-heading" className={styles.diagramHeading}>
              Inside a repository review
            </h2>
            <div className={styles.source}>
              <Github className="size-5" aria-hidden="true" />
              <span>GitHub repository</span>
            </div>
            <ul className={styles.views}>
              {reviewViews.map(({ title, description, icon: Icon }) => (
                <li key={title} className={styles.view}>
                  <span className={styles.viewIcon}>
                    <Icon size={19} aria-hidden="true" />
                  </span>
                  <div>
                    <h3>{title}</h3>
                    <p>{description}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
    </div>
  );
}
