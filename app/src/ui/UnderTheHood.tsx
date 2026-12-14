import { useEffect, useState } from "react";
import { ADDRESSES, EXPLORER, NETWORK } from "../config";
import { COPROCESSORS, KMS_OPERATORS, kmsSet, type KmsSet } from "../lib/kms";
import { publicClient } from "../web3/publicClient";
import { Lock } from "./common";
import { Emblem } from "./Emblem";

const svg = (children: React.ReactNode) => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);
const ICONS = {
  browser: svg(
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18" />
      <rect x="9" y="13" width="6" height="4.5" rx="1" />
      <path d="M10.2 13v-1.3a1.8 1.8 0 0 1 3.6 0V13" />
    </>,
  ),
  contract: svg(
    <>
      <path d="M7 3h8l4 4v14H7z" />
      <path d="M15 3v4h4" />
      <path d="M10 11h6M10 14h6M10 17h3" />
    </>,
  ),
  key: svg(
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l8-8M16 7l2 2M14 9l2 2" />
    </>,
  ),
};

const STEPS: { title: string; body: React.ReactNode; code: string }[] = [
  {
    title: "A defense nobody knows",
    code: "FHE.randEuint32() · FHE.randEbool()",
    body: (
      <>
        When the match opens, the contract draws the defense <b>inside FHE</b> (10k–100k). Stored only as a ciphertext — players,
        validators, and deployer never see it. A sealed coin, flipped the same way after the joiner calls heads or tails, picks
        who opens.
      </>
    ),
  },
  {
    title: "Power sealed in browser",
    code: "FHE.fromExternal(power, proof)",
    body: (
      <>
        The Zama SDK encrypts your power with the network key and attaches a ZK proof of validity. Only ciphertext ever touches
        the mempool or chain.
      </>
    ),
  },
  {
    title: "Blind on-chain ballistics",
    code: "FHE.ge · FHE.select · FHE.add",
    body: (
      <>
        The contract evaluates destroy window, closeness points, and percentage overshoot penalties directly on encrypted
        operands via Zama coprocessors.
      </>
    ),
  },
  {
    title: "Private shooter ACL",
    code: "FHE.allow(hint, shooter)",
    body: (
      <>
        Each short-hit hint (Scratch / Cracked / Crumbling) grants decrypt permission to the <b>shooter's address only</b>.
        Everyone else sees an identical impact.
      </>
    ),
  },
  {
    title: "2-bit public verdict",
    code: "makePubliclyDecryptable · checkSignatures",
    body: (
      <>
        Only two bits per shot — <i>destroyed?</i> and <i>overshot?</i> — are threshold-decrypted by Zama's KMS and verified
        on-chain before play continues. When both shots of a round destroy, only <i>who was closer</i> is revealed, never the
        powers.
      </>
    ),
  },
  {
    title: "Unsealed truth & client verify",
    code: "reveal → verifyMatch()",
    body: (
      <>
        After settlement, defense, powers, and scores become publicly decryptable and can be re-checked deterministically against
        the contract's integer math.
      </>
    ),
  },
];

/** Sculpted hexagonal pipeline + wing-cut spec pods with floating hex index badges. */
export function HoodBody({ titleId = "hood-title" }: { titleId?: string }) {
  return (
    <>
      <header className="page-banner">
        <div className="page-banner-title">
          <span className="hex-badge violet">
            <Emblem kind="lock" size={20} />
          </span>
          <h2 id={titleId}>FHE Architecture</h2>
        </div>
        <p>
          Fully homomorphic encryption lets <b>SiegeGame.sol</b> referee secret artillery shots without ever seeing a plaintext
          defense, power, or score.
        </p>
      </header>

      <section className="pipeline-stage plate-shell" aria-label="Cryptographic pipeline">
        <div className="plate-frame notched">
          <div className="plate-body hood-flow">
            <div className="pipe-node">
              <div className="pipe-hex">{ICONS.browser}</div>
              <b>Client Browser</b>
              <small>TFHE encrypt + ZK proof</small>
            </div>
            <div className="arrow">
              <span className="pkt">
                <Lock size={10} /> 0x9f3a…
              </span>
            </div>
            <div className="pipe-node">
              <div className="pipe-hex core">{ICONS.contract}</div>
              <b>SiegeGame.sol</b>
              <small>Encrypted FHE state machine</small>
            </div>
            <div className="arrow">
              <span className="pkt">2-BIT PROOF</span>
            </div>
            <div className="pipe-node">
              <div className="pipe-hex">{ICONS.key}</div>
              <b>Zama KMS</b>
              <small>Threshold signs allowed bits</small>
            </div>
          </div>
        </div>
      </section>

      <div className="spec-cards">
        {STEPS.map((s, i) => (
          <article className="spec-pod" key={i}>
            <span className="spec-num-hex">0{i + 1}</span>
            <div className="spec-pod-inner">
              <div className="t">{s.title}</div>
              <p>{s.body}</p>
              <code>{s.code}</code>
            </div>
          </article>
        ))}
      </div>

      <KmsLive />

      <div className="hood-note">
        {NETWORK === "sepolia" ? (
          <>
            <b>SEPOLIA LATENCY:</b> Each shot verdict takes ~20–40 s while Zama's coprocessors evaluate the encrypted shot and the
            KMS threshold-signs the 2-bit public verdict.
          </>
        ) : (
          <>
            <b>LOCAL MOCK MODE:</b> Verdicts resolve instantaneously against the local FHEVM mock. On Sepolia each verdict takes
            ~20–40 s for live coprocessor + KMS signing.
          </>
        )}
        {EXPLORER && ADDRESSES && (
          <>
            {" "}
            <a href={`${EXPLORER}/address/${ADDRESSES.game}`} target="_blank" rel="noreferrer">
              Inspect SiegeGame on Etherscan ↗
            </a>
          </>
        )}
      </div>
    </>
  );
}

/** The live Zama KMS signer set every public verdict must carry, read from its KMSVerifier. */
function KmsLive() {
  const [set, setSet] = useState<KmsSet | null>(null);
  useEffect(() => {
    let alive = true;
    kmsSet(publicClient as Parameters<typeof kmsSet>[0])
      .then((s) => alive && setSet(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!set) return null;
  const sepolia = NETWORK === "sepolia";
  return (
    <section className="plate-shell kms-live" aria-label="Zama KMS, live">
      <div className="plate-frame notched">
        <div className="plate-body">
          <div className="kms-count">
            <b>
              {set.threshold}
              <small> of </small>
              {set.signers.length}
            </b>
            <span>KMS signatures per verdict</span>
          </div>
          <div className="kms-text">
            <p>
              {sepolia ? (
                <>
                  Zama's decryption key is split between <b>{set.signers.length} independent KMS nodes</b>; no one of them can decrypt
                  alone. Every public bit this game reveals carries at least {set.threshold} of their signatures. The contract checks
                  them in <code>FHE.checkSignatures</code>, and <b>this page checks them again in your browser</b> against the signer
                  set read live from Zama's KMSVerifier.
                </>
              ) : (
                <>
                  Local mock KMS: {set.signers.length} signer, threshold {set.threshold}. On Sepolia the same check runs against
                  Zama's 13-node KMS.
                </>
              )}
            </p>
            {sepolia && (
              <>
                <div className="kms-ops" aria-label="KMS operators">
                  <span className="kms-role">KMS</span>
                  {KMS_OPERATORS.map((o) => (
                    <span key={o}>{o}</span>
                  ))}
                </div>
                <div className="kms-ops" aria-label="FHE coprocessors">
                  <span className="kms-role">Coprocessors</span>
                  {COPROCESSORS.map((o) => (
                    <span key={o}>{o}</span>
                  ))}
                </div>
              </>
            )}
            {EXPLORER && (
              <a className="kms-link" href={`${EXPLORER}/address/${set.verifier}#readContract`} target="_blank" rel="noreferrer">
                KMSVerifier on Etherscan ↗
              </a>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
