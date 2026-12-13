// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @title Rocket USD (rUSD)
/// @notice Confidential ERC-7984 test dollar for Rocket! on Sepolia. Balances and transfers are
///         encrypted. Anyone can drip from the faucet once per cooldown period. Test token only —
///         it has no value.
contract RocketUSD is ERC7984, ZamaEthereumConfig {
    /// @notice rUSD minted per faucet drip: 1,000 rUSD (6 decimals).
    uint64 public constant FAUCET_AMOUNT = 1_000 * 1e6;
    /// @notice Seconds an account must wait between drips.
    uint256 public constant FAUCET_COOLDOWN = 1 hours;

    /// @notice When each account last used the faucet.
    mapping(address account => uint256 timestamp) public lastDrip;

    /// @notice The faucet was used too recently.
    error FaucetCooldown(uint256 availableAt);

    constructor() ERC7984("Rocket USD", "rUSD", "") {}

    /// @notice Mint 1,000 rUSD to the caller, at most once per FAUCET_COOLDOWN.
    function faucet() external {
        uint256 next = lastDrip[msg.sender] + FAUCET_COOLDOWN;
        if (lastDrip[msg.sender] != 0 && block.timestamp < next) revert FaucetCooldown(next);
        lastDrip[msg.sender] = block.timestamp;
        _mint(msg.sender, FHE.asEuint64(FAUCET_AMOUNT));
    }
}
