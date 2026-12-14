import { useGame } from "../../state/store";
import { Crest } from "../Crest";

/** Sculpted non-rectangular Field Manual — beveled/winged plates + pop-out hexagonal medallions. */
export function HowToPage() {
  const go = useGame((s) => s.go);
  return (
    <div className="page">
      <header className="page-banner">
        <div className="page-banner-title">
          <Crest kind="book" tone="gold" size={60} />
          <h2>Field Manual</h2>
        </div>
        <p>Guess one hidden FHE defense before your rival does — 3 shots each, zero leaked numbers, live collateral risk.</p>
      </header>

      <div className="manual-grid">
        {/* Featured 8-col wing plate with skewed ballistics gauge */}
        <article className="m-unit m-col-8 plate-shell">
          <Crest kind="target" tone="gold" className="crest m-medallion" size={72} />
          <div className="plate-frame wing-r">
            <div className="plate-body">
              <div className="m-head-row">
                <span className="m-tag">3 Clear Outcomes</span>
              </div>
              <h3>The Destroy Window (100% – 115%)</h3>
              <p>
                Every shot compares your <b>encrypted power</b> against the target's <b>hidden defense (D)</b> inside Zama FHE.
                Hit between <b>100% and 115% of D</b> to shatter the target. If you opened the round, your rival still gets one reply
                shot; if they shatter it too, the shot <b>closer to D</b> wins.
              </p>
              <div className="window-diagram" aria-label="Power compared with hidden defense">
                <div className="wd-bar">
                  <span className="wd-short">
                    <i>Short · +10..+90 pts</i>
                  </span>
                  <span className="wd-kill">
                    <i>Destroy</i>
                  </span>
                  <span className="wd-over">
                    <i>Overshoot · -25%/-50%</i>
                  </span>
                </div>
                <div className="wd-ticks">
                  <span>0</span>
                  <span style={{ left: "56%" }} className="hi">
                    100% · D
                  </span>
                  <span style={{ left: "73%" }} className="hi">
                    115% · 1.15D
                  </span>
                  <span style={{ left: "92%" }}>150%+</span>
                </div>
              </div>
            </div>
          </div>
        </article>

        {/* 4-col solid yellow beveled objective crest */}
        <article className="m-unit m-col-4 plate-shell">
          <Crest kind="rocket" tone="steel" className="crest m-medallion" size={72} />
          <div className="plate-frame wing-l yellow-rim">
            <div className="plate-body yellow-fill">
              <div className="m-head-row">
                <span className="m-tag">01 · Objective</span>
              </div>
              <h3>3 Shots Each. Equal Turns.</h3>
              <p>
                Fight the <b>on-chain FHE Bot</b> free, or duel another player for free or an encrypted stake in <b>cUSDC</b>, Zama's confidential USDC. Alternate
                turns choosing secret power from <b>1,000</b> to <b>100,000</b>. An encrypted <b>Zama coin flip</b> picks who opens,
                and a destroy only counts after the reply shot, so going first is no edge.
              </p>
            </div>
          </div>
        </article>

        {/* 4-col violet-medallion encrypted defense */}
        <article className="m-unit m-col-4 plate-shell">
          <Crest kind="lock" tone="violet" className="crest m-medallion" size={72} />
          <div className="plate-frame notched">
            <div className="plate-body">
              <div className="m-head-row">
                <span className="m-tag">02 · Hidden Target</span>
              </div>
              <h3>Encrypted Defense</h3>
              <p>
                When a match begins, the contract draws a random defense from <b>10,000 to 100,000</b> inside FHE. Nobody — not
                players, validators, or the deployer — can see it.
              </p>
            </div>
          </div>
        </article>

        {/* 4-col warm chalk private hints plate */}
        <article className="m-unit m-col-4 plate-shell">
          <Crest kind="eye" tone="steel" className="crest m-medallion" size={72} />
          <div className="plate-frame">
            <div className="plate-body chalk">
              <div className="m-head-row">
                <span className="m-tag">03 · Private Intel</span>
              </div>
              <h3>Shooter-Only Hints</h3>
              <p>Short hits look identical to everyone else. Only the shooter decrypts how close they came:</p>
              <div className="hint-stamps">
                <span className="tone cold">Scratch · &lt;50%</span>
                <span className="tone warm">Cracked · 50–80%</span>
                <span className="tone hot">Crumbling · 80–99%</span>
                <span className="tone bad">Overshot · &gt;115%</span>
              </div>
            </div>
          </div>
        </article>

        {/* 4-col crimson hazard village plate */}
        <article className="m-unit m-col-4 plate-shell">
          <Crest kind="house" tone="red" className="crest m-medallion" size={72} />
          <div className="plate-frame wing-r red-rim">
            <div className="plate-body hazard-fill">
              <div className="m-head-row">
                <span className="m-tag">04 · Collateral</span>
              </div>
              <h3>Mind the Village</h3>
              <p>
                Fire over <b>115%</b> and your rocket sails past the target into the village behind, burning a house live. Scores
                start at <b>100</b>: mild overshoot (115–150%) cuts <b>-25%</b>, heavy (&gt;150%) cuts <b>-50%</b>.
              </p>
            </div>
          </div>
        </article>

        {/* 6-col settlement plate */}
        <article className="m-unit m-col-6 plate-shell">
          <Crest kind="trophy" tone="gold" className="crest m-medallion" size={72} />
          <div className="plate-frame wing-l">
            <div className="plate-body">
              <div className="m-head-row">
                <span className="m-tag">05 · Settlement</span>
              </div>
              <h3>Sealed Scores, Public Proof</h3>
              <p>
                If the target survives all 6 shots, the higher <b>encrypted score</b> wins (ties refund both). Afterwards the
                defense, every power, and both scores unseal so anyone can re-verify the entire match.
              </p>
            </div>
          </div>
        </article>

        {/* 6-col warm chalk CTA plate */}
        <article className="m-unit m-col-6 plate-shell">
          <Crest kind="shield" tone="gold" className="crest m-medallion" size={72} />
          <div className="plate-frame wing-r yellow-rim">
            <div className="plate-body chalk">
              <div className="m-head-row">
                <span className="m-tag">06 · Why Zama FHE</span>
              </div>
              <h3>Why Encryption Matters</h3>
              <p>
                If defenses or powers were public, the first shot would hand the exact answer to the second player. FHE keeps every
                number sealed while the smart contract referees fairly.
              </p>
              <div className="cta-row">
                <button className="btn ink-solid skewed" onClick={() => go("hood")}>
                  <span>FHE Architecture</span>
                </button>
                <button className="btn primary skewed" onClick={() => (go("play"), useGame.setState({ quick: true }))}>
                  <span>Play Now ▶</span>
                </button>
              </div>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}
