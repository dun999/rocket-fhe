import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPublicClient, createWalletClient, fallback, http, type Account, type Address, type Chain, type Hex, type Transport, type WalletClient } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { useAccount, useWalletClient } from "wagmi";
import { ADDRESSES, CHAIN_ID, NETWORK, RPC_URL, SEPOLIA_RPCS } from "../config";
import { zamaBackend, type FheBackend } from "../lib/fhe";
import { useGame } from "../state/store";
import { RULES, SiegeClient, signSessionConsent, type SessionGrant } from "../lib/siege";
import {
  clearSessionAccount,
  computeStipend,
  DEFAULT_STIPEND_WEI,
  getOrCreateSessionAccount,
  loadWantSession,
  makeSessionWallet,
  MIN_SESSION_ETH,
  refundSessionEth,
  saveWantSession,
  SESSION_TTL_SEC,
  type LocalWallet,
} from "./session";
import { chain } from "./wagmi";

type Wallet = WalletClient<Transport, Chain, Account>;

export interface SessionState {
  /** On-chain session matches our local browser key and hasn't expired. */
  registered: boolean;
  /** Registered, funded, AND FHE backend bound — ready for zero-popup play. */
  active: boolean;
  /** Registered & funded, currently initializing the session FHE worker (~50 ms). */
  binding: boolean;
  /** Local browser session key address (once wallet is connected). */
  address: Address | undefined;
  /** Remaining ETH gas stipend on the session key (wei). */
  balance: bigint;
  /** Unix expiry timestamp (seconds). */
  expiry: number;
  /** User preference: bundle 1-Click session setup into the first match start. */
  want: boolean;
  setWant: (v: boolean) => void;
  /** Register / top-up the session key on-chain in 1 wallet tx. */
  enable: (targetStipend?: bigint) => Promise<void>;
  /** Sweep remaining session ETH back to the owner wallet and revoke on-chain. */
  revokeAndRefund: () => Promise<{ refunded: bigint }>;
  /** If 1-Click is wanted but not yet active, returns a signed grant for *WithSession. */
  prepareForMatch: () => Promise<SessionGrant | undefined>;
  /** Re-read on-chain session registration and session ETH balance. */
  refresh: () => Promise<void>;
}

interface SiegeCtx {
  client: SiegeClient | undefined;
  account: Address | undefined;
  /** Burner account index when running local dev mode (?dev=N). */
  devIndex: number | undefined;
  /** True when an injected wallet is connected on the wrong network. */
  wrongChain: boolean;
  error: string | undefined;
  session: SessionState;
}

const noopAsync = async () => {};
const defaultSession: SessionState = {
  registered: false,
  active: false,
  binding: false,
  address: undefined,
  balance: 0n,
  expiry: 0,
  want: false,
  setWant: () => {},
  enable: noopAsync,
  revokeAndRefund: async () => ({ refunded: 0n }),
  prepareForMatch: async () => undefined,
  refresh: noopAsync,
};

const Ctx = createContext<SiegeCtx>({
  client: undefined,
  account: undefined,
  devIndex: undefined,
  wrongChain: false,
  error: undefined,
  session: defaultSession,
});

const publicClient = createPublicClient({
  chain,
  transport:
    NETWORK === "sepolia"
      ? fallback(
          SEPOLIA_RPCS.map((url) => http(url, { timeout: 12_000, retryCount: 1 })),
          { rank: false, retryCount: 2 },
        )
      : http(RPC_URL),
});

const HARDHAT_MNEMONIC = "test test test test test test test test test test test junk"; // public test mnemonic, local only

/**
 * Dev wallets (?dev=N), so a test can play without a wallet extension: on the local chain the funded
 * hardhat account N; on Sepolia, only on the dev server, a throwaway key the tester stored in this
 * browser under localStorage "rocket.devKey.N" (never in the URL).
 */
function devIndexFromUrl(): number | undefined {
  if (NETWORK !== "local" && !import.meta.env.DEV) return undefined;
  const v = new URLSearchParams(window.location.search).get("dev");
  if (v === null) return undefined;
  const index = Math.max(1, Math.min(19, Number(v) || 1));
  return NETWORK === "local" || localStorage.getItem(`rocket.devKey.${index}`) ? index : undefined;
}

function devAccount(index: number) {
  if (NETWORK === "local") return mnemonicToAccount(HARDHAT_MNEMONIC, { addressIndex: index });
  return privateKeyToAccount(localStorage.getItem(`rocket.devKey.${index}`) as Hex);
}

async function makeBackend(wallet: Wallet | undefined, permitContracts?: Address[]): Promise<FheBackend> {
  if (import.meta.env.VITE_NETWORK !== "sepolia") {
    const { mockBackend } = await import("../lib/mockFhe");
    return mockBackend(RPC_URL, wallet);
  }
  const [{ ZamaSDK, createConfig, sepolia: sepoliaFhe }, { ViemProvider, ViemSigner }, { web }] = await Promise.all([
    import("@zama-fhe/sdk"),
    import("@zama-fhe/sdk/viem"),
    import("@zama-fhe/sdk/web"),
  ]);
  const fheChain = { ...sepoliaFhe, network: RPC_URL } as const;
  // Generic config: a read-only provider always, a signer only once a wallet is connected,
  // so spectators can watch (and public decryption works) before anyone connects.
  const config = createConfig({
    chains: [fheChain],
    provider: new ViemProvider({ publicClient: publicClient as any }),
    ...(wallet ? { signer: new ViemSigner({ walletClient: wallet as any }) } : {}),
    relayers: { [fheChain.id]: web() } as any,
  } as any);
  return zamaBackend(new ZamaSDK(config), wallet ? permitContracts : undefined);
}

export function SiegeProvider({ children }: { children: ReactNode }) {
  const devIndex = useMemo(() => devIndexFromUrl(), []);
  const devWallet = useMemo<Wallet | undefined>(
    () =>
      devIndex === undefined
        ? undefined
        : (createWalletClient({ chain, transport: http(RPC_URL), account: devAccount(devIndex) }) as Wallet),
    [devIndex],
  );
  const { address, isConnected, chainId } = useAccount();
  const wrongChain = devIndex === undefined && isConnected && chainId !== chain.id;
  const { data: injectedWallet } = useWalletClient({ chainId: chain.id });
  const wallet = (devWallet ?? (address && !wrongChain ? injectedWallet : undefined)) as Wallet | undefined;
  const account = wallet?.account.address;
  useEffect(() => useGame.setState({ viewer: account }), [account]);

  const [state, setState] = useState<{ client?: SiegeClient; error?: string }>({});
  useEffect(() => {
    const addresses = ADDRESSES;
    if (!addresses) return;
    let alive = true;
    let created: FheBackend | undefined;
    // Combine SiegeGame + RocketUSD into one EIP-712 permit when using the owner wallet
    makeBackend(wallet, [addresses.game, addresses.token]).then(
      (fhe) => {
        if (!alive) {
          fhe.dispose?.();
          return;
        }
        created = fhe;
        const client = new SiegeClient(fhe, publicClient as any, wallet, addresses);
        // Refuse to play against a contract with other rules than the ones this build was made for:
        // the verifier and the hints would silently disagree with the chain.
        client.rulesVersion().then(
          (v) => {
            if (!alive) return;
            if (v === RULES.RULES_VERSION) setState({ client });
            else setState({ error: `This app is built for game rules v${RULES.RULES_VERSION}, but the contract at ${addresses.game} runs v${v}. Update the app or the deployment.` });
          },
          (e) => alive && setState({ error: `Can't read the game contract at ${addresses.game}: ${e?.shortMessage ?? e?.message ?? e}` }),
        );
        // fetch keys in the background so the player's first FIRE doesn't wait on it
        void fhe.warmup?.(addresses.game, wallet?.account.address ?? addresses.game);
      },
      (e) => alive && setState({ error: `FHE backend failed to start: ${e?.message ?? e}` }),
    );
    return () => {
      alive = false;
      created?.dispose?.();
    };
  }, [wallet]);

  const error = !ADDRESSES ? `No Siege deployment for ${NETWORK}. Run the deploy + export scripts.` : state.error;
  // Don't expose a client bound to a previous wallet while a wallet switch/disconnect is still initializing
  const client = state.client?.walletClient === wallet ? state.client : undefined;

  // ───────────── 1-Click Session Key lifecycle ─────────────

  const [want, setWantState] = useState(() => loadWantSession(devIndex !== undefined));
  const setWant = useCallback((v: boolean) => {
    setWantState(v);
    saveWantSession(v);
  }, []);

  const [keyGen, setKeyGen] = useState(0);
  const sessionWallet = useMemo<LocalWallet | undefined>(() => {
    void keyGen;
    if (!ADDRESSES || !account) return undefined;
    return makeSessionWallet(getOrCreateSessionAccount(CHAIN_ID, ADDRESSES.game, account), chain, RPC_URL);
  }, [account, keyGen]);

  const [sesMeta, setSesMeta] = useState<{
    account?: Address;
    registered: boolean;
    expiry: number;
    balance: bigint;
  }>({ registered: false, expiry: 0, balance: 0n });

  const refresh = useCallback(async () => {
    if (!client || !account || !sessionWallet) return;
    const [onChain, balance] = await Promise.all([
      client.getSession(account),
      publicClient.getBalance({ address: sessionWallet.account.address }).catch(() => 0n),
    ]);
    const now = Math.floor(Date.now() / 1000);
    const registered = onChain.key.toLowerCase() === sessionWallet.account.address.toLowerCase() && onChain.expiry > now + 60;
    setSesMeta({ account, registered, expiry: onChain.expiry, balance });
  }, [client, account, sessionWallet]);

  useEffect(() => {
    if (!client || !account || !sessionWallet) return;
    let alive = true;
    const run = async () => {
      if (!alive) return;
      await refresh();
    };
    void run();
    return () => {
      alive = false;
    };
  }, [client, account, sessionWallet, refresh]);

  const metaForAccount = useMemo(
    () => (sesMeta.account === account ? sesMeta : { registered: false, expiry: 0, balance: 0n }),
    [sesMeta, account],
  );
  const sessionEligible = metaForAccount.registered && metaForAccount.balance >= MIN_SESSION_ETH;

  // Bind an FHE backend for the session wallet whenever the session is eligible, and update the
  // existing SiegeClient in-place so useMatchSync never tears down on session activation.
  const sessionFheRef = useRef<{ wallet?: LocalWallet; fhe?: FheBackend }>({});
  const [boundWallet, setBoundWallet] = useState<LocalWallet | undefined>(undefined);
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    const addresses = ADDRESSES;
    if (!client || !addresses) return;
    if (!sessionEligible || !sessionWallet) {
      client.setSession(undefined);
      return;
    }
    let alive = true;
    const bind = (fhe: FheBackend) => {
      if (!alive) return;
      client.setSession({
        wallet: sessionWallet,
        fhe,
        onSpend: () => void refreshRef.current(),
      });
      setBoundWallet(sessionWallet);
    };
    if (sessionFheRef.current.wallet === sessionWallet && sessionFheRef.current.fhe) {
      bind(sessionFheRef.current.fhe);
      return;
    }
    sessionFheRef.current.fhe?.dispose?.();
    sessionFheRef.current = {};
    makeBackend(sessionWallet, [addresses.game]).then(
      (fhe) => {
        if (!alive) {
          fhe.dispose?.();
          return;
        }
        sessionFheRef.current = { wallet: sessionWallet, fhe };
        bind(fhe);
        void fhe.warmup?.(addresses.game, sessionWallet.account.address);
      },
      (e) => console.warn("session fhe init", e),
    );
    return () => {
      alive = false;
    };
  }, [client, sessionEligible, sessionWallet]);

  // Dispose session FHE worker when wallet changes or provider unmounts
  useEffect(
    () => () => {
      sessionFheRef.current.fhe?.dispose?.();
      sessionFheRef.current = {};
    },
    [sessionWallet],
  );

  const sessionActive = sessionEligible && !!sessionWallet && boundWallet === sessionWallet && !!client?.hasSession;
  const sessionBinding = sessionEligible && !sessionActive;

  const prepareForMatch = useCallback(async (): Promise<SessionGrant | undefined> => {
    if (!client || !account || !sessionWallet || !ADDRESSES || !want || sessionEligible) return undefined;
    const [ownerBal, sesBal] = await Promise.all([
      publicClient.getBalance({ address: account }),
      publicClient.getBalance({ address: sessionWallet.account.address }),
    ]);
    const value = computeStipend(ownerBal, sesBal, DEFAULT_STIPEND_WEI);
    // If session would still be below minimum gas, skip auto-bundling rather than creating a broken session
    if (sesBal + value < MIN_SESSION_ETH) return undefined;
    const expiry = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
    const sig = await signSessionConsent(sessionWallet, account, expiry, ADDRESSES.game);
    return { address: sessionWallet.account.address, expiry, sig, value };
  }, [client, account, sessionWallet, want, sessionEligible]);

  const enable = useCallback(
    async (targetStipend = DEFAULT_STIPEND_WEI) => {
      if (!client || !account || !sessionWallet || !ADDRESSES) throw new Error("Connect a wallet first");
      const [ownerBal, sesBal] = await Promise.all([
        publicClient.getBalance({ address: account }),
        publicClient.getBalance({ address: sessionWallet.account.address }),
      ]);
      const value = computeStipend(ownerBal, sesBal, targetStipend);
      if (sesBal + value < MIN_SESSION_ETH) throw new Error("Need a little more ETH in your wallet to fund the 1-Click gas key.");
      const expiry = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
      const sig = await signSessionConsent(sessionWallet, account, expiry, ADDRESSES.game);
      await client.registerSession({ address: sessionWallet.account.address, expiry, sig, value });
      await refresh();
    },
    [client, account, sessionWallet, refresh],
  );

  const revokeAndRefund = useCallback(async (): Promise<{ refunded: bigint }> => {
    if (!client || !account || !sessionWallet || !ADDRESSES) return { refunded: 0n };
    let refunded = 0n;
    try {
      refunded = await refundSessionEth(publicClient as any, sessionWallet, account);
    } catch (e) {
      console.warn("session refund", e);
    }
    if (metaForAccount.registered) {
      await client.revokeSession();
    }
    client.setSession(undefined);
    clearSessionAccount(CHAIN_ID, ADDRESSES.game, account);
    setKeyGen((n) => n + 1);
    await refresh();
    return { refunded };
  }, [client, account, sessionWallet, metaForAccount.registered, refresh]);

  const session: SessionState = useMemo(
    () => ({
      registered: metaForAccount.registered,
      active: sessionActive,
      binding: sessionBinding,
      address: sessionWallet?.account.address,
      balance: metaForAccount.balance,
      expiry: metaForAccount.expiry,
      want,
      setWant,
      enable,
      revokeAndRefund,
      prepareForMatch,
      refresh,
    }),
    [metaForAccount, sessionActive, sessionBinding, sessionWallet, want, setWant, enable, revokeAndRefund, prepareForMatch, refresh],
  );

  return <Ctx.Provider value={{ client, account, devIndex, wrongChain, error, session }}>{children}</Ctx.Provider>;
}

export const useSiege = () => useContext(Ctx);
