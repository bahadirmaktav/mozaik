import { useState, useSyncExternalStore } from "react";
import {
  agentBackend,
  type AgentInfo,
  type ClaudeAccount,
} from "../../services/agent";
import { report } from "../contract/workspace";
import { Pill } from "./Pills";
import { accountChanged, choose, type Session } from "./store";

/** Each profile's account, read when the menu opens; a profile being logged in or out is busy. */
let accounts = new Map<string, ClaudeAccount>();
const busy = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version += 1;
  listeners.forEach((fn) => fn());
};
const useAccounts = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => version,
  );

function readAccounts() {
  void agentBackend.claudeAccounts().then(
    (found) => {
      accounts = new Map(found.map((a) => [a.profile, a]));
      changed();
    },
    (error: unknown) => report(error),
  );
}

function logInOrOut(profile: string, main: string, login: boolean) {
  busy.add(profile);
  changed();
  void agentBackend
    .claudeAuth(profile, login)
    .then(
      (account) => {
        accounts.set(profile, account);
        accountChanged(profile, main);
      },
      (error: unknown) => report(error),
    )
    .finally(() => {
      busy.delete(profile);
      changed();
    });
}

const PLANS: Record<string, string> = {
  pro: "Pro",
  max: "Max",
  team: "Team",
  enterprise: "Enterprise",
};

/** The plan beside a profile's name. */
function badge(account: ClaudeAccount | undefined) {
  if (!account?.loggedIn) return undefined;
  if (account.plan) return PLANS[account.plan] ?? account.plan;
  return account.method === "claude.ai" ? undefined : "API key";
}
/** The account under a profile's name. */
function detail(account: ClaudeAccount | undefined) {
  if (busy.has(account?.profile ?? ""))
    return account?.loggedIn ? "Logging out…" : "Waiting for the browser…";
  if (!account) return "…";
  return account.loggedIn ? (account.email ?? "Logged in") : "Not logged in";
}

const DoorIcon = ({ out }: { out: boolean }) => (
  <svg className="agent-glyph" viewBox="0 0 16 16" aria-hidden="true">
    {out ? (
      <path d="M6.5 2.5h-3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3M10.5 5l3 3-3 3M13.5 8h-7" />
    ) : (
      <path d="M9.5 2.5h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-3M6.5 5l3 3-3 3M9.5 8h-7" />
    )}
  </svg>
);

/** A profile's login, or its logout, which a second press confirms. */
function AccountButton({
  account,
  main,
}: {
  account: ClaudeAccount;
  main: string;
}) {
  const [asked, setAsked] = useState(false);
  const { profile, loggedIn } = account;
  const name = loggedIn
    ? `${asked ? "Confirm logging" : "Log"} out of ${profile}`
    : `Log in to ${profile}`;
  return (
    <button
      className={`agent-menu-action ${asked ? "asked" : ""}`}
      role="menuitem"
      tabIndex={-1}
      aria-label={name}
      title={asked ? "Press again to log out" : loggedIn ? "Log out" : "Log in"}
      disabled={busy.has(profile)}
      onBlur={() => setAsked(false)}
      onClick={() => {
        if (loggedIn && !asked) return setAsked(true);
        setAsked(false);
        logInOrOut(profile, main, !loggedIn);
      }}
    >
      <DoorIcon out={loggedIn} />
      {asked && <span>Log out?</span>}
    </button>
  );
}

const ProfileIcon = () => (
  <svg className="agent-pill-icon" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="5.5" r="2.8" />
    <path d="M2.5 14c.8-2.8 2.9-4.2 5.5-4.2s4.7 1.4 5.5 4.2" />
  </svg>
);

/** Claude's profiles by their folder names, each with its account and its login or logout
 * (Claude opens the browser to log in). */
export function ProfilePill({
  id,
  chat,
  about,
}: {
  id: string;
  chat: Session;
  about: AgentInfo | null;
}) {
  useAccounts();
  const profiles = about?.profiles ?? [];
  if (!profiles.length) return null;
  const main = profiles.find((p) => p.isDefault)?.name ?? profiles[0].name;
  const picked = chat.choices.profile || main;
  return (
    <Pill
      label="Claude profile"
      text={picked}
      icon={<ProfileIcon />}
      onOpen={readAccounts}
      sections={[
        {
          title: "Profiles",
          value: picked,
          options: profiles.map(({ name }) => {
            const account = accounts.get(name);
            return {
              id: name,
              label: name,
              badge: badge(account),
              detail: detail(account),
              action: account && (
                <AccountButton account={account} main={main} />
              ),
            };
          }),
          onPick: (name) => choose(id, { profile: name === main ? "" : name }),
        },
      ]}
    />
  );
}
