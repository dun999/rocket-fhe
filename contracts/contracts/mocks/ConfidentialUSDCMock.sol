// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
// solhint-disable-next-line max-line-length
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// @title Confidential USDC (Mock), the local stand-in for `CONFIDENTIAL_USDC_MOCK` (cUSDCMock) in
///        Zama's Sepolia protocol registry
/// @notice OpenZeppelin's ERC-7984 wrapper around USDCMock, 1:1: `wrap` shields USDC into an
///         encrypted balance; `unwrap` burns an encrypted amount and makes it publicly decryptable;
///         `finalizeUnwrap` pays out the USDC once Zama's KMS signatures on the clear amount check out.
contract ConfidentialUSDCMock is ERC7984ERC20Wrapper, ZamaEthereumConfig {
    constructor(IERC20 usdc) ERC7984("Confidential USDC (Mock)", "cUSDCMock", "") ERC7984ERC20Wrapper(usdc) {}
}
