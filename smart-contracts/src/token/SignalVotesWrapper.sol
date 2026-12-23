// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.
//
// Use this only when the host's token is a plain ERC-20 with no checkpoints.
// Wrapped units are backed 1:1 by the underlying. They still have zero voting power
// until the holder delegates the wrapped balance. The underlying itself is not
// a voting credential. The node never wraps, unwraps, or delegates for anyone.

import {ISignalUnderlying, SignalVotes} from "./SignalVotes.sol";

/// @title SignalVotesWrapper
/// @notice Wrapper that adds block-number checkpoints to an existing ERC-20. A wrapped unit is
///         always backed by one unit held here.
/// @dev Works with tokens that return nothing from their transfers (USDT) and with tokens that
///      keep a fee. Not for tokens whose balances change by themselves.
contract SignalVotesWrapper is SignalVotes {
    /// @notice Token locked against wrapped balances.
    ISignalUnderlying public immutable underlying;

    error BadAccount();

    constructor(string memory name_, string memory symbol_, ISignalUnderlying underlying_) {
        if (address(underlying_) == address(0)) revert ZeroAddress();
        underlying = underlying_;
        uint8 d = 18;
        try underlying_.decimals() returns (uint8 got) {
            d = got;
        } catch {}
        _setup(name_, symbol_, d);
    }

    /// @notice Pull `amount` of underlying from the caller and mint as many wrapped units to
    ///         `account` as arrived here.
    /// @dev The caller must approve this contract first. Minting does not delegate.
    function depositFor(address account, uint256 amount) external nonReentrant returns (bool) {
        _checkAccount(account);
        uint256 before = underlying.balanceOf(address(this));
        _call(abi.encodeCall(ISignalUnderlying.transferFrom, (msg.sender, address(this), amount)));
        _mint(account, underlying.balanceOf(address(this)) - before);
        return true;
    }

    /// @notice Burn the caller's wrapped units and send that much underlying to `account`.
    function withdrawTo(address account, uint256 amount) external nonReentrant returns (bool) {
        _checkAccount(account);
        _burn(msg.sender, amount);
        _call(abi.encodeCall(ISignalUnderlying.transfer, (account, amount)));
        return true;
    }

    /// @dev What this contract would hold for itself nobody could ever move again.
    function _checkAccount(address account) internal view {
        if (account == address(0)) revert ZeroAddress();
        if (account == address(this)) revert BadAccount();
    }

    /// @dev Some tokens return true, some nothing. Anything else is a failure.
    function _call(bytes memory data) private {
        (bool ok, bytes memory out) = address(underlying).call(data);
        bool said = out.length == 0 ? address(underlying).code.length != 0 : out.length >= 32 && abi.decode(out, (bool));
        if (!ok || !said) revert TransferFailed();
    }
}
