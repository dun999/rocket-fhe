import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { sfx } from "../audio/sfx";
import { NETWORK } from "../config";
import { formatToken, TEST_GRANT, TOKEN } from "../lib/siege";
import { useGame, type GfxQuality, type Page } from "../state/store";
import { formatEthShort } from "../web3/session";
import { useSiege } from "../web3/SiegeProvider";
import { chain } from "../web3/wagmi";
import { errText, Lock, short, useNow } from "./common";
import { Emblem } from "./Emblem";
import { useLobbyLists } from "./lobbyData";

let refreshBalance: () => void = () => {};
export const requestBalanceRefresh = () => refreshBalance();

function Balance() {
  const { client, account, devIndex } = useSiege();
  const [balState, setBalState] = useState<{ account?: string; value?: bigint }>({});
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState(devIndex !== undefined);
  const toast = useGame((s) => s.toast);
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (!client || !account) return;
    const id = ++seq.current;
    setBusy(true);
    try {
      const value = await client.myBalance();
      if (seq.current === id) {
        setBalState({ account, value });
        setRevealed(true);
      }
    } catch (e) {
      if (seq.current === id) toast("error", `Couldn't decrypt balance: ${errText(e)}`);
    } finally {
      if (seq.current === id) setBusy(false);
    }
  }, [client, account, toast]);

  useEffect(() => {
    if (revealed) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, account]);
  useEffect(() => {
    refreshBalance = () => revealed && void load();
    return () => {
      refreshBalance = () => {};
    };
  }, [load, revealed]);

  if (!account) return null;
  const bal = balState.account === account ? balState.value : undefined;
  if (bal === undefined)
    return (
      <button className="chip" onClick={load} disabled={busy} title={`Your ${TOKEN} balance (Zama's confidential USDC) is encrypted on-chain. Click to decrypt.`}>
        <Lock size={10} /> {busy ? "…" : TOKEN}
      </button>
    );
  return (
    <>
      <button className="chip mono" onClick={load} title="Encrypted ERC-7984 balance, decrypted only for you. Click to refresh.">
        <span style={{ color: "var(--yellow)" }}>●</span>
        {busy ? "…" : formatToken(bal)} {TOKEN}
      </button>
      <CashOut balance={bal} />
    </>
  );
}

/** Mint test USDC and shield it into cUSDC with Zama's wrapper (three wallet confirmations). */
function GetTokens() {
  const { client, account } = useSiege();
  const toast = useGame((s) => s.toast);
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  if (!account) return null;
  const label = ["", "Minting USDC 1/3…", "Approving 2/3…", "Shielding 3/3…"][step];
  return (
    <button
      className="chip"
      disabled={!client || step > 0}
      title={`Mint 1,000 test USDC (Zama's Sepolia USDC mock) and shield it into ${TOKEN}, Zama's confidential USDC: mint, approve, wrap.`}
      onClick={async () => {
        if (!client) return;
        setStep(1);
        try {
          await client.shieldTestUsdc(TEST_GRANT, setStep);
          toast("success", `${formatToken(TEST_GRANT)} USDC shielded into ${TOKEN}: your balance is now encrypted on-chain.`);
          requestBalanceRefresh();
        } catch (e) {
          toast("error", errText(e));
        } finally {
          setStep(0);
        }
      }}
    >
      {step > 0 ? label : `+1K ${TOKEN}`}
    </button>
  );
}

/**
 * Unshield the whole cUSDC balance back to plain USDC. The amount becomes public (it is paid out as
 * an ordinary ERC-20 transfer), decrypted by Zama's KMS, whose signatures are checked here and by the
 * wrapper. An interrupted cash-out is finished from here too.
 */
function CashOut({ balance }: { balance: bigint }) {
  const { client, account } = useSiege();
  const toast = useGame((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const pending = client?.pendingCashOut() ?? null;
  if (!account || (balance === 0n && !pending)) return null;
  return (
    <button
      className="chip"
      disabled={!client || busy}
      title={`Unshield your whole ${TOKEN} balance to plain USDC. The amount becomes public: Zama's KMS decrypts it, and the wrapper pays it out only against their signatures.`}
      onClick={async () => {
        if (!client) return;
        setBusy(true);
        try {
          const out = pending ? await client.finishCashOut(pending) : await client.cashOut();
          if (out) {
            const kms = out.kms?.ok ? ` · ${out.kms.valid} of ${out.kms.total} KMS nodes signed ✓` : "";
            toast("success", `Cashed out ${formatToken(out.amount)} USDC to your wallet${kms}`);
          }
          requestBalanceRefresh();
        } catch (e) {
          toast("error", errText(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "Cashing out…" : pending ? "Finish cash-out" : "→ USDC"}
    </button>
  );
}

function SessionPill() {
  const { account, devIndex, session } = useSiege();
  const toast = useGame((s) => s.toast);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"enable" | "revoke" | undefined>();
  const now = useNow(60_000);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!account || devIndex !== undefined) return null;

  const hoursLeft = session.expiry ? Math.max(0, Math.round((session.expiry * 1000 - now) / 3600_000)) : 0;
  const dotColor = session.active ? "var(--green)" : session.registered ? "var(--yellow)" : "var(--muted)";
  const label = session.active
    ? `⚡ ${formatEthShort(session.balance)} ETH`
    : session.registered
      ? "⚡ Low gas"
      : "⚡ 1-Click";

  return (
    <div className="session-wrap" ref={wrapRef}>
      <button
        className="chip"
        onClick={() => {
          sfx.click();
          setOpen((v) => !v);
        }}
        title="1-Click Play session key: zero wallet popups during duels"
      >
        <span className="dot" style={{ background: dotColor, width: 6, height: 6 }} />
        {label}
      </button>
      {open && (
        <div className="session-pop" role="dialog" aria-label="1-Click Play session">
          <div className="session-head">
            <span>⚡ 1-Click Session</span>
            <span className={`session-tag ${session.active ? "on" : ""}`}>
              {session.active ? "Active" : session.registered ? "Low gas" : "Off"}
            </span>
          </div>
          <p className="session-desc">
            Uses a local session key to fire shots, relay KMS proofs, decrypt your hints, and launch free matches without wallet popups.
            Staked matches always require your main wallet.
          </p>
          {session.address && (
            <div className="session-kv">
              <span>Key</span>
              <span>{short(session.address)}</span>
              <span>Gas</span>
              <span>{formatEthShort(session.balance)} ETH</span>
              {session.registered && (
                <>
                  <span>TTL</span>
                  <span>~{hoursLeft}h</span>
                </>
              )}
            </div>
          )}
          <div className="session-btns">
            <button
              className="btn sm primary"
              disabled={!!busy}
              onClick={async () => {
                setBusy("enable");
                try {
                  await session.enable();
                  toast("success", "1-Click Play enabled — enjoy zero-popup duels!");
                } catch (e) {
                  toast("error", errText(e));
                } finally {
                  setBusy(undefined);
                }
              }}
            >
              {busy === "enable" ? "Confirming…" : session.active ? "Top up gas" : "Enable (1 tx)"}
            </button>
            {(session.registered || session.balance > 0n) && (
              <button
                className="btn sm ghost"
                disabled={!!busy}
                onClick={async () => {
                  setBusy("revoke");
                  try {
                    const { refunded } = await session.revokeAndRefund();
                    toast(
                      "info",
                      refunded > 0n
                        ? `Session ended · refunded ${formatEthShort(refunded)} ETH to your wallet.`
                        : "Session revoked.",
                    );
                    setOpen(false);
                  } catch (e) {
                    toast("error", errText(e));
                  } finally {
                    setBusy(undefined);
                  }
                }}
              >
                {busy === "revoke" ? "Refunding…" : "End & refund"}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Wallet() {
  const { account, devIndex, wrongChain } = useSiege();
  const { isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  if (wrongChain)
    return (
      <>
        <ConnectButton />
        <button className="btn ghost sm icon-btn" onClick={() => disconnect()} title="Disconnect wallet">
          ✕
        </button>
      </>
    );
  if (account)
    return (
      <span className="chip mono wallet-chip" title={account}>
        <span className="dot" style={{ background: "var(--green)", width: 6, height: 6 }} />
        {devIndex !== undefined ? `dev#${devIndex} ` : ""}
        {short(account)}
        {isConnected && devIndex === undefined && (
          <button className="wallet-x" onClick={() => disconnect()} title="Disconnect">
            ✕
          </button>
        )}
      </span>
    );
  return <ConnectButton />;
}

export function ConnectButton({ big = false }: { big?: boolean }) {
  const { wrongChain } = useSiege();
  const { connectors, connect, isPending } = useConnect();
  const { switchChain, isPending: switching } = useSwitchChain();
  const toast = useGame((s) => s.toast);
  const injected = connectors[0];
  if (wrongChain) {
    return (
      <button
        className={`btn danger ${big ? "big" : "sm"}`}
        disabled={switching}
        onClick={() => switchChain({ chainId: chain.id }, { onError: (e) => toast("error", errText(e)) })}
      >
        {switching ? "Switching…" : `Switch to ${NETWORK === "sepolia" ? "Sepolia" : "Local FHEVM"}`}
      </button>
    );
  }
  return (
    <>
      {NETWORK === "local" && (
        <a className={`btn ghost ${big ? "big" : "sm"}`} href="?dev=5" title="Local only: use a funded hardhat test account">
          Dev wallet
        </a>
      )}
      <button
        className={`btn primary skewed ${big ? "big" : "sm"}`}
        disabled={!injected || isPending}
        onClick={() => injected && connect({ connector: injected }, { onError: (e) => toast("error", errText(e)) })}
      >
        <span>{isPending ? "Connecting…" : "Connect"}</span>
      </button>
    </>
  );
}

const GFX_NEXT: Record<GfxQuality, GfxQuality> = { balanced: "lite", lite: "high", high: "balanced" };
const GFX_LABEL: Record<GfxQuality, string> = { high: "GFX:HI", balanced: "GFX:BAL", lite: "GFX:LO" };

function GfxToggle() {
  const gfx = useGame((s) => s.gfx);
  const setGfx = useGame((s) => s.setGfx);
  return (
    <button
      className="chip"
      title={`Graphics quality: ${gfx}. Click to cycle High / Balanced / Lite.`}
      onClick={() => {
        sfx.click();
        setGfx(GFX_NEXT[gfx]);
      }}
    >
      {GFX_LABEL[gfx]}
    </button>
  );
}

function DayNightToggle() {
  const night = useGame((s) => s.night);
  const setNight = useGame((s) => s.setNight);
  return (
    <button
      className={`daynight ${night ? "is-night" : ""}`}
      role="switch"
      aria-checked={night}
      aria-label={night ? "Switch to day" : "Switch to night"}
      title={night ? "Sunrise" : "Nightfall"}
      onClick={() => {
        sfx.unlock();
        sfx.click();
        setNight(!night);
      }}
    >
      <span className="dn-track">
        <i className="dn-star s1" />
        <i className="dn-star s2" />
        <i className="dn-star s3" />
        <i className="dn-cloud" />
      </span>
      <span className="dn-knob">
        <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden="true">
          <g className="dn-sun">
            {Array.from({ length: 8 }, (_, i) => (
              <rect key={i} x="-1" y="-11" width="2" height="3.8" rx="1" transform={`rotate(${i * 45})`} />
            ))}
            <circle r="5" />
          </g>
          <g className="dn-moon">
            <circle r="6.8" />
            <circle className="dn-crater" cx="2.2" cy="-2" r="1.5" />
            <circle className="dn-crater" cx="-2.4" cy="2.2" r="1" />
          </g>
        </svg>
      </span>
    </button>
  );
}

const NAV: { page: Page; label: string }[] = [
  { page: "play", label: "Play" },
  { page: "challenges", label: "Challenges" },
  { page: "battles", label: "Battles" },
  { page: "howto", label: "Manual" },
  { page: "hood", label: "FHE Spec" },
];

function Nav() {
  const screen = useGame((s) => s.screen);
  const page = useGame((s) => s.page);
  const go = useGame((s) => s.go);
  const { account } = useSiege();
  const { open, mine } = useLobbyLists(account);
  return (
    <nav className="nav" aria-label="Main">
      {NAV.map((n) => {
        const badge = n.page === "challenges" ? mine.length || open.length : 0;
        const current = screen === "lobby" && page === n.page;
        return (
          <button
            key={n.page}
            className="nav-item"
            aria-current={current ? "page" : undefined}
            title={n.label}
            onClick={() => {
              sfx.click();
              go(n.page);
            }}
          >
            <span className="nav-inner">
              <span>{n.label}</span>
              {badge > 0 && (
                <i
                  className={`nav-badge ${mine.length ? "mine" : ""}`}
                  title={mine.length ? `${mine.length} unfinished match(es)` : `${open.length} open challenge(s)`}
                >
                  {badge}
                </i>
              )}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

export function TopBar() {
  const go = useGame((s) => s.go);
  const screen = useGame((s) => s.screen);
  const muted = useGame((s) => s.muted);
  const set = useGame((s) => s.set);
  return (
    <header className="topbar">
      <button className="brand" onClick={() => go("play")} title={screen === "lobby" ? "Title screen" : "Back to lobby"}>
        <span className="brand-hex" aria-hidden="true">
          <Emblem kind="rocket" size={16} />
        </span>
        <span className="brand-title">
          ROCKET<span>!</span>
        </span>
      </button>
      {screen === "lobby" && <Nav />}
      <div className="spacer" />
      <div className="topbar-tools">
        <span className="chip net">
          <i />
          {NETWORK === "local" ? "LOCAL" : "SEPOLIA"}
        </span>
        <GetTokens />
        <Balance />
        <SessionPill />
        <Wallet />
        <GfxToggle />
        <DayNightToggle />
        <button
          className="chip icon-chip"
          aria-label={muted ? "Unmute" : "Mute"}
          title={muted ? "Unmute audio" : "Mute audio"}
          onClick={() => {
            sfx.setMuted(!muted);
            set({ muted: !muted });
            if (muted) sfx.click();
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3.5 9h4l5-4.5v15l-5-4.5h-4z" fill="currentColor" />
            {muted ? (
              <path d="M16 9l5 6M21 9l-5 6" stroke="var(--red)" strokeWidth="2.2" strokeLinecap="round" fill="none" />
            ) : (
              <path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.4a8 8 0 0 1 0 11.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
            )}
          </svg>
        </button>
      </div>
    </header>
  );
}
