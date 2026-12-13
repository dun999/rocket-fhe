// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16, euint32, euint64, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title Rocket! (SiegeGame): a confidential rocket duel on Zama FHEVM
/// @notice Two players (optionally staking a confidential token) take turns firing at a target whose
///         defense D is random and ENCRYPTED. Each shot is just an encrypted power. Every rocket
///         reaches the target, and every outcome except "destroyed" and "overshot" stays encrypted.
///         Only the shooter can decrypt a coarse hint about their own shot; scores stay sealed from
///         everyone until the end. Everything is revealed when the match ends.
///         A player can also duel the contract itself: the bot picks its power from its OWN
///         encrypted hints (it narrows D under FHE), so even the bot never sees a clear number.
///
///  Hit rules (P = power, D = defense; all evaluated under FHE; players start with 100 pts):
///    P <  D               → Short:   score += 10 · floor(10·P/D), private hint (Scratch/Cracked/Crumbling)
///    D <= P <= 1.15·D     → Destroy: the shooter wins (after the reply shot, see below)
///    1.15·D < P <= 1.50·D → Mild overshoot into the village: -25 % score (public "overshot" bit)
///    P >  1.50·D          → Heavy overshoot into the village: -50 % score (same public bit)
///  Turns alternate over 3 rounds. A Zama coin flip (encrypted random bit, revealed with Zama's
///  signatures) decides who opens; the joiner calls heads or tails. When the opener destroys the
///  target, the other player still gets the reply shot of that round, so both always get the same
///  number of tries. If both destroy it, the shot closer to D (the lower power) wins; identical
///  powers refund both. After 6 shots without a kill, the higher encrypted score wins; a tie
///  refunds both. Stake 0 = a free match: no token moves at all.
contract SiegeGame is ZamaEthereumConfig, EIP712 {
    // ───────────────────────────── Types ─────────────────────────────

    enum Status {
        None,
        Open, // created, waiting for an opponent
        Funding, // opponent joined, waiting for the public coin flip (and "both stakes arrived") proof
        Active, // waiting for the current player to fire
        AwaitingReveal, // a shot was fired, waiting for its public (destroyed, overshot[, lead]) proof
        Finalizing, // the last turn timed out, waiting for the public points comparison
        Settled,
        Cancelled
    }

    enum EndReason {
        None,
        Destroyed,
        Points,
        Tie,
        Forfeit,
        Unfunded,
        Withdrawn,
        Stalled // no public result arrived within RELAY_TIMEOUT; stakes refunded
    }

    /// @dev Values of the encrypted per-shot hint (euint8).
    uint8 internal constant HINT_SCRATCH = 0; // < 50 %
    uint8 internal constant HINT_CRACKED = 1; // 50 – 79 %
    uint8 internal constant HINT_CRUMBLING = 2; // 80 – 99 %
    uint8 internal constant HINT_VILLAGE = 3; // > 115 % — punched through into the village
    uint8 internal constant HINT_DESTROYED = 4;

    /// @dev Values of the encrypted `lead` (euint8): who wins a double destroy, or on points.
    uint8 internal constant LEAD_SEAT0 = 1;
    uint8 internal constant LEAD_SEAT1 = 2;
    uint8 internal constant LEAD_LEVEL = 3;

    struct Shot {
        address shooter;
        bool timedOut;
        bool destroyed;
        bool overshot;
        bool powerRevealed;
        uint32 revealedPower;
        euint32 power; // encrypted (capped) power
        euint8 hint; // encrypted hint, shooter-only until the end
        ebool hit; // encrypted "destroyed" bit, public once fired
        ebool over; // encrypted "overshot" bit, public once fired
    }

    struct Match {
        address[2] players;
        address winner;
        uint64 stake;
        uint64 turnDeadline;
        uint64 relayDeadline; // Funding / AwaitingReveal / Finalizing: abortStuck() opens after this
        Status status;
        EndReason endReason;
        uint8 objectType;
        uint8 shotsFired;
        uint8 current;
        uint8 opener; // seat that fires shots 0, 2 and 4 (won the coin flip)
        uint8 relays; // counts the waits for a public result; reveal() must name the current one
        uint8[2] strikes; // consecutive timeouts per player
        bool calledHeads; // the joiner's call
        bool coinHeads; // the revealed coin
        bool truthRecorded;
        uint32 revealedDefense;
        euint32 defense;
        euint32[12] thresholds; // D·10, D·20, … D·100, D·115, D·150
        euint16[2] scores;
        euint64[2] deposits;
        ebool[2] funded;
        ebool bothFunded; // staked matches: both stakes arrived
        ebool coin; // the coin flip: true = heads
        euint8 lead; // LEAD_*: closer shot of a double destroy, or more points; public with the deciding shot
        euint32 botLo; // bot matches: the bot's encrypted belief interval for D
        euint32 botHi;
    }

    struct Session {
        address key;
        uint48 expiry;
    }

    // ───────────────────────────── Constants ─────────────────────────────

    /// @notice Version of the game rules. The app refuses to play against any other value.
    uint16 public constant RULES_VERSION = 3;
    /// @notice Shots per match, 3 per player.
    uint8 public constant TOTAL_SHOTS = 6;
    /// @notice Number of cosmetic target models.
    uint8 public constant OBJECT_TYPES = 4;
    /// @notice Smallest possible hidden defense.
    uint32 public constant DEFENSE_MIN = 10_000;
    /// @notice Largest possible hidden defense.
    uint32 public constant DEFENSE_MAX = 100_000;
    /// @notice Any power above this is clamped to it.
    uint32 public constant POWER_CAP = 200_000;
    /// @notice A shot destroys the target when D <= P <= D * DESTROY_WINDOW_PCT / 100.
    uint32 public constant DESTROY_WINDOW_PCT = 115;
    /// @notice Above D * HEAVY_OVERKILL_PCT / 100 an overshoot costs 50 % of the score instead of 25 %.
    uint32 public constant HEAVY_OVERKILL_PCT = 150;
    /// @notice Both players start every match with this many points.
    uint16 public constant STARTING_SCORE = 100;
    /// @notice Seconds a player has to fire before anyone may burn their turn.
    uint64 public constant TURN_TIME = 180;
    /// @notice Consecutive missed turns that forfeit the match.
    uint8 public constant MAX_STRIKES = 2;
    /// @notice Longest lifetime a session key may be registered for.
    uint48 public constant MAX_SESSION_TTL = 7 days;
    /// @notice How long a match may wait for a public result before anyone can cancel it with a refund.
    uint64 public constant RELAY_TIMEOUT = 1 days;
    /// @notice EIP-712 type a session key signs to agree to act for `owner` until `expiry`.
    bytes32 public constant SESSION_TYPEHASH = keccak256("Session(address owner,uint48 expiry)");

    /// @notice The confidential ERC-7984 token used for stakes.
    IERC7984 public immutable token; // solhint-disable-line immutable-vars-naming
    uint64[] private _stakeTiers;

    /// @notice Number of matches created so far; match ids run from 1 to matchCount.
    uint256 public matchCount;
    mapping(uint256 id => Match data) private _matches;
    mapping(uint256 id => Shot[] shots) private _shots;
    /// @notice The session key registered by each player, with its expiry.
    mapping(address owner => Session session) public sessions;
    /// @notice The player each session key acts for.
    mapping(address session => address owner) public sessionOwner;

    // ───────────────────────────── Events ─────────────────────────────

    /// @notice A match was opened.
    /// @param id Match id.
    /// @param creator The player who opened it.
    /// @param stake Stake per player in token units (0 = free).
    event MatchCreated(uint256 indexed id, address indexed creator, uint64 stake);
    /// @notice A second player joined.
    /// @param id Match id.
    /// @param joiner The joining player (the game contract itself for a bot match).
    /// @param calledHeads The joiner's call for the coin flip (false for a bot match).
    event MatchJoined(uint256 indexed id, address indexed joiner, bool calledHeads);
    /// @notice The coin flip was revealed and verified.
    /// @param id Match id.
    /// @param heads The coin.
    /// @param calledHeads The joiner's call.
    /// @param opener Seat (0 or 1) that opens: the joiner when the call was right, else the creator.
    event CoinFlipped(uint256 indexed id, bool heads, bool calledHeads, uint8 opener);
    /// @notice The hidden defense was drawn and play began.
    /// @param id Match id.
    /// @param firstShooter Seat (0 or 1) that fires first.
    /// @param objectType Cosmetic target model.
    event MatchStarted(uint256 indexed id, uint8 firstShooter, uint8 objectType);
    /// @notice A turn began.
    /// @param id Match id.
    /// @param current Seat whose turn it is.
    /// @param shotIndex Index of the shot about to be fired.
    /// @param deadline Time after which the turn can be burned.
    event TurnStarted(uint256 indexed id, uint8 indexed current, uint8 shotIndex, uint64 deadline);
    /// @notice A shot was fired; its (destroyed, overshot) bits now wait for public decryption, with
    ///         the encrypted lead too when this shot decides the match (a reply or the last shot).
    /// @param id Match id.
    /// @param shotIndex Index of the shot.
    /// @param shooter The player who fired (the game contract for the bot).
    /// @param destroyedHandle Handle of the encrypted "destroyed" bit.
    /// @param overshotHandle Handle of the encrypted "overshot" bit.
    event ShotFired(
        uint256 indexed id,
        uint8 indexed shotIndex,
        address indexed shooter,
        bytes32 destroyedHandle,
        bytes32 overshotHandle
    );
    /// @notice The public result of a shot was verified and applied.
    /// @param id Match id.
    /// @param shotIndex Index of the shot.
    /// @param destroyed Whether the shot destroyed the target.
    /// @param overshot Whether the shot overshot into the village.
    event ShotResolved(uint256 indexed id, uint8 indexed shotIndex, bool destroyed, bool overshot);
    /// @notice A player ran out of time and their turn was burned.
    /// @param id Match id.
    /// @param shotIndex Index of the burned shot.
    /// @param player The player who missed the turn.
    event TimeoutClaimed(uint256 indexed id, uint8 indexed shotIndex, address indexed player);
    /// @notice The last turn timed out; the points comparison now waits for public decryption.
    /// @param id Match id.
    /// @param leadHandle Handle of the encrypted lead (1 = seat 0 has more points, 2 = seat 1, 3 = equal).
    event MatchFinalizing(uint256 indexed id, bytes32 leadHandle);
    /// @notice The match ended with a result.
    /// @param id Match id.
    /// @param winner The winner (zero address for a tie).
    /// @param reason How the match ended.
    event MatchSettled(uint256 indexed id, address indexed winner, EndReason reason);
    /// @notice The match ended without a winner and stakes were returned.
    /// @param id Match id.
    /// @param reason Why it was cancelled.
    event MatchCancelled(uint256 indexed id, EndReason reason);
    /// @notice The decrypted defense and powers were checked against Zama's signatures and stored.
    /// @param id Match id.
    /// @param defense The clear defense.
    event TruthRecorded(uint256 indexed id, uint32 defense);
    /// @notice A player registered a session key.
    /// @param owner The player.
    /// @param session The session key.
    /// @param expiry When the session stops working.
    event SessionRegistered(address indexed owner, address indexed session, uint48 expiry);
    /// @notice A player revoked their session key.
    /// @param owner The player.
    /// @param session The revoked session key.
    event SessionRevoked(address indexed owner, address indexed session);

    // ───────────────────────────── Errors ─────────────────────────────

    /// @notice The stake tier does not exist.
    error BadTier();
    /// @notice The match is not in the state this call needs.
    error BadStatus(Status expected, Status actual);
    /// @notice The caller is not the player whose turn it is.
    error NotYourTurn();
    /// @notice Only the creator can withdraw an open match.
    error NotCreator();
    /// @notice A player cannot join their own match.
    error CannotJoinOwnMatch();
    /// @notice The current turn has not timed out yet.
    error TurnNotExpired();
    /// @notice The submitted powers do not match the match's shots.
    error BadTruth();
    /// @notice The truth for this match is already stored.
    error AlreadyRecorded();
    /// @notice Bad session key, bad expiry, or a session key tried a stake-moving call.
    error BadSession();
    /// @notice The session key did not sign its consent to act for this player.
    error BadSessionSignature();
    /// @notice The session key already acts for another player.
    error SessionInUse();
    /// @notice The calling session key has expired.
    error SessionExpired();
    /// @notice Forwarding gas money to the session key failed.
    error EthTransferFailed();
    /// @notice The match is not waiting on a public result, or its relay deadline has not passed.
    error NotStalled();
    /// @notice The match is not waiting for this public result (it was already relayed).
    error NotWaiting(Status status, uint8 relays);

    /// @notice Deploy the game.
    /// @param token_ The confidential ERC-7984 stake token.
    /// @param stakeTiers_ Allowed stakes per player in token units; 0 means a free match.
    constructor(IERC7984 token_, uint64[] memory stakeTiers_) EIP712("Rocket", "1") {
        token = token_;
        _stakeTiers = stakeTiers_;
    }

    // ───────────────────────────── Sessions ─────────────────────────────

    /// @notice Authorize an ephemeral session key to fire shots, decrypt private hints, and start
    ///         free matches on behalf of `msg.sender`. Staked matches still require `msg.sender`
    ///         directly so a session key can never move rUSD stakes. Any `msg.value` is forwarded
    ///         to `session` to cover gas.
    /// @param session The session key's address.
    /// @param expiry When the session stops working (at most MAX_SESSION_TTL from now).
    /// @param sessionSig The session key's EIP-712 signature of Session(owner = msg.sender, expiry).
    function registerSession(address session, uint48 expiry, bytes calldata sessionSig) external payable {
        _bindSession(msg.sender, session, expiry, sessionSig);
        _fundSession(session);
    }

    /// @notice Revoke the caller's active session key immediately.
    function revokeSession() external {
        address prev = sessions[msg.sender].key;
        if (prev != address(0)) delete sessionOwner[prev];
        delete sessions[msg.sender];
        emit SessionRevoked(msg.sender, prev);
    }

    /// @notice Active session key of a player.
    /// @param owner The player.
    /// @return The session key, or the zero address if none or expired.
    function activeSession(address owner) public view returns (address) {
        Session storage s = sessions[owner];
        if (s.key != address(0) && block.timestamp <= s.expiry) return s.key;
        return address(0);
    }

    // ───────────────────────────── Lobby ─────────────────────────────

    /// @notice The bot's address in `players`: the game contract itself.
    /// @return This contract's address.
    function bot() public view returns (address) {
        return address(this);
    }

    /// @notice Open a match. For a staked tier the caller must have made this contract an
    ///         operator on `token` and must be the player directly (never a session key);
    ///         a free tier (stake 0) moves no tokens and may be opened via a session key.
    /// @param tier Index into the stake tiers.
    /// @return id The new match id.
    function createMatch(uint8 tier) external returns (uint256 id) {
        if (tier >= _stakeTiers.length) revert BadTier();
        if (_stakeTiers[tier] > 0) {
            if (sessionOwner[msg.sender] != address(0)) revert BadSession();
            return _createMatch(msg.sender, tier);
        }
        return _createMatch(_actor(), tier);
    }

    /// @notice Register and fund a session key and open a match in one transaction.
    /// @param tier Index into the stake tiers.
    /// @param session The session key's address.
    /// @param expiry When the session stops working.
    /// @param sessionSig The session key's EIP-712 consent signature.
    /// @return id The new match id.
    function createMatchWithSession(
        uint8 tier,
        address session,
        uint48 expiry,
        bytes calldata sessionSig
    ) external payable returns (uint256 id) {
        if (tier >= _stakeTiers.length) revert BadTier();
        _bindSession(msg.sender, session, expiry, sessionSig);
        id = _createMatch(msg.sender, tier);
        _fundSession(session);
    }

    /// @notice Start a free match against the contract's FHE bot right away.
    /// @return id The new match id.
    function createBotMatch() external returns (uint256 id) {
        return _createBotMatch(_actor());
    }

    /// @notice Register and fund a session key and start a bot match in one transaction.
    /// @param session The session key's address.
    /// @param expiry When the session stops working.
    /// @param sessionSig The session key's EIP-712 consent signature.
    /// @return id The new match id.
    function createBotMatchWithSession(
        address session,
        uint48 expiry,
        bytes calldata sessionSig
    ) external payable returns (uint256 id) {
        _bindSession(msg.sender, session, expiry, sessionSig);
        id = _createBotMatch(msg.sender);
        _fundSession(session);
    }

    /// @notice Creator withdraws an unjoined match and gets their deposit back (always to creator).
    /// @param id Match id.
    function cancelOpen(uint256 id) external {
        Match storage m = _matches[id];
        _expect(m, Status.Open);
        if (_actor() != m.players[0]) revert NotCreator();
        m.status = Status.Cancelled;
        m.endReason = EndReason.Withdrawn;
        if (m.stake > 0) _pay(m.players[0], m.deposits[0]);
        emit MatchCancelled(id, EndReason.Withdrawn);
    }

    /// @notice Join an open match with the same stake and call the coin flip that picks who opens.
    ///         Staked matches require the player directly (never a session key); free matches may be
    ///         joined via a session key.
    /// @param id Match id.
    /// @param callHeads The joiner's call: right → the joiner opens, wrong → the creator opens.
    function joinMatch(uint256 id, bool callHeads) external {
        Match storage m = _matches[id];
        _expect(m, Status.Open);
        if (m.stake > 0) {
            if (sessionOwner[msg.sender] != address(0)) revert BadSession();
            _joinMatch(msg.sender, id, callHeads);
            return;
        }
        _joinMatch(_actor(), id, callHeads);
    }

    /// @notice Register and fund a session key and join an open match in one transaction.
    /// @param id Match id.
    /// @param callHeads The joiner's call for the coin flip.
    /// @param session The session key's address.
    /// @param expiry When the session stops working.
    /// @param sessionSig The session key's EIP-712 consent signature.
    function joinMatchWithSession(
        uint256 id,
        bool callHeads,
        address session,
        uint48 expiry,
        bytes calldata sessionSig
    ) external payable {
        _bindSession(msg.sender, session, expiry, sessionSig);
        _joinMatch(msg.sender, id, callHeads);
        _fundSession(session);
    }

    function _createMatch(address player, uint8 tier) private returns (uint256 id) {
        id = ++matchCount;
        Match storage m = _matches[id];
        m.players[0] = player;
        m.stake = _stakeTiers[tier];
        m.status = Status.Open;
        if (m.stake > 0) (m.deposits[0], m.funded[0]) = _pull(player, m.stake);
        emit MatchCreated(id, player, m.stake);
    }

    function _createBotMatch(address player) private returns (uint256 id) {
        id = ++matchCount;
        Match storage m = _matches[id];
        m.players[0] = player;
        m.players[1] = address(this);
        emit MatchCreated(id, player, 0);
        emit MatchJoined(id, address(this), false);
        // The bot's belief about D starts as the full public range.
        m.botLo = FHE.asEuint32(DEFENSE_MIN);
        m.botHi = FHE.asEuint32(DEFENSE_MAX);
        FHE.allowThis(m.botLo);
        FHE.allowThis(m.botHi);
        // The human always opens against the bot: no coin flip, so the match starts without waiting
        // for a public decryption. Opening is no edge here, since the bot still gets its reply shot.
        _begin(id, m, 0);
    }

    function _joinMatch(address player, uint256 id, bool callHeads) private {
        Match storage m = _matches[id];
        _expect(m, Status.Open);
        if (player == m.players[0]) revert CannotJoinOwnMatch();
        m.players[1] = player;
        m.calledHeads = callHeads;

        // The coin is drawn by the FHE coprocessor after the call is fixed, and nobody can read it
        // before Zama's key service decrypts it publicly, so neither player can steer who opens.
        ebool coin = FHE.randEbool();
        FHE.allowThis(coin);
        FHE.makePubliclyDecryptable(coin);
        m.coin = coin;

        if (m.stake > 0) {
            (m.deposits[1], m.funded[1]) = _pull(player, m.stake);
            // ERC-7984 transfers never revert on insufficient balance — they move 0.
            // So the match only starts once a public proof shows both stakes really arrived.
            ebool both = FHE.and(m.funded[0], m.funded[1]);
            FHE.allowThis(both);
            FHE.makePubliclyDecryptable(both);
            m.bothFunded = both;
        }
        _awaitRelay(m, Status.Funding);
        emit MatchJoined(id, player, callHeads);
    }

    /// @notice Anyone relays the public decryption the match is waiting for, with Zama's signatures:
    ///           Funding        → ("both stakes arrived" if staked, coin)
    ///           AwaitingReveal → (destroyed, overshot[, lead]) of the last shot
    ///           Finalizing     → (lead)
    ///         The list of handles is `getMatch(id).pending`, in this order.
    /// @param id Match id.
    /// @param relay The wait being answered: `getMatch(id).relays`. A stale relay reverts NotWaiting.
    /// @param clear The ABI-encoded clear values, as Zama's public decryption returns them.
    /// @param proof Zama's decryption signatures for them.
    function reveal(uint256 id, uint8 relay, bytes calldata clear, bytes calldata proof) external {
        Match storage m = _matches[id];
        Status st = m.status;
        if (!_waiting(st) || m.relays != relay) revert NotWaiting(st, m.relays);
        FHE.checkSignatures(_pendingHandles(id, m), clear, proof);
        if (st == Status.Funding) _onFunded(id, m, clear);
        else if (st == Status.AwaitingReveal) _onShot(id, m, clear);
        else _finish(id, m, uint8(_word(clear, 0)), EndReason.Points);
    }

    function _onFunded(uint256 id, Match storage m, bytes calldata clear) private {
        bool staked = m.stake > 0;
        if (staked && _word(clear, 0) == 0) {
            m.status = Status.Cancelled;
            m.endReason = EndReason.Unfunded;
            _refund(m);
            emit MatchCancelled(id, EndReason.Unfunded);
            return;
        }
        bool heads = _word(clear, staked ? 1 : 0) != 0;
        m.coinHeads = heads;
        uint8 opener = heads == m.calledHeads ? 1 : 0;
        emit CoinFlipped(id, heads, m.calledHeads, opener);
        _begin(id, m, opener);
    }

    /// @dev Both seats are filled (and funded): draw the hidden defense and start the first turn.
    function _begin(uint256 id, Match storage m, uint8 opener) private {
        // Hidden defense, uniform in [DEFENSE_MIN, DEFENSE_MAX], generated on-chain by the FHE coprocessor.
        euint32 d = FHE.add(FHE.rem(FHE.randEuint32(), DEFENSE_MAX - DEFENSE_MIN + 1), DEFENSE_MIN);
        FHE.allowThis(d);
        m.defense = d;
        for (uint32 k = 0; k < 10; ++k) {
            m.thresholds[k] = FHE.mul(d, (k + 1) * 10);
            FHE.allowThis(m.thresholds[k]);
        }
        m.thresholds[10] = FHE.mul(d, DESTROY_WINDOW_PCT);
        FHE.allowThis(m.thresholds[10]);
        m.thresholds[11] = FHE.mul(d, HEAVY_OVERKILL_PCT);
        FHE.allowThis(m.thresholds[11]);

        // Scores start at 100 so even a Shot-1 overshoot loses real points, and stay sealed from
        // EVERYONE (owners included) until the match ends: a player who could decrypt their own
        // score would learn their exact damage decile and solve D on shot 2.
        for (uint256 p = 0; p < 2; ++p) {
            m.scores[p] = FHE.asEuint16(STARTING_SCORE);
            FHE.allowThis(m.scores[p]);
        }

        m.objectType = uint8(_seed(id) % OBJECT_TYPES);
        m.opener = opener;
        m.current = opener;
        m.status = Status.Active;
        emit MatchStarted(id, m.current, m.objectType);
        _startTurn(id, m);
    }

    // ───────────────────────────── Play ─────────────────────────────

    /// @notice Fire a rocket at the target. `powerIn` is an encrypted uint32 — the only input.
    ///         May be sent by the player directly or by their active registered session key.
    /// @param id Match id.
    /// @param powerIn The encrypted power, made in the browser for this contract and the sender.
    /// @param inputProof Proof that the sender made the ciphertext.
    function fire(uint256 id, externalEuint32 powerIn, bytes calldata inputProof) external {
        Match storage m = _matches[id];
        _expect(m, Status.Active);
        uint8 me = m.current;
        address actor = _actor();
        if (actor != m.players[me]) revert NotYourTurn();

        euint32 power = FHE.min(FHE.fromExternal(powerIn, inputProof), POWER_CAP);
        FHE.allow(power, actor);
        address ses = activeSession(actor);
        if (ses != address(0)) FHE.allow(power, ses);
        m.strikes[me] = 0;
        _shoot(id, m, me, power);
    }

    function _shoot(uint256 id, Match storage m, uint8 me, euint32 power) private {
        FHE.allowThis(power);
        uint8 k = m.shotsFired++;
        Shot storage s = _shots[id].push();
        s.shooter = m.players[me];
        s.power = power;

        (s.hit, s.over) = _evaluateHit(m, s, me, power);
        // A shot that decides the match carries the lead in the same public decryption, so the
        // match never waits twice: a reply to a destroy (closer shot wins) or the last shot (points).
        if (_isReply(id, k)) {
            euint32 opener = _shots[id][k - 1].power;
            _sealLead(m, me == 0 ? _closerLead(power, opener) : _closerLead(opener, power));
        } else if (k == TOTAL_SHOTS - 1) {
            _sealLead(m, _pointsLead(m));
        }
        _awaitRelay(m, Status.AwaitingReveal);
        emit ShotFired(id, k, s.shooter, FHE.toBytes32(s.hit), FHE.toBytes32(s.over));
    }

    /// @dev Shot k is the reply to a destroy: the opener's shot just before it, in the same round,
    ///      destroyed the target.
    function _isReply(uint256 id, uint8 k) private view returns (bool) {
        return k % 2 == 1 && _shots[id][k - 1].destroyed;
    }

    /// @dev Lower power is closer to D when both shots destroyed (both lie in [D, 1.15·D]).
    function _closerLead(euint32 p0, euint32 p1) private returns (euint8) {
        return
            FHE.select(
                FHE.lt(p0, p1),
                FHE.asEuint8(LEAD_SEAT0),
                FHE.select(FHE.lt(p1, p0), FHE.asEuint8(LEAD_SEAT1), FHE.asEuint8(LEAD_LEVEL))
            );
    }

    function _pointsLead(Match storage m) private returns (euint8) {
        euint16 a = m.scores[0];
        euint16 b = m.scores[1];
        return
            FHE.select(
                FHE.eq(a, b),
                FHE.asEuint8(LEAD_LEVEL),
                FHE.select(FHE.gt(a, b), FHE.asEuint8(LEAD_SEAT0), FHE.asEuint8(LEAD_SEAT1))
            );
    }

    function _sealLead(Match storage m, euint8 lead) private {
        FHE.allowThis(lead);
        FHE.makePubliclyDecryptable(lead);
        m.lead = lead;
    }

    /// @dev The bot's turn. Its power comes from its encrypted belief [lo, hi] about D, which it
    ///      narrows after each of its shots using only its own 3-tier hint — the same information
    ///      a human shooter gets. Nothing here is ever decrypted, not even by the bot.
    ///        tight (hi ≤ 1.15·lo)  → fire hi: guaranteed inside the destroy window
    ///        otherwise              → fire ≈1.07 × midpoint, with an encrypted random ±6 % jitter
    ///      The jitter comes from the FHE coprocessor, so nobody can compute the bot's power from
    ///      public block data and then read D off its public "overshot" bit.
    function _botFire(uint256 id, Match storage m) private {
        euint32 lo = m.botLo;
        euint32 hi = m.botHi;
        euint32 mid = FHE.shr(FHE.add(lo, hi), 1);
        euint32 jitter = FHE.add(FHE.asEuint32(FHE.randEuint8(16)), 120); // 120..135 / 128
        euint32 aim = FHE.shr(FHE.mul(FHE.shr(FHE.mul(mid, 137), 7), jitter), 7);
        ebool tight = FHE.le(FHE.mul(hi, 100), FHE.mul(lo, DESTROY_WINDOW_PCT));
        _shoot(id, m, m.current, FHE.select(tight, hi, aim));
    }

    /// @dev Narrow the bot's belief about D from the comparison bits of its last shot:
    ///        scratch   (P < .5D)        → D > 2P
    ///        cracked   (.5D ≤ P < .8D)  → 1.25P < D ≤ 2P
    ///        crumbling (.8D ≤ P < D)    → P < D ≤ 1.25P
    ///        village   (P > 1.15D)      → D < P / 1.15
    ///      Applied as a cascade of selects, from the widest case to the narrowest.
    function _botLearn(Match storage m, euint32 p, ebool half, ebool eighty, ebool reached, ebool over) private {
        euint32 twoP = FHE.shl(p, 1);
        euint32 p125 = FHE.add(p, FHE.shr(p, 2));
        half = FHE.not(half);
        eighty = FHE.not(eighty);
        reached = FHE.not(reached);
        euint32 newLo = _botLower(m.botLo, p, twoP, p125, half, eighty, reached);
        euint32 hi0 = FHE.select(over, FHE.min(m.botHi, FHE.shr(FHE.mul(p, 112), 7)), m.botHi);
        euint32 newHi = _botUpper(m.botHi, hi0, twoP, p125, half, eighty, reached);
        m.botLo = FHE.min(newLo, newHi);
        m.botHi = FHE.max(newLo, newHi);
        FHE.allowThis(m.botLo);
        FHE.allowThis(m.botHi);
    }

    /// @dev Lower bound: crumbling → P, cracked → 1.25P, scratch → 2P (later selects override earlier).
    function _botLower(
        euint32 lo,
        euint32 p,
        euint32 twoP,
        euint32 p125,
        ebool notHalf,
        ebool notEighty,
        ebool notReached
    ) private returns (euint32 v) {
        v = FHE.select(notReached, FHE.max(lo, p), lo);
        v = FHE.select(notEighty, FHE.max(lo, p125), v);
        v = FHE.select(notHalf, FHE.max(lo, twoP), v);
    }

    /// @dev Upper bound: village → P/1.15 (rounded up to P·112/128, so it never excludes D),
    ///      crumbling → 1.25P, cracked → 2P, scratch → unchanged.
    function _botUpper(
        euint32 hi,
        euint32 hi0,
        euint32 twoP,
        euint32 p125,
        ebool notHalf,
        ebool notEighty,
        ebool notReached
    ) private returns (euint32 v) {
        v = FHE.select(notReached, FHE.min(hi, p125), hi0);
        v = FHE.select(notEighty, FHE.min(hi, twoP), v);
        v = FHE.select(notHalf, hi, v);
    }

    function _onShot(uint256 id, Match storage m, bytes calldata clear) private {
        uint8 k = m.shotsFired - 1;
        Shot storage s = _shots[id][k];
        bool destroyed = _word(clear, 0) != 0;
        s.destroyed = destroyed;
        s.overshot = _word(clear, 1) != 0;
        emit ShotResolved(id, k, destroyed, s.overshot);
        uint8 me = m.current;
        if (_isReply(id, k)) {
            // The opener destroyed the target; this reply decides it.
            if (destroyed) _finish(id, m, uint8(_word(clear, 2)), EndReason.Destroyed);
            else _settle(id, m, 1 - me, EndReason.Destroyed);
        } else if (destroyed && me == m.opener) {
            // The opener destroyed it: the other player still gets the reply shot of this round.
            m.status = Status.Active;
            m.current = 1 - me;
            _startTurn(id, m);
        } else if (destroyed) {
            _settle(id, m, me, EndReason.Destroyed);
        } else if (k == TOTAL_SHOTS - 1) {
            _finish(id, m, uint8(_word(clear, 2)), EndReason.Points);
        } else {
            m.status = Status.Active;
            _advance(id, m);
        }
    }

    /// @notice If the current player lets the clock run out, anyone can burn their turn.
    ///         Two consecutive timeouts forfeit the match to the opponent, and a missed reply
    ///         shot lets the opener's destroy stand.
    /// @param id Match id.
    function claimTimeout(uint256 id) external {
        Match storage m = _matches[id];
        _expect(m, Status.Active);
        if (block.timestamp <= m.turnDeadline) revert TurnNotExpired();
        uint8 me = m.current;
        uint8 k = m.shotsFired++;
        Shot storage s = _shots[id].push();
        s.shooter = m.players[me];
        s.timedOut = true;
        emit TimeoutClaimed(id, k, m.players[me]);

        if (_isReply(id, k)) {
            _settle(id, m, 1 - me, EndReason.Destroyed);
        } else if (++m.strikes[me] >= MAX_STRIKES) {
            _settle(id, m, 1 - me, EndReason.Forfeit);
        } else {
            _advance(id, m);
        }
    }

    /// @dev End on a public lead: a seat wins, or level → tie, both refunded.
    function _finish(uint256 id, Match storage m, uint8 lead, EndReason reason) private {
        if (lead == LEAD_SEAT0 || lead == LEAD_SEAT1) {
            _settle(id, m, lead - 1, reason);
            return;
        }
        m.status = Status.Settled;
        m.endReason = EndReason.Tie;
        _refund(m);
        _revealAll(id, m);
        emit MatchSettled(id, address(0), EndReason.Tie);
    }

    /// @notice Cancel a match that has waited more than RELAY_TIMEOUT for a public result, for
    ///         example because Zama's relayer or key service is down. Anyone can call it. Both
    ///         stakes go back, and whatever was played becomes public so it can still be checked.
    /// @param id Match id.
    function abortStuck(uint256 id) external {
        Match storage m = _matches[id];
        Status st = m.status;
        if (!_waiting(st) || block.timestamp <= m.relayDeadline) revert NotStalled();
        m.status = Status.Cancelled;
        m.endReason = EndReason.Stalled;
        _refund(m);
        if (st != Status.Funding) _revealAll(id, m); // nothing was drawn yet while Funding
        emit MatchCancelled(id, EndReason.Stalled);
    }

    /// @notice After a match is settled, anyone can anchor the decrypted truth on-chain:
    ///         the defense and every fired power, verified against Zama's decryption signatures.
    /// @param id Match id.
    /// @param defense Clear defense value.
    /// @param powers Clear powers of every non-timed-out shot, in shot order.
    /// @param proof Zama's decryption signatures for the defense and the powers.
    function recordTruth(uint256 id, uint32 defense, uint32[] calldata powers, bytes calldata proof) external {
        Match storage m = _matches[id];
        _expect(m, Status.Settled);
        if (m.truthRecorded) revert AlreadyRecorded();
        Shot[] storage shots = _shots[id];
        (bytes32[] memory handles, bytes memory clear) = _truthHandles(m, shots, defense, powers);
        FHE.checkSignatures(handles, clear, proof);

        m.truthRecorded = true;
        m.revealedDefense = defense;
        _storePowers(shots, powers);
        emit TruthRecorded(id, defense);
    }

    /// @dev The handles and ABI-encoded clear values recordTruth checks: the defense, then every
    ///      powered shot in order. Reverts BadTruth if `powers` does not have one entry per powered shot.
    function _truthHandles(
        Match storage m,
        Shot[] storage shots,
        uint32 defense,
        uint32[] calldata powers
    ) private view returns (bytes32[] memory handles, bytes memory clear) {
        handles = new bytes32[](powers.length + 1);
        handles[0] = FHE.toBytes32(m.defense);
        clear = abi.encode(uint256(defense));
        uint256 j = 0;
        for (uint256 i = 0; i < shots.length; ++i) {
            if (shots[i].timedOut) continue;
            if (j == powers.length) revert BadTruth();
            handles[j + 1] = FHE.toBytes32(shots[i].power);
            clear = bytes.concat(clear, abi.encode(uint256(powers[j])));
            ++j;
        }
        if (j != powers.length) revert BadTruth();
    }

    function _storePowers(Shot[] storage shots, uint32[] calldata powers) private {
        uint256 j = 0;
        for (uint256 i = 0; i < shots.length; ++i) {
            if (shots[i].timedOut) continue;
            shots[i].powerRevealed = true;
            shots[i].revealedPower = powers[j++];
        }
    }

    // ───────────────────────────── Views ─────────────────────────────

    struct MatchView {
        uint256 id;
        address[2] players;
        address winner;
        uint64 stake;
        uint64 turnDeadline;
        uint64 relayDeadline;
        Status status;
        EndReason endReason;
        uint8 objectType;
        uint8 shotsFired;
        uint8 current;
        uint8 opener;
        uint8 relays;
        uint8[2] strikes;
        bool calledHeads;
        bool coinHeads;
        bool truthRecorded;
        uint32 revealedDefense;
        bytes32 defense;
        bytes32[2] scores;
        bytes32[] pending;
        bool vsBot;
    }

    struct ShotView {
        address shooter;
        bool timedOut;
        bool destroyed;
        bool overshot;
        bool powerRevealed;
        uint32 revealedPower;
        bytes32 power;
        bytes32 hint;
        bytes32 hit;
        bytes32 over;
    }

    /// @notice Handles of the bot's encrypted belief interval about D (readable by nobody but the contract).
    /// @param id Match id.
    /// @return lo Handle of the lower bound.
    /// @return hi Handle of the upper bound.
    function botBelief(uint256 id) external view returns (bytes32 lo, bytes32 hi) {
        return (FHE.toBytes32(_matches[id].botLo), FHE.toBytes32(_matches[id].botHi));
    }

    /// @notice The allowed stakes per player, by tier.
    /// @return Stakes in token units; 0 means a free match.
    function stakeTiers() external view returns (uint64[] memory) {
        return _stakeTiers;
    }

    /// @notice Everything public about a match, plus the handles of its encrypted values.
    /// @param id Match id.
    /// @return v The match.
    function getMatch(uint256 id) public view returns (MatchView memory v) {
        Match storage m = _matches[id];
        v.id = id;
        v.players = m.players;
        v.winner = m.winner;
        v.stake = m.stake;
        v.turnDeadline = m.turnDeadline;
        v.relayDeadline = m.relayDeadline;
        v.status = m.status;
        v.endReason = m.endReason;
        v.objectType = m.objectType;
        v.shotsFired = m.shotsFired;
        v.current = m.current;
        v.opener = m.opener;
        v.relays = m.relays;
        v.strikes = m.strikes;
        v.calledHeads = m.calledHeads;
        v.coinHeads = m.coinHeads;
        v.truthRecorded = m.truthRecorded;
        v.revealedDefense = m.revealedDefense;
        v.defense = FHE.toBytes32(m.defense);
        v.scores[0] = FHE.toBytes32(m.scores[0]);
        v.scores[1] = FHE.toBytes32(m.scores[1]);
        v.pending = _pendingHandles(id, m);
        v.vsBot = m.players[1] == address(this);
    }

    /// @notice Every shot of a match, in order.
    /// @param id Match id.
    /// @return out The shots.
    function getShots(uint256 id) external view returns (ShotView[] memory out) {
        Shot[] storage shots = _shots[id];
        out = new ShotView[](shots.length);
        for (uint256 i = 0; i < shots.length; ++i) {
            Shot storage s = shots[i];
            out[i] = ShotView({
                shooter: s.shooter,
                timedOut: s.timedOut,
                destroyed: s.destroyed,
                overshot: s.overshot,
                powerRevealed: s.powerRevealed,
                revealedPower: s.revealedPower,
                power: FHE.toBytes32(s.power),
                hint: FHE.toBytes32(s.hint),
                hit: FHE.toBytes32(s.hit),
                over: FHE.toBytes32(s.over)
            });
        }
    }

    /// @notice Most recent matches, newest first (for the lobby).
    /// @param limit Most matches to return.
    /// @return out The matches.
    function recentMatches(uint256 limit) external view returns (MatchView[] memory out) {
        uint256 n = matchCount < limit ? matchCount : limit;
        out = new MatchView[](n);
        for (uint256 i = 0; i < n; ++i) out[i] = getMatch(matchCount - i);
    }

    // ───────────────────────────── Internals ─────────────────────────────

    function _evaluateHit(
        Match storage m,
        Shot storage s,
        uint8 me,
        euint32 power
    ) private returns (ebool destroyed, ebool over) {
        euint32 p100 = FHE.mul(power, 100);
        ebool reached = FHE.ge(p100, m.thresholds[9]); // P ≥ D
        over = FHE.gt(p100, m.thresholds[10]); // P > 1.15·D (overshot into village)
        destroyed = FHE.and(reached, FHE.not(over));
        FHE.allowThis(destroyed);
        FHE.allowThis(over);
        FHE.makePubliclyDecryptable(destroyed);
        FHE.makePubliclyDecryptable(over);

        euint16 decile;
        {
            ebool half;
            ebool eighty;
            (decile, half, eighty) = _deciles(m, p100);
            _storeHint(s, half, eighty, over, destroyed);
            if (s.shooter == address(this)) _botLearn(m, power, half, eighty, reached, over);
        }
        _updateScore(m, me, p100, decile, reached, over);
    }

    /// @dev decile = #{k in 1..9 : P ≥ k·10% of D} → 0..9, via a balanced addition tree.
    function _deciles(Match storage m, euint32 p100) private returns (euint16 decile, ebool half, ebool eighty) {
        euint16[9] memory b;
        for (uint256 k = 0; k < 9; ++k) {
            ebool ge = FHE.ge(p100, m.thresholds[k]);
            if (k == 4) half = ge;
            if (k == 7) eighty = ge;
            b[k] = FHE.asEuint16(ge);
        }
        decile = FHE.add(
            FHE.add(FHE.add(b[0], b[1]), FHE.add(b[2], b[3])),
            FHE.add(FHE.add(FHE.add(b[4], b[5]), FHE.add(b[6], b[7])), b[8])
        );
    }

    function _storeHint(Shot storage s, ebool half, ebool eighty, ebool over, ebool destroyed) private {
        euint8 hint = FHE.select(
            eighty,
            FHE.asEuint8(HINT_CRUMBLING),
            FHE.select(half, FHE.asEuint8(HINT_CRACKED), FHE.asEuint8(HINT_SCRATCH))
        );
        hint = FHE.select(over, FHE.asEuint8(HINT_VILLAGE), hint);
        hint = FHE.select(destroyed, FHE.asEuint8(HINT_DESTROYED), hint);
        FHE.allowThis(hint);
        if (s.shooter != address(this)) {
            FHE.allow(hint, s.shooter);
            address ses = activeSession(s.shooter);
            if (ses != address(0)) FHE.allow(hint, ses);
        }
        s.hint = hint;
    }

    function _updateScore(Match storage m, uint8 me, euint32 p100, euint16 decile, ebool reached, ebool over) private {
        euint16 score = m.scores[me];
        euint16 gained = FHE.select(reached, score, FHE.add(score, FHE.mul(decile, 10)));
        ebool heavyOver = FHE.gt(p100, m.thresholds[11]); // P > 1.50·D
        euint16 mildPenalty = FHE.sub(score, FHE.shr(score, 2)); // -25% (115% < P ≤ 150%)
        euint16 heavyPenalty = FHE.shr(score, 1); // -50% (P > 150%)
        euint16 penalized = FHE.select(heavyOver, heavyPenalty, mildPenalty);
        _setScore(m, me, FHE.select(over, penalized, gained));
    }

    function _setScore(Match storage m, uint8 who, euint16 v) private {
        FHE.allowThis(v);
        m.scores[who] = v;
    }

    function _advance(uint256 id, Match storage m) private {
        if (m.shotsFired >= TOTAL_SHOTS) {
            // Only after a timeout on the last turn: a fired last shot carries the lead itself.
            _sealLead(m, _pointsLead(m));
            _awaitRelay(m, Status.Finalizing);
            emit MatchFinalizing(id, FHE.toBytes32(m.lead));
            return;
        }
        m.current = 1 - m.current;
        _startTurn(id, m);
    }

    function _startTurn(uint256 id, Match storage m) private {
        m.turnDeadline = uint64(block.timestamp) + TURN_TIME;
        emit TurnStarted(id, m.current, m.shotsFired, m.turnDeadline);
        if (m.players[m.current] == address(this)) _botFire(id, m);
    }

    /// @dev Enter a state that waits for a public decryption, and start its relay clock.
    function _awaitRelay(Match storage m, Status s) private {
        m.status = s;
        ++m.relays;
        m.relayDeadline = uint64(block.timestamp) + RELAY_TIMEOUT;
    }

    function _waiting(Status st) private pure returns (bool) {
        return st == Status.Funding || st == Status.AwaitingReveal || st == Status.Finalizing;
    }

    /// @dev The handles the match is waiting to see publicly decrypted, in reveal() order.
    function _pendingHandles(uint256 id, Match storage m) private view returns (bytes32[] memory h) {
        Status st = m.status;
        if (st == Status.Funding) {
            if (m.stake == 0) return _one(m.coin);
            h = new bytes32[](2);
            h[0] = FHE.toBytes32(m.bothFunded);
            h[1] = FHE.toBytes32(m.coin);
        } else if (st == Status.AwaitingReveal) {
            uint8 k = m.shotsFired - 1;
            Shot storage s = _shots[id][k];
            bool withLead = _isReply(id, k) || k == TOTAL_SHOTS - 1;
            h = new bytes32[](withLead ? 3 : 2);
            h[0] = FHE.toBytes32(s.hit);
            h[1] = FHE.toBytes32(s.over);
            if (withLead) h[2] = FHE.toBytes32(m.lead);
        } else if (st == Status.Finalizing) {
            return _one(m.lead);
        }
    }

    function _one(ebool v) private pure returns (bytes32[] memory h) {
        h = new bytes32[](1);
        h[0] = FHE.toBytes32(v);
    }

    function _one(euint8 v) private pure returns (bytes32[] memory h) {
        h = new bytes32[](1);
        h[0] = FHE.toBytes32(v);
    }

    /// @dev The i-th 32-byte word of ABI-encoded clear values.
    function _word(bytes calldata data, uint256 i) private pure returns (uint256) {
        return uint256(bytes32(data[i * 32:(i + 1) * 32]));
    }

    function _settle(uint256 id, Match storage m, uint8 winnerIdx, EndReason reason) private {
        address w = m.players[winnerIdx];
        m.status = Status.Settled;
        m.endReason = reason;
        m.winner = w;
        if (m.stake > 0) {
            euint64 pot = FHE.add(m.deposits[0], m.deposits[1]);
            FHE.allowThis(pot);
            _pay(w, pot);
        }
        _revealAll(id, m);
        emit MatchSettled(id, w, reason);
    }

    /// @dev Game over: make the defense, every power and both scores publicly decryptable
    ///      so anyone can replay and verify the match.
    function _revealAll(uint256 id, Match storage m) private {
        FHE.makePubliclyDecryptable(m.defense);
        FHE.makePubliclyDecryptable(m.scores[0]);
        FHE.makePubliclyDecryptable(m.scores[1]);
        Shot[] storage shots = _shots[id];
        for (uint256 i = 0; i < shots.length; ++i) {
            if (shots[i].timedOut) continue;
            FHE.makePubliclyDecryptable(shots[i].power);
            if (FHE.isInitialized(shots[i].hint)) FHE.makePubliclyDecryptable(shots[i].hint);
        }
    }

    /// @dev Return each player's escrowed deposit (no-op for free matches).
    function _refund(Match storage m) private {
        if (m.stake == 0) return;
        _pay(m.players[0], m.deposits[0]);
        _pay(m.players[1], m.deposits[1]);
    }

    function _pull(address from, uint64 stake) private returns (euint64 got, ebool ok) {
        euint64 amount = FHE.asEuint64(stake);
        FHE.allowTransient(amount, address(token));
        got = token.confidentialTransferFrom(from, address(this), amount);
        ok = FHE.eq(got, stake);
        FHE.allowThis(got);
        FHE.allowThis(ok);
    }

    function _pay(address to, euint64 amount) private {
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(to, amount);
    }

    function _expect(Match storage m, Status s) private view {
        if (m.status != s) revert BadStatus(s, m.status);
    }

    /// @dev Bind `session` to `owner`. The session key must have signed
    ///      Session(owner, expiry) for this contract, so nobody can make another person's wallet
    ///      their session key (that would lock the wallet out of the game).
    function _bindSession(address owner, address session, uint48 expiry, bytes calldata sessionSig) private {
        if (session == address(0) || session == owner || sessionOwner[owner] != address(0)) revert BadSession();
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_SESSION_TTL) revert BadSession();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(SESSION_TYPEHASH, owner, expiry)));
        (address signer, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, sessionSig);
        if (err != ECDSA.RecoverError.NoError || signer != session) revert BadSessionSignature();
        address existing = sessionOwner[session];
        if (existing != address(0) && existing != owner) revert SessionInUse();
        address prev = sessions[owner].key;
        if (prev != address(0) && prev != session) delete sessionOwner[prev];
        sessions[owner] = Session({key: session, expiry: expiry});
        sessionOwner[session] = owner;
        emit SessionRegistered(owner, session, expiry);
    }

    function _fundSession(address session) private {
        if (msg.value == 0) return;
        (bool ok, ) = payable(session).call{value: msg.value}("");
        if (!ok) revert EthTransferFailed();
    }

    /// @dev Resolves `msg.sender` to the player address: either a registered active session's owner,
    ///      or `msg.sender` directly. Reverts if `msg.sender` is an expired session key.
    function _actor() private view returns (address) {
        address owner = sessionOwner[msg.sender];
        if (owner != address(0)) {
            Session storage s = sessions[owner];
            if (s.key == msg.sender && block.timestamp <= s.expiry) return owner;
            revert SessionExpired();
        }
        return msg.sender;
    }

    /// @dev Public randomness for the cosmetic target model only (who opens comes from the FHE coin).
    function _seed(uint256 id) private view returns (uint256) {
        return uint256(keccak256(abi.encode(block.prevrandao, block.timestamp, address(this), id)));
    }
}
