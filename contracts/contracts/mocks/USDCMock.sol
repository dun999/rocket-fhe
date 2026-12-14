// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title USD Coin (Mock), the local stand-in for `USDC_MOCK` in Zama's Sepolia protocol registry
/// @notice Plain ERC-20 with 6 decimals. Anyone can mint up to 1,000,000 per call, like the Sepolia
///         mock. Test token only.
contract USDCMock is ERC20 {
    /// @notice The most one mint call may create.
    uint256 public constant MAX_MINT = 1_000_000 * 1e6;

    /// @notice A mint above MAX_MINT.
    error MintTooLarge(uint256 amount);

    constructor() ERC20("USD Coin (Mock)", "USDCMock") {}

    /// @inheritdoc ERC20
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mint test USDC to anyone.
    /// @param to Recipient.
    /// @param amount Amount in base units (6 decimals), at most MAX_MINT.
    function mint(address to, uint256 amount) external {
        if (amount > MAX_MINT) revert MintTooLarge(amount);
        _mint(to, amount);
    }
}
